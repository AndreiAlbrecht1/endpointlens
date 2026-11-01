import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { SourceFile, ts } from 'ts-morph';
import { FileInfo, GitFileStats, ModuleInfo } from '../types';
import { Context } from './context';
import { getOrCreate } from './util';

const DAY_MS = 864e5;

interface Token {
  hash: number;
  line: number;
}

function stringHash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h;
}

function power(base: number, exponent: number): number {
  let p = 1;
  for (let i = 0; i < exponent; i++) p = Math.imul(p, base);
  return p;
}

function tokensOf(sf: SourceFile): Token[] {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, sf.getFullText());
  const lineStarts = sf.compilerNode.getLineStarts();
  const lineOf = (pos: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  const tokens: Token[] = [];
  let inImport = false;
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.ImportKeyword) inImport = true;
    if (inImport) {
      if (kind === ts.SyntaxKind.SemicolonToken) inImport = false;
      continue;
    }
    tokens.push({ hash: stringHash(scanner.getTokenText()), line: lineOf(scanner.getTokenStart()) });
  }
  return tokens;
}

export function findDuplication(ctx: Context, windowTokens: number): Map<string, Set<number>> {
  const B1 = 31;
  const B2 = 131;
  const P1 = power(B1, windowTokens - 1);
  const P2 = power(B2, windowTokens - 1);
  const firstSeen = new Map<string, { file: string; tokenIndex: number; startLine: number; endLine: number }>();
  const duplicated = new Map<string, Set<number>>();

  const mark = (file: string, from: number, to: number) => {
    const lines = getOrCreate(duplicated, file, () => new Set<number>());
    for (let line = from; line <= to; line++) lines.add(line);
  };

  for (const sf of ctx.files) {
    const file = ctx.rel(sf);
    const tokens = tokensOf(sf);
    if (tokens.length < windowTokens) continue;

    let h1 = 0;
    let h2 = 0;
    for (let i = 0; i < tokens.length; i++) {
      if (i >= windowTokens) {
        h1 = (h1 - Math.imul(tokens[i - windowTokens].hash, P1)) | 0;
        h2 = (h2 - Math.imul(tokens[i - windowTokens].hash, P2)) | 0;
      }
      h1 = (Math.imul(h1, B1) + tokens[i].hash) | 0;
      h2 = (Math.imul(h2, B2) + tokens[i].hash) | 0;
      if (i < windowTokens - 1) continue;

      const start = i - windowTokens + 1;
      const key = `${h1}:${h2}`;
      const here = { file, tokenIndex: start, startLine: tokens[start].line, endLine: tokens[i].line };
      const previous = firstSeen.get(key);
      if (!previous) {
        firstSeen.set(key, here);
        continue;
      }
      const overlapsItself = previous.file === file && Math.abs(previous.tokenIndex - start) < windowTokens;
      if (overlapsItself) continue;
      mark(previous.file, previous.startLine, previous.endLine);
      mark(file, here.startLine, here.endLine);
    }
  }
  return duplicated;
}

export function fileInfos(ctx: Context, duplicated: Map<string, Set<number>>): FileInfo[] {
  return ctx.files.map((sf) => {
    const file = ctx.rel(sf);
    const lines = sf.getFullText().split(/\r?\n/);
    const commentLines = lines.filter((l) => /^\s*(\/\/|\/\*|\*)/.test(l)).length;
    let lloc = 0;
    sf.forEachDescendant((n) => {
      if (ts.isStatement(n.compilerNode) && !ts.isBlock(n.compilerNode)) lloc++;
    });
    return { file, loc: lines.length, lloc, commentLines, duplicatedLines: duplicated.get(file)?.size ?? 0 };
  });
}

export function stronglyConnected(graph: Map<string, Set<string>>): string[][] {
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];

  const visit = (v: string) => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);

    for (const w of graph.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }

    if (low.get(v) !== index.get(v)) return;
    const component: string[] = [];
    let w: string;
    do {
      w = stack.pop()!;
      onStack.delete(w);
      component.push(w);
    } while (w !== v);
    if (component.length > 1) components.push(component.sort());
  };

  for (const v of graph.keys()) if (!index.has(v)) visit(v);
  return components;
}

export function fileCycles(ctx: Context): string[][] {
  const graph = new Map<string, Set<string>>();
  for (const sf of ctx.files) {
    const targets = new Set<string>();
    for (const imp of sf.getImportDeclarations()) {
      if (imp.isTypeOnly()) continue;
      const target = imp.getModuleSpecifierSourceFile();
      if (target && ctx.inProject(target)) targets.add(ctx.rel(target));
    }
    graph.set(ctx.rel(sf), targets);
  }
  return stronglyConnected(graph);
}

export function moduleCycles(modules: ModuleInfo[]): string[][] {
  return stronglyConnected(new Map(modules.map((m) => [m.name, new Set(m.imports)])));
}

interface FileHistory {
  churn90: number;
  churn180: number;
  commits180: number;
  authors: Set<string>;
  first: number;
  last: number;
}

export function gitStats(ctx: Context): Map<string, GitFileStats> | undefined {
  let top: string;
  let log: string;
  try {
    top = execFileSync('git', ['-C', ctx.root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    log = execFileSync('git', ['-c', 'core.longpaths=true', '-C', ctx.root, 'log', '--no-merges', '--numstat', '--format=@@%aI|%ae', '--', '.'],
      { encoding: 'utf8', maxBuffer: 1 << 30 });
  } catch {
    return undefined;
  }

  const history = new Map<string, FileHistory>();
  let date = 0;
  let author = '';
  let newest = 0;

  for (const line of log.split('\n')) {
    if (line.startsWith('@@')) {
      const [isoDate, email] = line.slice(2).split('|');
      date = Date.parse(isoDate);
      author = email;
      newest = Math.max(newest, date);
      continue;
    }
    const numstat = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (!numstat) continue;

    const file = ctx.rel(path.join(top, numstat[3].replace(/\{.* => (.*)\}/, '$1')));
    if (file.startsWith('..')) continue;

    const h = getOrCreate(history, file, () => ({ churn90: 0, churn180: 0, commits180: 0, authors: new Set<string>(), first: date, last: date }));
    const churn = (numstat[1] === '-' ? 0 : +numstat[1]) + (numstat[2] === '-' ? 0 : +numstat[2]);
    const age = (newest || Date.now()) - date;
    if (age <= 90 * DAY_MS) h.churn90 += churn;
    if (age <= 180 * DAY_MS) {
      h.churn180 += churn;
      h.commits180++;
    }
    h.authors.add(author);
    h.first = Math.min(h.first, date);
    h.last = Math.max(h.last, date);
  }

  const reference = newest || Date.now();
  const stats = new Map<string, GitFileStats>();
  for (const [file, h] of history) {
    stats.set(file, {
      churn90: h.churn90,
      churn180: h.churn180,
      commits180: h.commits180,
      authors: h.authors.size,
      ageDays: Math.round((reference - h.first) / DAY_MS),
      daysSinceChange: Math.round((reference - h.last) / DAY_MS),
    });
  }
  return stats;
}
