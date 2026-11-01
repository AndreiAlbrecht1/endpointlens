import { Node, SyntaxKind, ts } from 'ts-morph';

const LOOPS = new Set([
  SyntaxKind.ForStatement, SyntaxKind.ForInStatement, SyntaxKind.ForOfStatement,
  SyntaxKind.WhileStatement, SyntaxKind.DoStatement,
]);

const LOGICAL_OPERATORS = new Set([
  SyntaxKind.AmpersandAmpersandToken, SyntaxKind.BarBarToken, SyntaxKind.QuestionQuestionToken,
]);

const DECISION_POINTS = new Set([
  SyntaxKind.IfStatement, SyntaxKind.ConditionalExpression, SyntaxKind.ForStatement,
  SyntaxKind.ForInStatement, SyntaxKind.ForOfStatement, SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement, SyntaxKind.CatchClause, SyntaxKind.CaseClause,
]);

const STATEMENTS = new Set([
  SyntaxKind.VariableStatement, SyntaxKind.ExpressionStatement, SyntaxKind.ReturnStatement, SyntaxKind.IfStatement,
  SyntaxKind.ForStatement, SyntaxKind.ForInStatement, SyntaxKind.ForOfStatement, SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement, SyntaxKind.SwitchStatement, SyntaxKind.ThrowStatement, SyntaxKind.TryStatement,
  SyntaxKind.BreakStatement, SyntaxKind.ContinueStatement,
]);

const OPERAND_KINDS = new Set([
  ts.SyntaxKind.Identifier, ts.SyntaxKind.PrivateIdentifier, ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.BigIntLiteral, ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail, ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword, ts.SyntaxKind.ThisKeyword,
  ts.SyntaxKind.UndefinedKeyword,
]);

const LOG_CALL = /^(console\.\w+|this\.logger\.\w+|logger\.\w+|this\.log\w*|Logger\.\w+)\s*\(/;

export const isLoop = (n: Node) => LOOPS.has(n.getKind());

function logicalOperator(n: Node): SyntaxKind | undefined {
  if (!Node.isBinaryExpression(n)) return undefined;
  const kind = n.getOperatorToken().getKind();
  return LOGICAL_OPERATORS.has(kind) ? kind : undefined;
}

function isElseIf(n: Node): boolean {
  const parent = n.getParent();
  return Node.isIfStatement(n) && Node.isIfStatement(parent) && parent.getElseStatement() === n;
}

export function cyclomatic(fn: Node): number {
  let cc = 1;
  fn.forEachDescendant((n) => {
    if (DECISION_POINTS.has(n.getKind()) || logicalOperator(n)) cc++;
  });
  return cc;
}

export function cognitive(fn: Node): number {
  let total = 0;

  const visit = (n: Node, nesting: number): void => {
    const kind = n.getKind();

    if (Node.isIfStatement(n)) {
      total += isElseIf(n) ? 1 : 1 + nesting;
      visit(n.getExpression(), nesting);
      visit(n.getThenStatement(), nesting + 1);
      const elseBranch = n.getElseStatement();
      if (elseBranch && Node.isIfStatement(elseBranch)) {
        visit(elseBranch, nesting);
      } else if (elseBranch) {
        total += 1;
        visit(elseBranch, nesting + 1);
      }
      return;
    }

    if (kind === SyntaxKind.ConditionalExpression || kind === SyntaxKind.SwitchStatement || LOOPS.has(kind) || kind === SyntaxKind.CatchClause) {
      total += 1 + nesting;
      n.forEachChild((child) => visit(child, nesting + 1));
      return;
    }

    if (Node.isArrowFunction(n) || Node.isFunctionExpression(n) || Node.isFunctionDeclaration(n)) {
      n.forEachChild((child) => visit(child, nesting + 1));
      return;
    }

    const operator = logicalOperator(n);
    if (operator) {
      const parent = n.getParent();
      const continuesSequence = !!parent && logicalOperator(parent) === operator;
      if (!continuesSequence) total += 1;
    }
    if ((Node.isBreakStatement(n) || Node.isContinueStatement(n)) && n.getLabel()) total += 1;
    n.forEachChild((child) => visit(child, nesting));
  };

  fn.forEachChild((child) => visit(child, 0));
  return total;
}

export function maxNesting(fn: Node): number {
  let deepest = 0;

  const visit = (n: Node, depth: number) => {
    const kind = n.getKind();
    const nests = Node.isIfStatement(n) || LOOPS.has(kind) || kind === SyntaxKind.SwitchStatement
      || kind === SyntaxKind.TryStatement || kind === SyntaxKind.CatchClause;
    const current = nests && !isElseIf(n) ? depth + 1 : depth;
    if (current > deepest) deepest = current;
    n.forEachChild((child) => visit(child, current));
  };

  fn.forEachChild((child) => visit(child, 0));
  return deepest;
}

export function logicalLines(fn: Node): number {
  let count = 0;
  fn.forEachDescendant((n) => {
    if (STATEMENTS.has(n.getKind())) count++;
  });
  return Math.max(count, 1);
}

export function maxLogicalOps(fn: Node): number {
  let most = 0;
  fn.forEachDescendant((n) => {
    const parent = n.getParent();
    const isTopOfCondition = logicalOperator(n) && !(parent && logicalOperator(parent));
    if (!isTopOfCondition) return;
    let count = 1;
    n.forEachDescendant((d) => {
      if (logicalOperator(d)) count++;
    });
    if (count > most) most = count;
  });
  return most;
}

export function halstead(fn: Node) {
  const sourceFile = fn.getSourceFile().compilerNode;
  const operators = new Map<string, number>();
  const operands = new Map<string, number>();

  const walk = (n: ts.Node) => {
    const children = n.getChildren(sourceFile);
    if (children.length > 0) {
      for (const child of children) walk(child);
      return;
    }
    if (n.kind === ts.SyntaxKind.EndOfFileToken) return;
    const text = n.getText(sourceFile);
    const bucket = OPERAND_KINDS.has(n.kind) ? operands : operators;
    bucket.set(text, (bucket.get(text) ?? 0) + 1);
  };
  walk(fn.compilerNode);

  const distinctOperators = operators.size;
  const distinctOperands = operands.size;
  const totalOperators = [...operators.values()].reduce((a, b) => a + b, 0);
  const totalOperands = [...operands.values()].reduce((a, b) => a + b, 0);

  const vocabulary = distinctOperators + distinctOperands;
  const length = totalOperators + totalOperands;
  const volume = vocabulary > 0 ? length * Math.log2(vocabulary) : 0;
  const difficulty = distinctOperands > 0 ? (distinctOperators / 2) * (totalOperands / distinctOperands) : 0;
  const effort = difficulty * volume;
  return { vocabulary, length, volume, difficulty, effort, bugs: volume / 3000 };
}

export function maintainabilityIndex(volume: number, cc: number, loc: number): number {
  const v = Math.max(volume, 1);
  const l = Math.max(loc, 1);
  return Math.max(0, ((171 - 5.2 * Math.log(v) - 0.23 * cc - 16.2 * Math.log(l)) * 100) / 171);
}

export function typingEscapes(fn: Node) {
  let anyCount = 0;
  let castCount = 0;
  let doubleCast = 0;
  let nonNull = 0;

  fn.forEachDescendant((n) => {
    const kind = n.getKind();
    if (kind === SyntaxKind.AnyKeyword) {
      anyCount++;
    } else if (kind === SyntaxKind.AsExpression || kind === SyntaxKind.TypeAssertionExpression) {
      const typeText = (n as any).getTypeNode?.()?.getText?.();
      if (typeText === 'const') return;
      castCount++;
      const inner = (n as any).getExpression?.();
      if (inner && inner.getKind() === SyntaxKind.AsExpression && /\bas\s+unknown\b/.test(inner.getText())) doubleCast++;
    } else if (kind === SyntaxKind.NonNullExpression) {
      nonNull++;
    }
  });

  const tsIgnore = (fn.getFullText().match(/@ts-(ignore|expect-error|nocheck)/g) ?? []).length;
  return { anyCount, castCount, doubleCast, nonNull, tsIgnore };
}

export function errorHandling(fn: Node) {
  let emptyCatch = 0;
  let logOnlyCatch = 0;
  let genericThrow = 0;

  fn.forEachDescendant((n) => {
    if (Node.isCatchClause(n)) {
      const statements = n.getBlock().getStatements();
      const onlyLogs = statements.every((s) => Node.isExpressionStatement(s) && LOG_CALL.test(s.getExpression().getText()));
      if (statements.length === 0) emptyCatch++;
      else if (onlyLogs) logOnlyCatch++;
    } else if (Node.isThrowStatement(n)) {
      const thrown = n.getExpression();
      if (thrown && /^new\s+Error\s*\(/.test(thrown.getText())) genericThrow++;
    }
  });

  return { emptyCatch, logOnlyCatch, genericThrow };
}
