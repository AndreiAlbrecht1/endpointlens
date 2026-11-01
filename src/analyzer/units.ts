import { ClassDeclaration, Node, SourceFile, SyntaxKind } from 'ts-morph';
import { UnitInfo } from '../types';
import { Context } from './context';
import * as metrics from './metrics';
import { round } from './util';

export interface UnitIndex {
  units: Map<string, UnitInfo>;
  nodeToId: Map<Node, string>;
  idToNode: Map<string, Node>;
}

export type DupIndex = Map<string, Set<number>>;

export interface UnitDescriptor {
  id: string;
  node: Node;
  name: string;
  kind: UnitInfo['kind'];
  className?: string;
  startLine: number;
  endLine: number;
}

const isFunctionExpressionLike = (n: Node) => Node.isArrowFunction(n) || Node.isFunctionExpression(n);

export function isUnitNode(n: Node): boolean {
  if (Node.isMethodDeclaration(n) || Node.isFunctionDeclaration(n) || Node.isConstructorDeclaration(n)) return !!n.getBody();
  if (Node.isGetAccessorDeclaration(n) || Node.isSetAccessorDeclaration(n)) return !!n.getBody();
  if (isFunctionExpressionLike(n)) {
    const parent = n.getParent();
    return !!parent && (Node.isVariableDeclaration(parent) || Node.isPropertyDeclaration(parent) || Node.isPropertyAssignment(parent));
  }
  return false;
}

function unitName(n: Node): { name: string; kind: UnitInfo['kind'] } {
  if (Node.isConstructorDeclaration(n)) return { name: 'constructor', kind: 'constructor' };
  if (Node.isGetAccessorDeclaration(n)) return { name: `get ${n.getName()}`, kind: 'accessor' };
  if (Node.isSetAccessorDeclaration(n)) return { name: `set ${n.getName()}`, kind: 'accessor' };
  if (Node.isMethodDeclaration(n)) return { name: n.getName(), kind: 'method' };
  if (Node.isFunctionDeclaration(n)) return { name: n.getName() ?? `default@${n.getStartLineNumber()}`, kind: 'function' };
  const parent = n.getParent() as any;
  return { name: parent?.getName?.() ?? `anon@${n.getStartLineNumber()}`, kind: 'arrow' };
}

export function ownerClass(n: Node): ClassDeclaration | undefined {
  return n.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);
}

export function describeUnits(sf: SourceFile, file: string): UnitDescriptor[] {
  const descriptors: UnitDescriptor[] = [];
  const usedIds = new Set<string>();

  sf.forEachDescendant((n) => {
    if (!isUnitNode(n)) return;
    if (isFunctionExpressionLike(n) && n.getParent()?.getFirstAncestor(isUnitNode)) return;

    const className = ownerClass(n)?.getName();
    const { name, kind } = unitName(n);
    let id = `${file}::${className ? `${className}.` : ''}${name}`;
    if (usedIds.has(id)) id = `${id}#${n.getStartLineNumber()}`;
    usedIds.add(id);

    descriptors.push({ id, node: n, name, kind, className, startLine: n.getStartLineNumber(), endLine: n.getEndLineNumber() });
  });

  return descriptors;
}

function countDuplicatedLines(lines: Set<number> | undefined, start: number, end: number): number {
  if (!lines) return 0;
  let count = 0;
  for (let line = start; line <= end; line++) if (lines.has(line)) count++;
  return count;
}

export function collectUnits(ctx: Context, duplication: DupIndex): UnitIndex {
  const units = new Map<string, UnitInfo>();
  const nodeToId = new Map<Node, string>();
  const idToNode = new Map<string, Node>();

  for (const sf of ctx.files) {
    const file = ctx.rel(sf);
    for (const { id, node, name, kind, className, startLine, endLine } of describeUnits(sf, file)) {
      const cc = metrics.cyclomatic(node);
      const h = metrics.halstead(node);
      const loc = endLine - startLine + 1;

      units.set(id, {
        id, file, className, name, kind, startLine, endLine, calls: [],
        metrics: {
          loc,
          lloc: metrics.logicalLines(node),
          cc,
          cognitive: metrics.cognitive(node),
          maxNesting: metrics.maxNesting(node),
          params: (node as any).getParameters?.().length ?? 0,
          halsteadVocabulary: h.vocabulary,
          halsteadLength: h.length,
          halsteadVolume: round(h.volume),
          halsteadDifficulty: round(h.difficulty),
          halsteadEffort: round(h.effort),
          halsteadBugs: round(h.bugs, 3),
          mi: round(metrics.maintainabilityIndex(h.volume, cc, loc)),
          ...metrics.typingEscapes(node),
          ...metrics.errorHandling(node),
          maxLogicalOps: metrics.maxLogicalOps(node),
          foreignAccesses: 0,
          localAccesses: 0,
          dbCalls: 0,
          dbCallsInLoop: 0,
          duplicatedLines: countDuplicatedLines(duplication.get(file), startLine, endLine),
        },
      });
      nodeToId.set(node, id);
      idToNode.set(id, node);
    }
  }

  return { units, nodeToId, idToNode };
}

export function unitOf(n: Node, idx: UnitIndex): string | undefined {
  if (Node.isVariableDeclaration(n) || Node.isPropertyDeclaration(n) || Node.isPropertyAssignment(n)) {
    const initializer = n.getInitializer();
    if (initializer && idx.nodeToId.has(initializer)) return idx.nodeToId.get(initializer);
  }
  for (let current: Node | undefined = n; current; current = current.getParent()) {
    const id = idx.nodeToId.get(current);
    if (id) return id;
  }
  return undefined;
}
