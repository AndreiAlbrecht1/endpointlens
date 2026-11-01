import { ClassDeclaration, MethodDeclaration, Node } from 'ts-morph';
import { ClassInfo, ModuleInfo, SmellInstance, Thresholds, UnitInfo } from '../types';
import { Context } from './context';
import { Route } from './routes';
import { UnitIndex, ownerClass } from './units';
import { getOrCreate } from './util';

export const GENERIC_SMELLS = [
  'LongMethod', 'ComplexMethod', 'DeepNesting', 'LongParameterList', 'GodClass', 'FeatureEnvy',
  'DuplicatedCode', 'ComplexConditional', 'DeadCode', 'CyclicDependency', 'TypeEscape', 'SwallowedException',
] as const;

export const NESTJS_SMELLS = [
  'FatController', 'RepositoryInController', 'ConstructorOverInjection', 'GodService', 'ForwardRef',
  'BodyWithoutValidation', 'GenericException', 'QueryInLoop', 'GlobalModuleWithProviders',
  'LibraryResponseObject', 'BarrelImport', 'RequestScope', 'EntityInResponse', 'DuplicateProvider',
] as const;

export const ALL_SMELLS = [...GENERIC_SMELLS, ...NESTJS_SMELLS];

const NESTJS_SMELL_SET = new Set<string>(NESTJS_SMELLS);
const ORM_TYPE = /^(Repository|EntityRepository|MongoRepository|TreeRepository|Model|PrismaService|PrismaClient|DataSource|EntityManager|Knex)\b/;
const ORM_DECORATOR = /^Inject(Repository|Model|DataSource|EntityManager|Connection|Knex)$/;
const INFRA_PROVIDER = /(Config|Logger|Log|Cache|Redis|Prisma|Database|Db|Connection|Mail|Mailer|Email|Http|Queue|Event|Gateway|Socket|Storage|S3|Env|Crypto|Encrypt|Metric|Telemetry|Sentry|Rollbar|Cls|Context|Health|Knex|Mongo|TypeOrm|Sql|Client|Jwt|Translat|I18n|Throttl|Schedul|Ogma|Winston|Pino|Kafka|Nats|Rabbit|Grpc|Network|CircuitBreaker|Fetch|Axios)/i;
const CROSS_CUTTING_DEP = /^(Logger|\w*Logger\w*|ConfigService|\w*Config\w*|Reflector|ModuleRef|HttpService|EventEmitter2|CACHE_MANAGER|Cache)$/;
const USE_CASE_DEP = /(UseCase|Usecase|Command|Query|Handler|Bus)$|^(Get|Create|Update|Delete|List|Find)[A-Z]/;
const ENTITY_DECORATOR = /^(Entity|Schema|Table)$/;
const LIFECYCLE = /^(onModuleInit|onModuleDestroy|onApplicationBootstrap|onApplicationShutdown|beforeApplicationShutdown|canActivate|transform|intercept|catch|use|validate|serialize|deserialize|configure|toString|constructor)$/;
const IDENTIFIER = /^[A-Za-z_]\w*$/;

export interface SmellInput {
  ctx: Context;
  idx: UnitIndex;
  routes: Route[];
  classes: ClassInfo[];
  modules: ModuleInfo[];
  fileCycles: string[][];
  t: Thresholds;
}

type Report = (smell: string, file: string, line: number, entity: string, message: string) => void;

function httpReachableUnits(routes: Route[], idx: UnitIndex): Set<string> {
  const reachable = new Set<string>();
  const pending: string[] = [];
  for (const route of routes) {
    for (const node of [route.handler, ...route.enhancerMethods]) {
      const id = idx.nodeToId.get(node);
      if (id) pending.push(id);
    }
  }
  while (pending.length) {
    const id = pending.pop()!;
    if (reachable.has(id)) continue;
    reachable.add(id);
    for (const callee of idx.units.get(id)?.calls ?? []) pending.push(callee);
  }
  return reachable;
}

function isDeadMethod(u: UnitInfo, idx: UnitIndex, called: Set<string>, handlerIds: Set<string>): boolean {
  if (u.kind !== 'method' || !u.className || called.has(u.id) || handlerIds.has(u.id) || LIFECYCLE.test(u.name)) return false;
  const node = idx.idToNode.get(u.id)!;
  const cls = ownerClass(node);
  const decorated = Node.isMethodDeclaration(node) && node.getDecorators().length > 0;
  const isPublic = Node.isMethodDeclaration(node) && !node.hasModifier('private') && !node.hasModifier('protected');
  const viaInterface = !!cls && (cls.getImplements().length > 0 || !!cls.getExtends());
  return !!cls?.getDecorator('Injectable') && !decorated && isPublic && !viaInterface;
}

function isStaticMethod(u: UnitInfo, idx: UnitIndex): boolean {
  const node = idx.idToNode.get(u.id);
  return !!node && Node.isMethodDeclaration(node) && node.isStatic();
}

function detectUnitSmells(report: Report, { idx, routes, t }: SmellInput) {
  const handlerIds = new Set<string>();
  for (const route of routes) {
    const id = idx.nodeToId.get(route.handler);
    if (id) handlerIds.add(id);
  }
  const called = new Set<string>();
  for (const u of idx.units.values()) for (const callee of u.calls) called.add(callee);
  const httpReachable = httpReachableUnits(routes, idx);

  for (const u of idx.units.values()) {
    const x = u.metrics;
    const at = (smell: string, message: string) => report(smell, u.file, u.startLine, u.id, message);
    const isHandler = handlerIds.has(u.id);
    const accesses = x.localAccesses + x.foreignAccesses;
    const laa = accesses ? x.localAccesses / accesses : 1;

    if (x.lloc > t.longMethodLloc) at('LongMethod', `${x.lloc} instruções (limite ${t.longMethodLloc})`);
    if (x.cc > t.complexMethodCc || x.cognitive > t.complexMethodCognitive) at('ComplexMethod', `CC ${x.cc}, cognitiva ${x.cognitive}`);
    if (x.maxNesting > t.deepNesting) at('DeepNesting', `aninhamento ${x.maxNesting}`);
    if (!isHandler && x.params > t.longParameterList) at('LongParameterList', `${x.params} parâmetros`);
    if (u.kind === 'method' && u.className && !isStaticMethod(u, idx) && x.foreignAccesses > t.featureEnvyAtfd && laa < t.featureEnvyLaa) {
      at('FeatureEnvy', `${x.foreignAccesses} acessos a dados de outras classes, LAA ${laa.toFixed(2)}`);
    }
    if (x.duplicatedLines > 0) at('DuplicatedCode', `${x.duplicatedLines} linhas duplicadas`);
    if (x.maxLogicalOps > t.complexConditionalOps) at('ComplexConditional', `${x.maxLogicalOps} operadores lógicos numa condição`);
    if (x.anyCount > 0 || x.doubleCast > 0 || x.tsIgnore > 0) at('TypeEscape', `any ${x.anyCount}, cast duplo ${x.doubleCast}, ts-ignore ${x.tsIgnore}`);
    if (x.emptyCatch + x.logOnlyCatch > 0) at('SwallowedException', `catch vazio ${x.emptyCatch}, só log ${x.logOnlyCatch}`);
    if (x.genericThrow > 0 && u.kind !== 'constructor' && httpReachable.has(u.id)) at('GenericException', `${x.genericThrow} throw new Error`);
    if (x.dbCallsInLoop > 0) at('QueryInLoop', `${x.dbCallsInLoop} consultas ao banco dentro de laço`);
    if (isHandler && (x.cc > t.fatControllerCc || x.lloc > t.fatControllerLloc || x.dbCalls > 0)) {
      at('FatController', `handler com CC ${x.cc}, ${x.lloc} instruções, ${x.dbCalls} acessos diretos ao banco`);
    }
    if (isDeadMethod(u, idx, called, handlerIds)) at('DeadCode', 'método público de provider sem chamadas no projeto');
  }
}

function controllerUsage(ctx: Context): Map<string, number> {
  const usage = new Map<string, number>();
  for (const sf of ctx.files) {
    for (const c of sf.getClasses()) {
      if (!c.getDecorator('Controller')) continue;
      for (const ctor of c.getConstructors()) {
        for (const p of ctor.getParameters()) {
          const typeName = p.getTypeNode()?.getText();
          if (typeName) usage.set(typeName, (usage.get(typeName) ?? 0) + 1);
        }
      }
    }
  }
  return usage;
}

function isRequestScoped(node: ClassDeclaration | undefined): boolean {
  if (!node) return false;
  if (node.getDecorators().some((d) => /Scope\.REQUEST/.test(d.getText()))) return true;
  return node.getConstructors().some((k) => k.getParameters().some((p) =>
    p.getDecorators().some((d) => /^Inject$/.test(d.getName()) && /\bREQUEST\b|\bCONTEXT\b/.test(d.getText()))));
}

function injectsOrm(node: ClassDeclaration | undefined): boolean {
  return !!node?.getConstructors().some((k) => k.getParameters().some((p) =>
    ORM_TYPE.test(p.getTypeNode()?.getText() ?? '') || p.getDecorators().some((d) => ORM_DECORATOR.test(d.getName()))));
}

function detectClassSmells(report: Report, { ctx, classes, t }: SmellInput, classByName: Map<string, ClassDeclaration>) {
  const usedByControllers = controllerUsage(ctx);

  for (const ci of classes) {
    const node = classByName.get(ci.name);
    const at = (smell: string, message: string) => report(smell, ci.file, node?.getStartLineNumber() ?? 1, ci.id, message);
    const x = ci.metrics;

    if (x.wmc >= t.godClassWmc && x.tcc < t.godClassTcc && x.atfd > t.godClassAtfd) at('GodClass', `WMC ${x.wmc}, TCC ${x.tcc}, ATFD ${x.atfd}`);

    if (ci.kind === 'provider' || ci.kind === 'controller') {
      const deps = node?.getConstructors()[0]?.getParameters() ?? [];
      const ownDeps = deps.filter((p) => !CROSS_CUTTING_DEP.test((p.getTypeNode()?.getText() ?? p.getName()).replace(/<.*/, ''))).length;
      const onlyUseCases = ci.kind === 'controller' && deps.length > 0 && deps.every((p) => USE_CASE_DEP.test(p.getTypeNode()?.getText() ?? ''));
      if (ownDeps > t.constructorOverInjection && !onlyUseCases) {
        at('ConstructorOverInjection', `${ownDeps} dependências injetadas (sem contar logger e configuração)`);
      }
    }

    if (ci.kind === 'provider' && isRequestScoped(node)) {
      at('RequestScope', 'provider com escopo de requisição: é recriado a cada requisição e propaga o escopo a quem o injeta');
    }

    const controllers = usedByControllers.get(ci.name) ?? 0;
    if (ci.kind === 'provider' && controllers > t.godServiceControllers && x.loc > t.godServiceLoc) {
      at('GodService', `usado por ${usedByControllers.get(ci.name)} controllers, ${x.loc} linhas`);
    }

    if (ci.kind === 'controller' && injectsOrm(node)) at('RepositoryInController', 'controller injeta repositório/cliente de ORM diretamente');
  }
}

function returnedEntity(handler: MethodDeclaration, classByName: Map<string, ClassDeclaration>): string | undefined {
  const isEntity = (name: string | undefined) =>
    !!name && !!classByName.get(name)?.getDecorators().some((d) => ENTITY_DECORATOR.test(d.getName()));

  const declared = handler.getReturnTypeNode()?.getText();
  if (declared) {
    const match = /^(?:Promise<)?\s*(\w+)(?:\[\])?\s*>?$/.exec(declared.replace(/\s+/g, ''));
    return match && isEntity(match[1]) ? match[1] : undefined;
  }

  try {
    let type = handler.getReturnType();
    if (type.getSymbol()?.getName() === 'Promise') type = type.getTypeArguments()[0] ?? type;
    if (type.isArray()) type = type.getArrayElementType() ?? type;
    const name = type.getSymbol()?.getName();
    return isEntity(name) ? name : undefined;
  } catch {
    return undefined;
  }
}

function detectRouteSmells(report: Report, { ctx, routes }: SmellInput, classByName: Map<string, ClassDeclaration>) {
  const where = (r: Route) => [ctx.rel(r.handler.getSourceFile()), r.handler.getStartLineNumber(), `${r.method} ${r.path}`] as const;

  for (const r of routes) {
    for (const validated of r.bodyValidated) {
      if (!validated) report('BodyWithoutValidation', ...where(r), '@Body() sem DTO de classe validado (ValidationPipe ausente ou tipo não é classe)');
    }
  }
  for (const r of routes) {
    if (r.libraryResponse) report('LibraryResponseObject', ...where(r), '@Res() sem passthrough: a resposta passa ao largo de interceptors e serialização');
  }
  for (const r of routes) {
    const entity = returnedEntity(r.handler, classByName);
    if (entity) report('EntityInResponse', ...where(r), `handler devolve a entidade ${entity}, sem DTO de resposta`);
  }
}

function detectModuleSmells(report: Report, { modules }: SmellInput, classByName: Map<string, ClassDeclaration>) {
  for (const m of modules) {
    const business = m.providers.filter((p) => IDENTIFIER.test(p) && !INFRA_PROVIDER.test(p));
    if (m.isGlobal && business.length > 0) {
      report('GlobalModuleWithProviders', m.file, 1, m.name, `@Global() com ${business.length} providers de negócio (${business.slice(0, 3).join(', ')})`);
    }
  }

  const declaredIn = new Map<string, ModuleInfo[]>();
  for (const m of modules) {
    for (const provider of new Set(m.providers)) {
      if (classByName.get(provider)?.getDecorator('Injectable')) getOrCreate(declaredIn, provider, () => []).push(m);
    }
  }
  for (const [provider, owners] of declaredIn) {
    if (owners.length <= 1) continue;
    const names = owners.slice(0, 3).map((m) => m.name).join(', ');
    report('DuplicateProvider', owners[0].file, 1, provider, `provider declarado em ${owners.length} módulos (${names}): uma instância por módulo`);
  }
}

function detectFileSmells(report: Report, { ctx, fileCycles }: SmellInput, classByName: Map<string, ClassDeclaration>) {
  const isNestComponent = (c: ClassDeclaration) => !!(c.getDecorator('Module') || c.getDecorator('Injectable') || c.getDecorator('Controller'));
  const isModuleOrProvider = (name: string) => {
    const c = classByName.get(name);
    return !!c && !!(c.getDecorator('Module') || c.getDecorator('Injectable'));
  };

  for (const sf of ctx.files) {
    if (!sf.getClasses().some(isNestComponent)) continue;
    for (const imp of sf.getImportDeclarations()) {
      const target = imp.getModuleSpecifierSourceFile();
      if (!target || !ctx.inProject(target) || !/[\\/]index\.ts$/.test(target.getFilePath())) continue;
      const names = imp.getNamedImports().map((n) => n.getName()).filter(isModuleOrProvider);
      if (names.length) {
        report('BarrelImport', ctx.rel(sf), imp.getStartLineNumber(), ctx.rel(sf), `importa ${names.slice(0, 3).join(', ')} por ${imp.getModuleSpecifierValue()}`);
      }
    }
  }

  for (const sf of ctx.files) {
    sf.forEachDescendant((n) => {
      if (Node.isCallExpression(n) && n.getExpression().getText() === 'forwardRef') {
        report('ForwardRef', ctx.rel(sf), n.getStartLineNumber(), ctx.rel(sf), n.getParent()?.getText().slice(0, 80) ?? 'forwardRef');
      }
    });
  }

  for (const cycle of fileCycles) {
    report('CyclicDependency', cycle[0], 1, cycle.join(' -> '), `ciclo de importação entre ${cycle.length} arquivos`);
  }
}

export function detectSmells(input: SmellInput): SmellInstance[] {
  const smells: SmellInstance[] = [];
  const report: Report = (smell, file, line, entity, message) =>
    smells.push({ smell, category: NESTJS_SMELL_SET.has(smell) ? 'nestjs' : 'generic', file, line, entity, message });

  const classByName = new Map<string, ClassDeclaration>();
  for (const sf of input.ctx.files) for (const c of sf.getClasses()) if (c.getName()) classByName.set(c.getName()!, c);

  detectUnitSmells(report, input);
  detectClassSmells(report, input, classByName);
  detectRouteSmells(report, input, classByName);
  detectModuleSmells(report, input, classByName);
  detectFileSmells(report, input, classByName);
  return smells;
}

export function unitsWithSmell(smells: SmellInstance[]): Map<string, Map<string, number>> {
  const byEntity = new Map<string, Map<string, number>>();
  for (const s of smells) {
    const counts = getOrCreate(byEntity, s.entity, () => new Map<string, number>());
    counts.set(s.smell, (counts.get(s.smell) ?? 0) + 1);
  }
  return byEntity;
}
