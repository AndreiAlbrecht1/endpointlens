import { ClassDeclaration, Decorator, Expression, MethodDeclaration, Node, ParameterDeclaration } from 'ts-morph';
import { Context } from './context';

export interface Enhancers {
  guards: string[];
  pipes: string[];
  interceptors: string[];
  filters: string[];
}

type EnhancerKind = keyof Enhancers;

export interface Route {
  method: string;
  path: string;
  controller: ClassDeclaration;
  handler: MethodDeclaration;
  enhancers: Enhancers;
  enhancerMethods: Node[];
  bodyValidated: boolean[];
  libraryResponse: boolean;
}

export interface GlobalConfig {
  prefix: string;
  enhancers: Enhancers;
  globalValidationPipe: boolean;
}

export const HTTP_VERBS = new Set(['Get', 'Post', 'Put', 'Patch', 'Delete', 'Options', 'Head', 'All', 'Search']);

const ENHANCER_KINDS: EnhancerKind[] = ['guards', 'pipes', 'interceptors', 'filters'];
const ENHANCER_HOOK: Record<EnhancerKind, string> = { guards: 'canActivate', pipes: 'transform', interceptors: 'intercept', filters: 'catch' };
const ENHANCER_DECORATOR = new Map<string, EnhancerKind>([['UseGuards', 'guards'], ['UsePipes', 'pipes'], ['UseInterceptors', 'interceptors'], ['UseFilters', 'filters']]);
const APP_TOKEN = new Map<string, EnhancerKind>([['APP_GUARD', 'guards'], ['APP_PIPE', 'pipes'], ['APP_INTERCEPTOR', 'interceptors'], ['APP_FILTER', 'filters']]);
const GLOBAL_CALL = new Map<string, EnhancerKind>([['useGlobalGuards', 'guards'], ['useGlobalPipes', 'pipes'], ['useGlobalInterceptors', 'interceptors'], ['useGlobalFilters', 'filters']]);
const VALIDATION_PIPE = /Validation|Zod|TypeBox|Schema|Joi/i;
const VALIDATION_DECORATOR = /Validat|Zod/;
const LIBRARY_RESPONSE_DECORATOR = /^(Res|Response)$/;
const PASSTHROUGH = /passthrough\s*:\s*true/;

const emptyEnhancers = (): Enhancers => ({ guards: [], pipes: [], interceptors: [], filters: [] });

function literal(e: Node | undefined): string | undefined {
  if (e && (Node.isStringLiteral(e) || Node.isNoSubstitutionTemplateLiteral(e))) return e.getLiteralText();
  return undefined;
}

function firstLiteral(e: Node | undefined): string | undefined {
  if (e && Node.isArrayLiteralExpression(e)) return literal(e.getElements()[0]) ?? '';
  return literal(e);
}

function pathArg(decorator: Decorator): string {
  const arg = decorator.getArguments()[0];
  if (!arg) return '';
  const text = literal(arg);
  if (text !== undefined) return text;
  if (Node.isArrayLiteralExpression(arg)) return literal(arg.getElements()[0]) ?? '';
  if (Node.isObjectLiteralExpression(arg)) {
    const pathProperty = arg.getProperty('path');
    if (!pathProperty || !Node.isPropertyAssignment(pathProperty)) return '';
    return firstLiteral(pathProperty.getInitializer()) ?? '';
  }
  return `{${arg.getText()}}`;
}

function versionOf(...decorators: (Decorator | undefined)[]): string | undefined {
  for (const decorator of decorators) {
    if (!decorator) continue;
    if (decorator.getName() === 'Version') return literal(decorator.getArguments()[0]);
    const arg = decorator.getArguments()[0];
    if (!arg || !Node.isObjectLiteralExpression(arg)) continue;
    const version = arg.getProperty('version');
    if (version && Node.isPropertyAssignment(version)) return literal(version.getInitializer());
  }
  return undefined;
}

function joinPath(...parts: (string | undefined)[]): string {
  const segments = parts
    .filter((p) => p && p !== '/')
    .map((p) => p!.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean);
  return '/' + segments.join('/');
}

function enhancerClassName(e: Expression | Node): string | undefined {
  if (Node.isIdentifier(e)) return e.getText();
  if (Node.isNewExpression(e)) return e.getExpression().getText();
  if (Node.isCallExpression(e)) return e.getExpression().getText().split('.')[0];
  return undefined;
}

export function readGlobalConfig(ctx: Context): GlobalConfig {
  const enhancers = emptyEnhancers();
  let prefix = '';
  let globalValidationPipe = false;

  const register = (kind: EnhancerKind, className: string | undefined) => {
    if (!className) return;
    enhancers[kind].push(className);
    if (kind === 'pipes' && VALIDATION_PIPE.test(className)) globalValidationPipe = true;
  };

  for (const sf of ctx.files) {
    sf.forEachDescendant((n) => {
      if (Node.isCallExpression(n)) {
        const callee = n.getExpression();
        if (!Node.isPropertyAccessExpression(callee)) return;
        const name = callee.getName();
        if (name === 'setGlobalPrefix') prefix = literal(n.getArguments()[0]) ?? prefix;
        const kind = GLOBAL_CALL.get(name);
        if (kind) for (const arg of n.getArguments()) register(kind, enhancerClassName(arg));
        return;
      }

      if (!Node.isObjectLiteralExpression(n)) return;
      const provide = n.getProperty('provide');
      if (!provide || !Node.isPropertyAssignment(provide)) return;
      const kind = APP_TOKEN.get(provide.getInitializer()?.getText() ?? '');
      if (!kind) return;
      for (const key of ['useClass', 'useValue', 'useExisting']) {
        const property = n.getProperty(key);
        if (property && Node.isPropertyAssignment(property)) register(kind, enhancerClassName(property.getInitializer()!));
      }
    });
  }

  return { prefix, enhancers, globalValidationPipe };
}

function enhancersFromDecorators(decorators: Decorator[]): Enhancers {
  const enhancers = emptyEnhancers();
  for (const decorator of decorators) {
    const kind = ENHANCER_DECORATOR.get(decorator.getName());
    if (!kind) continue;
    for (const arg of decorator.getArguments()) {
      const className = enhancerClassName(arg);
      if (className) enhancers[kind].push(className);
    }
  }
  return enhancers;
}

function usesLibraryResponse(handler: MethodDeclaration): boolean {
  return handler.getParameters().some((p) => p.getDecorators().some((d) =>
    LIBRARY_RESPONSE_DECORATOR.test(d.getName()) && !PASSTHROUGH.test(d.getArguments()[0]?.getText() ?? '')));
}

export function discoverRoutes(ctx: Context, global: GlobalConfig): Route[] {
  const classByName = new Map<string, ClassDeclaration>();
  const typeNames = new Set<string>();
  for (const sf of ctx.files) {
    for (const c of sf.getClasses()) if (c.getName()) classByName.set(c.getName()!, c);
  }
  for (const sf of ctx.files) {
    for (const i of sf.getInterfaces()) typeNames.add(i.getName());
    for (const a of sf.getTypeAliases()) typeNames.add(a.getName());
  }

  const hookMethods = (classNames: string[], kind: EnhancerKind) => classNames
    .map((name) => classByName.get(name)?.getMethod(ENHANCER_HOOK[kind]))
    .filter(Boolean) as Node[];

  const isBodyValidated = (param: ParameterDeclaration, paramPipes: string[], validationInScope: boolean, handlerValidates: boolean) => {
    const typeName = param.getTypeNode()?.getText()?.replace('[]', '');
    const isNamedType = !!typeName && /^[A-Z]\w*$/.test(typeName);
    const isClassDto = isNamedType && classByName.has(typeName!);
    const definedOutsideRoot = isNamedType && !isClassDto && !typeNames.has(typeName!);
    const validated = isClassDto && (validationInScope || paramPipes.some((p) => VALIDATION_PIPE.test(p)));
    return handlerValidates || definedOutsideRoot || validated;
  };

  const routes: Route[] = [];
  for (const sf of ctx.files) {
    for (const controller of sf.getClasses()) {
      const controllerDecorator = controller.getDecorator('Controller');
      if (!controllerDecorator) continue;
      const controllerPrefix = pathArg(controllerDecorator);
      const controllerEnhancers = enhancersFromDecorators(controller.getDecorators());

      for (const handler of controller.getMethods()) {
        const verb = handler.getDecorators().find((d) => HTTP_VERBS.has(d.getName()));
        if (!verb) continue;

        const version = versionOf(handler.getDecorator('Version'), controllerDecorator);
        const handlerEnhancers = enhancersFromDecorators(handler.getDecorators());
        const enhancers = emptyEnhancers();
        const enhancerMethods: Node[] = [];
        for (const kind of ENHANCER_KINDS) {
          enhancers[kind] = [...new Set([...global.enhancers[kind], ...controllerEnhancers[kind], ...handlerEnhancers[kind]])];
          enhancerMethods.push(...hookMethods(enhancers[kind], kind));
        }

        const validationInScope = global.globalValidationPipe || enhancers.pipes.some((p) => VALIDATION_PIPE.test(p));
        const handlerValidates = handler.getDecorators().some((d) => VALIDATION_DECORATOR.test(d.getName()));
        const paramPipes: string[] = [];
        const bodyValidated: boolean[] = [];
        for (const param of handler.getParameters()) {
          for (const decorator of param.getDecorators()) {
            const pipes = decorator.getArguments().map(enhancerClassName).filter(Boolean) as string[];
            paramPipes.push(...pipes);
            if (decorator.getName() === 'Body') bodyValidated.push(isBodyValidated(param, pipes, validationInScope, handlerValidates));
          }
        }
        enhancerMethods.push(...hookMethods(paramPipes, 'pipes'));
        enhancers.pipes = [...new Set([...enhancers.pipes, ...paramPipes])];

        routes.push({
          method: verb.getName().toUpperCase(),
          path: joinPath(global.prefix, version ? `v${version}` : undefined, controllerPrefix, pathArg(verb)),
          controller,
          handler,
          enhancers,
          enhancerMethods,
          bodyValidated,
          libraryResponse: usesLibraryResponse(handler),
        });
      }
    }
  }
  return routes;
}
