import { CallExpression, ClassDeclaration, Node, SourceFile, SyntaxKind } from 'ts-morph';
import { ResolutionStats } from '../types';
import { Context } from './context';
import { isLoop } from './metrics';
import { UnitIndex, ownerClass, unitOf } from './units';
import { getOrCreate } from './util';

const ORM_TYPES = /^(Repository|EntityRepository|MongoRepository|TreeRepository|Model|PrismaService|PrismaClient|DataSource|EntityManager|Knex|Sequelize|MikroORM|Db|Collection|DrizzleService|NodePgDatabase|Kysely)\b/;
const ORM_BASE_CLASSES = /^(Repository|EntityRepository|MongoRepository|TreeRepository)\b/;
const ORM_DECORATORS = /^Inject(Repository|Model|DataSource|EntityManager|Connection|Knex)$/;
const ORM_METHODS = /^(find\w*|save|insert\w*|update\w*|upsert|delete\w*|remove|softDelete|restore|create\w*|count\w*|aggregate\w*|query|exec|execute|findUnique\w*|findFirst\w*|findMany|groupBy|increment|decrement|exist\w*|transaction|\$transaction|\$queryRaw\w*|\$executeRaw\w*|bulkWrite|insertMany|updateMany|deleteMany|getMany|getOne|getRawMany|getRawOne|getManyAndCount)$/;
const ORM_IDENTIFIERS = /^(prisma|db|knex|dataSource|em|entityManager|drizzle|sql|pool|client)$/i;
const ORM_PROPERTY_NAMES = /repo(sitory)?$|prisma|Model$/i;
const REPOSITORY_NAME = /repo(sitory)?$/i;
const DATA_CLASS_NAMES = /(Dto|Input|Request|Response|Args|Entity|Model|Schema|Payload|Params|Query)$/;
const DATA_DECORATORS = /^(Entity|Schema|Table|ObjectType|InputType|ArgsType|Embeddable)$/;
const ITERATION_METHODS = /^(forEach|map|flatMap|filter|reduce|some|every|find)$/;
const MAX_IMPLEMENTATIONS = 3;

export interface CallGraph {
  stats: ResolutionStats;
  unresolvedSamples: string[];
  ormProps: Map<ClassDeclaration, Set<string>>;
}

const decoratorNames = (n: { getDecorators(): { getName(): string }[] }) => n.getDecorators().map((d) => d.getName());

function declaredTypeOfMember(cls: ClassDeclaration, name: string): string | undefined {
  const property = cls.getProperty(name);
  if (property) return property.getTypeNode()?.getText();
  for (const ctor of cls.getConstructors()) {
    for (const param of ctor.getParameters()) {
      if (param.getName() === name) return param.getTypeNode()?.getText();
    }
  }
  return undefined;
}

function importedFromProject(ctx: Context, sf: SourceFile, name: string): boolean {
  for (const imp of sf.getImportDeclarations()) {
    const importsName = imp.getNamedImports().some((n) => (n.getAliasNode() ?? n.getNameNode()).getText() === name)
      || imp.getDefaultImport()?.getText() === name
      || imp.getNamespaceImport()?.getText() === name;
    if (!importsName) continue;
    if (imp.getModuleSpecifierValue().startsWith('.')) return true;
    const target = imp.getModuleSpecifierSourceFile();
    return !!target && ctx.inProject(target);
  }
  return false;
}

function isBehavioralClass(c: ClassDeclaration): boolean {
  if (DATA_CLASS_NAMES.test(c.getName() ?? '')) return false;
  if (c.getDecorators().some((d) => DATA_DECORATORS.test(d.getName()))) return false;
  return c.getMethods().length > 0;
}

function isInsideIterationCallback(n: Node, stop: Node): boolean {
  for (let current = n.getParent(); current && current !== stop; current = current.getParent()) {
    if (!Node.isArrowFunction(current) && !Node.isFunctionExpression(current)) continue;
    const call = current.getParent();
    if (!Node.isCallExpression(call)) continue;
    const callee = call.getExpression();
    if (Node.isPropertyAccessExpression(callee) && ITERATION_METHODS.test(callee.getName())) return true;
  }
  return false;
}

function isInLoop(n: Node, unit: Node): boolean {
  const loopOrUnit = n.getFirstAncestor((a) => isLoop(a) || a === unit) ?? unit;
  return loopOrUnit !== unit || isInsideIterationCallback(n, unit);
}

function implementationsByType(ctx: Context): Map<string, ClassDeclaration[]> {
  const implementations = new Map<string, ClassDeclaration[]>();
  for (const sf of ctx.files) {
    for (const cls of sf.getClasses()) {
      const bases = [...cls.getImplements().map((i) => i.getExpression().getText()), cls.getExtends()?.getExpression().getText()];
      for (const base of bases) {
        if (!base) continue;
        const typeName = base.split('.').pop()!.replace(/<.*/, '');
        getOrCreate(implementations, typeName, () => []).push(cls);
      }
    }
  }
  return implementations;
}

export function buildCallGraph(ctx: Context, idx: UnitIndex): CallGraph {
  const stats: ResolutionStats = { internalResolved: 0, internalUnresolved: 0, external: 0, interfaceResolved: 0, interfaceAmbiguous: 0, coverage: 1 };
  const unresolvedSamples: string[] = [];
  const implementations = implementationsByType(ctx);
  const ormProps = new Map<ClassDeclaration, Set<string>>();

  const ormPropertiesOf = (cls: ClassDeclaration) => getOrCreate(ormProps, cls, () => {
    const names = new Set<string>();
    const consider = (name: string, type: string | undefined, decorators: string[]) => {
      const isOrm = (type && ORM_TYPES.test(type)) || decorators.some((d) => ORM_DECORATORS.test(d)) || ORM_PROPERTY_NAMES.test(name);
      if (isOrm) names.add(name);
    };
    for (const p of cls.getProperties()) consider(p.getName(), p.getTypeNode()?.getText(), decoratorNames(p));
    for (const ctor of cls.getConstructors()) {
      for (const p of ctor.getParameters()) consider(p.getName(), p.getTypeNode()?.getText(), decoratorNames(p));
    }
    return names;
  });

  const extendsOrmRepository = (cls: ClassDeclaration | undefined) =>
    !!cls && ORM_BASE_CLASSES.test(cls.getExtends()?.getExpression().getText() ?? '');

  const isDbCall = (call: CallExpression): boolean => {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee) || !ORM_METHODS.test(callee.getName())) return false;

    let receiver: Node = callee.getExpression();
    const chain: string[] = [];
    while (Node.isPropertyAccessExpression(receiver) || Node.isCallExpression(receiver) || Node.isNonNullExpression(receiver)) {
      if (Node.isPropertyAccessExpression(receiver)) chain.unshift(receiver.getName());
      receiver = receiver.getExpression();
    }

    if (receiver.getKind() === SyntaxKind.ThisKeyword) {
      const cls = ownerClass(call);
      if (chain.length === 0) return extendsOrmRepository(cls);
      return !!cls && ormPropertiesOf(cls).has(chain[0]);
    }
    if (Node.isIdentifier(receiver)) {
      const name = receiver.getText();
      return ORM_IDENTIFIERS.test(name) || REPOSITORY_NAME.test(name);
    }
    return false;
  };

  const declarationsOf = (call: CallExpression): Node[] => {
    const callee = call.getExpression();
    const target = Node.isPropertyAccessExpression(callee) ? callee.getNameNode() : callee;
    let declarations: Node[];
    try {
      declarations = target.getSymbol()?.getDeclarations() ?? [];
    } catch {
      declarations = [];
    }
    return declarations.flatMap((d) => {
      if (!Node.isImportSpecifier(d) && !Node.isImportClause(d)) return [d];
      try {
        return d.getSymbol()?.getAliasedSymbol()?.getDeclarations() ?? [];
      } catch {
        return [];
      }
    });
  };

  const isAbstractMethod = (d: Node) =>
    Node.isMethodSignature(d) || (Node.isMethodDeclaration(d) && (d.isAbstract() || !d.getBody()));

  const concreteImplementations = (d: Node): Node[] => {
    const ownerName = (d.getParent() as any)?.getName?.();
    const methodName = (d as any).getName();
    const found = (implementations.get(ownerName) ?? []).map((c) => c.getMethod(methodName)).filter(Boolean) as Node[];
    if (found.length === 1) stats.interfaceResolved++;
    else stats.interfaceAmbiguous++;
    return found.length <= MAX_IMPLEMENTATIONS ? found : [];
  };

  const looksInternal = (call: CallExpression): boolean => {
    const callee = call.getExpression();
    const sf = call.getSourceFile();
    if (Node.isIdentifier(callee)) return importedFromProject(ctx, sf, callee.getText());
    if (!Node.isPropertyAccessExpression(callee)) return false;
    const receiver = callee.getExpression();
    if (!Node.isPropertyAccessExpression(receiver) || receiver.getExpression().getKind() !== SyntaxKind.ThisKeyword) return false;
    const cls = ownerClass(call);
    const type = cls ? declaredTypeOfMember(cls, receiver.getName())?.replace(/<.*$/, '').trim() : undefined;
    return !!type && importedFromProject(ctx, sf, type);
  };

  const resolve = (call: CallExpression): Node[] => {
    const declarations = declarationsOf(call);
    const internal = declarations.filter((d) => ctx.inProject(d));
    if (declarations.length && !internal.length) {
      stats.external++;
      return [];
    }
    if (internal.length) {
      stats.internalResolved++;
      return internal.flatMap((d) => (isAbstractMethod(d) ? concreteImplementations(d) : [d]));
    }
    if (looksInternal(call) && !isDbCall(call)) {
      stats.internalUnresolved++;
      if (unresolvedSamples.length < 20) {
        unresolvedSamples.push(`${ctx.rel(call.getSourceFile())}:${call.getStartLineNumber()} ${call.getExpression().getText().slice(0, 70)}`);
      }
    } else {
      stats.external++;
    }
    return [];
  };

  for (const [id, node] of idx.idToNode) {
    const unit = idx.units.get(id)!;
    const cls = ownerClass(node);
    const callees = new Set<string>();
    const loopCallees = new Set<string>();
    let foreignAccesses = 0;
    let localAccesses = 0;

    node.forEachDescendant((n) => {
      if (Node.isCallExpression(n)) {
        const inLoop = isInLoop(n, node);
        if (isDbCall(n)) {
          unit.metrics.dbCalls++;
          if (inLoop) unit.metrics.dbCallsInLoop++;
        }
        for (const target of resolve(n)) {
          const targetId = unitOf(target, idx);
          if (!targetId || targetId === id) continue;
          callees.add(targetId);
          if (inLoop) loopCallees.add(targetId);
        }
        return;
      }

      if (!Node.isPropertyAccessExpression(n) || Node.isCallExpression(n.getParent())) return;
      if (n.getExpression().getKind() === SyntaxKind.ThisKeyword) {
        localAccesses++;
        return;
      }
      let declaration: Node | undefined;
      try {
        declaration = n.getNameNode().getSymbol()?.getDeclarations()[0];
      } catch {
        declaration = undefined;
      }
      if (!declaration || !ctx.inProject(declaration)) return;
      if (!Node.isPropertyDeclaration(declaration) && !Node.isParameterDeclaration(declaration)) return;
      const declaringClass = declaration.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);
      if (declaringClass && declaringClass !== cls && isBehavioralClass(declaringClass)) foreignAccesses++;
    });

    unit.calls = [...callees];
    if (loopCallees.size) unit.loopCalls = [...loopCallees];
    unit.metrics.foreignAccesses = foreignAccesses;
    unit.metrics.localAccesses = localAccesses;
  }

  countTransitiveQueriesInLoop(idx);

  const total = stats.internalResolved + stats.internalUnresolved;
  stats.coverage = total ? Number((stats.internalResolved / total).toFixed(4)) : 1;
  return { stats, unresolvedSamples, ormProps };
}

function countTransitiveQueriesInLoop(idx: UnitIndex) {
  const reachesDb = new Map<string, boolean>();
  const visiting = new Set<string>();

  const reaches = (id: string): boolean => {
    if (reachesDb.has(id)) return reachesDb.get(id)!;
    const unit = idx.units.get(id);
    if (!unit || visiting.has(id)) return false;
    visiting.add(id);
    const result = unit.metrics.dbCalls > 0 || unit.calls.some(reaches);
    visiting.delete(id);
    reachesDb.set(id, result);
    return result;
  };

  for (const unit of idx.units.values()) {
    for (const callee of unit.loopCalls ?? []) if (reaches(callee)) unit.metrics.dbCallsInLoop++;
  }
}
