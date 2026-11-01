import path from 'node:path';
import { ClassDeclaration, Node, SyntaxKind } from 'ts-morph';
import { ClassInfo, ClassKind, ModuleInfo } from '../types';
import { Context } from './context';
import { UnitIndex, ownerClass } from './units';
import { getOrCreate } from './util';

const round3 = (x: number) => Number(x.toFixed(3));
const withoutGenerics = (name: string) => name.replace(/<.*/, '');

function classKind(c: ClassDeclaration): ClassKind {
  if (c.getDecorator('Controller')) return 'controller';
  if (c.getDecorator('Module')) return 'module';
  if (c.getDecorator('Injectable') || c.getDecorator('Resolver')) return 'provider';
  if (c.getDecorator('Entity') || c.getDecorator('Schema') || c.getDecorator('Table')) return 'entity';
  if (/(Dto|Input|Request|Response|Args)$/.test(c.getName() ?? '')) return 'dto';
  return 'other';
}

const classId = (ctx: Context, c: ClassDeclaration) =>
  `${ctx.rel(c.getSourceFile())}::${c.getName() ?? `anon@${c.getStartLineNumber()}`}`;

function attributesOf(c: ClassDeclaration): Set<string> {
  const attributes = new Set(c.getProperties().filter((p) => !p.isStatic()).map((p) => p.getName()));
  for (const ctor of c.getConstructors()) {
    for (const p of ctor.getParameters()) if (p.getScope() || p.isReadonly()) attributes.add(p.getName());
  }
  return attributes;
}

function lackOfCohesion(attributes: Set<string>, access: Set<string>[]): number {
  const methods = access.length;
  if (methods <= 1 || attributes.size === 0) return 0;
  const meanMethodsPerAttribute = [...attributes]
    .reduce((total, a) => total + access.filter((s) => s.has(a)).length, 0) / attributes.size;
  return (meanMethodsPerAttribute - methods) / (1 - methods);
}

function tightCohesion(access: Set<string>[]): number {
  const methods = access.length;
  if (methods <= 1) return 1;
  let connectedPairs = 0;
  for (let i = 0; i < methods; i++) {
    for (let j = i + 1; j < methods; j++) {
      if ([...access[i]].some((a) => access[j].has(a))) connectedPairs++;
    }
  }
  return connectedPairs / ((methods * (methods - 1)) / 2);
}

function inheritanceDepth(c: ClassDeclaration, byName: Map<string, ClassDeclaration>): number {
  let depth = 0;
  const seen = new Set<ClassDeclaration>();
  for (let current: ClassDeclaration | undefined = c; current && !seen.has(current);) {
    seen.add(current);
    const base = current.getExtends();
    if (!base) break;
    depth++;
    current = byName.get(withoutGenerics(base.getExpression().getText()));
  }
  return depth;
}

export function computeClasses(ctx: Context, idx: UnitIndex, moduleOfFile: (file: string) => string | undefined): ClassInfo[] {
  const all = ctx.files.flatMap((f) => f.getClasses());
  const byName = new Map<string, ClassDeclaration>();
  for (const c of all) if (c.getName()) byName.set(c.getName()!, c);

  const childCount = new Map<ClassDeclaration, number>();
  for (const c of all) {
    const base = byName.get(withoutGenerics(c.getExtends()?.getExpression().getText() ?? ''));
    if (base) childCount.set(base, (childCount.get(base) ?? 0) + 1);
  }

  const unitsOfClass = new Map<ClassDeclaration, string[]>();
  for (const [id, node] of idx.idToNode) {
    const owner = ownerClass(node);
    if (owner) getOrCreate(unitsOfClass, owner, () => []).push(id);
  }

  return all.map((c) => {
    const attributes = attributesOf(c);
    const methods = (unitsOfClass.get(c) ?? [])
      .map((id) => ({ node: idx.idToNode.get(id)!, unit: idx.units.get(id)! }))
      .filter((m) => m.unit.kind !== 'constructor');

    const access = methods.map((m) => {
      const used = new Set<string>();
      m.node.forEachDescendant((n) => {
        if (Node.isPropertyAccessExpression(n) && n.getExpression().getKind() === SyntaxKind.ThisKeyword && attributes.has(n.getName())) {
          used.add(n.getName());
        }
      });
      return used;
    });

    const coupled = new Set<ClassDeclaration>();
    c.forEachDescendant((n) => {
      if (!Node.isTypeReference(n) && !Node.isNewExpression(n) && !Node.isExpressionWithTypeArguments(n)) return;
      const referenced = Node.isNewExpression(n) ? n.getExpression() : (n as any).getTypeName?.() ?? (n as any).getExpression?.();
      const name = referenced?.getText?.();
      const target = name && byName.get(name.split('.').pop()!);
      if (target && target !== c) coupled.add(target);
    });

    const externalCalls = new Set<string>();
    for (const m of methods) {
      for (const callee of m.unit.calls) {
        const calleeUnit = idx.units.get(callee);
        if (calleeUnit?.className !== c.getName()) externalCalls.add(callee);
        const target = calleeUnit?.className && byName.get(calleeUnit.className);
        if (target && target !== c) coupled.add(target);
      }
    }

    const file = ctx.rel(c.getSourceFile());
    return {
      id: classId(ctx, c),
      file,
      name: c.getName() ?? 'anonymous',
      kind: classKind(c),
      module: moduleOfFile(file),
      isAbstract: c.isAbstract(),
      metrics: {
        loc: c.getEndLineNumber() - c.getStartLineNumber() + 1,
        methods: methods.length,
        attributes: attributes.size,
        wmc: methods.reduce((total, m) => total + m.unit.metrics.cc, 0),
        cbo: coupled.size,
        rfc: methods.length + externalCalls.size,
        lcom: round3(lackOfCohesion(attributes, access)),
        tcc: round3(tightCohesion(access)),
        dit: inheritanceDepth(c, byName),
        noc: childCount.get(c) ?? 0,
        injections: c.getConstructors().reduce((most, k) => Math.max(most, k.getParameters().length), 0),
        atfd: methods.reduce((total, m) => total + m.unit.metrics.foreignAccesses, 0),
      },
    };
  });
}

function moduleList(c: ClassDeclaration, key: string): string[] {
  const options = c.getDecorator('Module')!.getArguments()[0];
  if (!options || !Node.isObjectLiteralExpression(options)) return [];
  const property = options.getProperty(key);
  if (!property || !Node.isPropertyAssignment(property)) return [];
  const list = property.getInitializer();
  if (!list || !Node.isArrayLiteralExpression(list)) return [];

  return list.getElements().map((element) => {
    const text = element.getText();
    const forwardRef = /forwardRef\(\s*\(\)\s*=>\s*(\w+)/.exec(text);
    if (forwardRef) return forwardRef[1];
    if (Node.isObjectLiteralExpression(element)) {
      const provider = element.getProperty('useClass') ?? element.getProperty('provide');
      return provider && Node.isPropertyAssignment(provider) ? provider.getInitializer()!.getText() : text;
    }
    return text.split(/[.(]/)[0].replace(/^\.\.\./, '');
  });
}

export function computeModules(ctx: Context): { modules: ModuleInfo[]; moduleOfFile: (file: string) => string | undefined } {
  const moduleClasses = ctx.files.flatMap((f) => f.getClasses()).filter((c) => c.getDecorator('Module'));
  const moduleNames = new Set(moduleClasses.map((c) => c.getName()!).filter(Boolean));

  const moduleDirs = moduleClasses
    .map((c) => ({ name: c.getName()!, dir: path.posix.dirname(ctx.rel(c.getSourceFile())) }))
    .sort((a, b) => b.dir.length - a.dir.length);
  const moduleOfFile = (file: string) => moduleDirs.find((d) => d.dir === '.' || file.startsWith(d.dir + '/'))?.name;

  const abstractTypes = new Map<string, number>();
  const allTypes = new Map<string, number>();
  for (const sf of ctx.files) {
    const owner = moduleOfFile(ctx.rel(sf));
    if (!owner) continue;
    const classes = sf.getClasses();
    const interfaces = sf.getInterfaces();
    allTypes.set(owner, (allTypes.get(owner) ?? 0) + classes.length + interfaces.length);
    abstractTypes.set(owner, (abstractTypes.get(owner) ?? 0) + classes.filter((c) => c.isAbstract()).length + interfaces.length);
  }

  const imports = new Map(moduleClasses.map((c) => [c.getName()!, moduleList(c, 'imports').filter((i) => moduleNames.has(i))]));

  const modules = moduleClasses.map((c): ModuleInfo => {
    const name = c.getName()!;
    const ce = new Set(imports.get(name)).size;
    const ca = [...imports.entries()].filter(([other, imported]) => other !== name && imported.includes(name)).length;
    const instability = ca + ce ? ce / (ca + ce) : 0;
    const types = allTypes.get(name) ?? 0;
    const abstractness = types ? (abstractTypes.get(name) ?? 0) / types : 0;
    return {
      name,
      file: ctx.rel(c.getSourceFile()),
      isGlobal: !!c.getDecorator('Global'),
      imports: imports.get(name) ?? [],
      providers: moduleList(c, 'providers'),
      controllers: moduleList(c, 'controllers'),
      exports: moduleList(c, 'exports'),
      ca,
      ce,
      instability: round3(instability),
      abstractness: round3(abstractness),
      distance: round3(Math.abs(abstractness + instability - 1)),
    };
  });

  return { modules, moduleOfFile };
}
