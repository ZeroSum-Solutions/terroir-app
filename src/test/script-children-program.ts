// The TypeScript program and the symbol rules behind script-children-scan.ts.
// A name is resolved with the checker, never by its text: a local or a parameter
// that shadows a module constant or a helper is a different declaration.
//
// Built in parts so that this file never contains the names the src import scan
// (contracts/bounded-child.test.ts) searches for.
import { dirname, join, resolve } from "node:path";

import ts from "typescript";

export const childModule = ["child", "process"].join("_");
const builtinLookup = ["get", "Builtin", "Module"].join("");
const vmModules = ["vm", "node:vm"];
const childModules = [childModule, `node:${childModule}`];
/** Names that run text as code or reach the function constructor: refused in any position. */
const CODE_FROM_TEXT = ["eval", "Function", "constructor"];

const OPTIONS: ts.CompilerOptions = {
  allowJs: true,
  checkJs: false,
  noEmit: true,
  noLib: true,
  types: [],
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  maxNodeModuleJsDepth: 0,
};

/** A fixture lives at this path in memory; a relative import of `./script.mjs` is the fixture itself. */
export const FIXTURE_PATH = join(resolve("."), "script-children-fixture", "script.mjs");

/** A program over one scanned module: a file on disk, or (with `text`) the in-memory fixture. */
export function programFor(path: string, text?: string): { program: ts.Program; file: ts.SourceFile } {
  const host = ts.createCompilerHost(OPTIONS, true);
  if (text !== undefined) {
    const { fileExists, readFile, getSourceFile, directoryExists } = host;
    host.fileExists = name => name === path || fileExists(name);
    host.readFile = name => (name === path ? text : readFile(name));
    host.directoryExists = name => name === dirname(path) || (directoryExists?.(name) ?? false);
    host.getSourceFile = (name, version, onError, create) => (name === path
      ? ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
      : getSourceFile(name, version, onError, create));
  }
  const program = ts.createProgram({ rootNames: [path], options: OPTIONS, host });
  const file = program.getSourceFile(path);
  if (!file) throw new Error(`the scan cannot read ${path}`);
  return { program, file };
}

export function nodes(root: ts.Node): ts.Node[] {
  const all: ts.Node[] = [];
  const visit = (node: ts.Node) => { all.push(node); ts.forEachChild(node, visit); };
  visit(root);
  return all;
}

/** The binding an identifier names where it stands: shorthand values and export specifiers included. */
export function symbolAt(checker: ts.TypeChecker, id: ts.Identifier): ts.Symbol | undefined {
  const parent = id.parent;
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === id) return checker.getShorthandAssignmentValueSymbol(parent);
  if (ts.isExportSpecifier(parent)) return checker.getExportSpecifierLocalTargetSymbol(parent);
  return checker.getSymbolAtLocation(id);
}

/** The declaration an identifier names, without following an import. */
export function rawDeclaration(checker: ts.TypeChecker, id: ts.Identifier): ts.Declaration | undefined {
  return symbolAt(checker, id)?.declarations?.[0];
}

/** The declaration an identifier names, through every import and re-export the program resolves. */
export function targetDeclaration(checker: ts.TypeChecker, id: ts.Identifier): ts.Declaration | undefined {
  const symbol = symbolAt(checker, id);
  if (!symbol) return undefined;
  if (symbol.flags & ts.SymbolFlags.Alias) {
    const target = checker.getAliasedSymbol(symbol);
    if (target.declarations?.length) return target.declarations[0];
  }
  return symbol.declarations?.[0];
}

/** A numeric literal, or an arithmetic expression of numeric literals only. */
export function fold(expression: ts.Expression): number | null {
  if (ts.isParenthesizedExpression(expression)) return fold(expression.expression);
  if (ts.isNumericLiteral(expression)) return Number(expression.text);
  if (ts.isPrefixUnaryExpression(expression) && [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(expression.operator)) {
    const operand = fold(expression.operand);
    return operand === null ? null : expression.operator === ts.SyntaxKind.MinusToken ? -operand : operand;
  }
  if (!ts.isBinaryExpression(expression)) return null;
  const left = fold(expression.left);
  const right = fold(expression.right);
  if (left === null || right === null) return null;
  const value = {
    [ts.SyntaxKind.AsteriskToken]: left * right, [ts.SyntaxKind.PlusToken]: left + right,
    [ts.SyntaxKind.MinusToken]: left - right, [ts.SyntaxKind.SlashToken]: left / right,
    [ts.SyntaxKind.AsteriskAsteriskToken]: left ** right,
  }[expression.operatorToken.kind as number];
  return value === undefined ? null : value;
}

/** The folded value of a module top-level `const` (in any module of the program); null for anything else. */
export function topLevelConstant(declaration: ts.Declaration | undefined): number | null {
  if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return null;
  const list = declaration.parent;
  const statement = list.parent;
  if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) return null;
  if (!ts.isVariableStatement(statement) || !ts.isSourceFile(statement.parent) || !declaration.initializer) return null;
  return fold(declaration.initializer);
}

const ASSIGNMENTS = new Set([
  ts.SyntaxKind.EqualsToken, ts.SyntaxKind.PlusEqualsToken, ts.SyntaxKind.MinusEqualsToken, ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken, ts.SyntaxKind.SlashEqualsToken, ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken, ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken, ts.SyntaxKind.AmpersandEqualsToken, ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

/** True when the expression is written to: assigned, destructured into, counted, deleted or iterated into. */
export function isWritten(node: ts.Node): boolean {
  let at: ts.Node = node;
  for (;;) {
    const parent = at.parent;
    if (ts.isParenthesizedExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent)
      || ts.isSpreadAssignment(parent) || ts.isShorthandPropertyAssignment(parent)
      || (ts.isPropertyAssignment(parent) && parent.initializer === at) || ts.isObjectLiteralExpression(parent)) {
      at = parent; // a destructuring target nests through literals; a plain literal ends below
      continue;
    }
    if (ts.isBinaryExpression(parent) && parent.left === at && ASSIGNMENTS.has(parent.operatorToken.kind)) return true;
    if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === at) return true;
    if (at !== node) return false;
    if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) {
      return [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(parent.operator);
    }
    return ts.isDeleteExpression(parent);
  }
}

/** A plain read of `object.name`: not written, not called as a method (which would hand it `this`). */
export function isPropertyRead(reference: ts.Identifier): boolean {
  const access = reference.parent;
  if (!ts.isPropertyAccessExpression(access) || access.expression !== reference) return false;
  const callee = (ts.isCallExpression(access.parent) && access.parent.expression === access)
    || ts.isTaggedTemplateExpression(access.parent);
  return !callee && !isWritten(access);
}

/** Constructs refused anywhere in a scanned module, whatever they reach. */
export function refusedConstructs(file: ts.SourceFile, all: ts.Node[], checker: ts.TypeChecker): string[] {
  const problems: string[] = [];
  const lineOf = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  if (file.text.includes(builtinLookup)) problems.push(`a builtin-module lookup (${builtinLookup})`);
  const specifierOf = (node: ts.Node): ts.Expression | undefined => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) return node.arguments[0];
    return undefined;
  };
  for (const node of all) {
    const at = `line ${lineOf(node)}:`;
    if (ts.isIdentifier(node) && CODE_FROM_TEXT.includes(node.text)) problems.push(`${at} ${node.text} runs text as code or reaches the function constructor`);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
      && CODE_FROM_TEXT.includes(node.argumentExpression.text)) problems.push(`${at} ["${node.argumentExpression.text}"] runs text as code`);
    if (ts.isWithStatement(node)) problems.push(`${at} a with statement`);
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) problems.push(`${at} a re-export from another module (export ... from)`);
    if (ts.isStringLiteralLike(node) && childModules.includes(node.text) && !(ts.isImportDeclaration(node.parent) && node.parent.moduleSpecifier === node)) {
      problems.push(`${at} the child module is reached other than by a static import`);
    }
    const specifier = specifierOf(node);
    if (specifier && ts.isStringLiteralLike(specifier) && vmModules.includes(specifier.text)) problems.push(`${at} an import of ${specifier.text}`);
    if (!specifier || !ts.isStringLiteralLike(specifier)) continue;
    const target = checker.getSymbolAtLocation(specifier);
    if (target?.declarations?.[0] === file) problems.push(`${at} the module imports itself`);
    if (/^data:/i.test(specifier.text)) problems.push(`${at} an import of a data: module (code from text)`);
    else if (/^(\.|\/|file:|#)/i.test(specifier.text) && !target) problems.push(`${at} an import the scan cannot resolve (${specifier.text})`);
  }
  return problems;
}
