// A static scan of a script module's synchronous children, for
// script-children-bounded.test.ts. That test proves each bounded helper starts
// its child under the child guard; this scan proves nothing else in the module
// starts one: every call site sits inside a top-level helper the test names, and
// its options carry killSignal "SIGKILL" and a timeout that resolves to a positive
// whole number at or below the guard's ceiling. A raw call added to main() (or at
// the top level) is reported, so a later edit cannot bypass the helpers while
// every runtime test stays green.
//
// It parses the module with the TypeScript parser, so comments, strings, templates
// and regular expressions are never read as code. A synchronous name is found
// through the module's static imports: a named import (aliases included), or a
// property of a namespace or default import. Any other use of those bindings, a
// literal require or import() of the child module, and a builtin-module lookup by
// name are reported. When a helper takes its timeout from its caller (a parameter,
// or `options.timeout ?? BOUND`), every call of that helper in the module must
// omit it or pass a value that resolves to the same range, and nothing after the
// bounds in the options object (a spread, a computed key, a second key) may
// replace them.
//
// It does not see a child module whose name is built at run time (a computed
// require, createRequire or import() specifier) or a call through
// process.binding. The runtime guard is the boundary for those.
//
// Built in parts so that this file never contains the names the src import scan
// (contracts/bounded-child.test.ts) searches for.
import ts from "typescript";

const childModule = ["child", "process"].join("_");
const builtinLookup = ["get", "Builtin", "Module"].join("");
export const SYNC_CHILD_NAMES = ["spawnSync", "execFileSync", "execSync"] as const;
const isSyncName = (name: string) => (SYNC_CHILD_NAMES as readonly string[]).includes(name);

export type SyncCall = { name: string; line: number; helper: string | null };
export type ScanResult = { calls: SyncCall[]; problems: string[] };
/** How a helper's timeout depends on its caller: a positional argument, or that argument's `timeout`. */
type CallerBound = { param: number; property: boolean };
type Resolved = { value: number | null; via?: CallerBound };

/** True when the identifier names a binding in use, not a declaration or a property key. */
function isReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isGetAccessor(parent)
    || ts.isSetAccessor(parent)) && parent.name === node) return false;
  if ((ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isParameter(parent)
    || ts.isVariableDeclaration(parent) || ts.isBindingElement(parent)) && parent.name === node) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
  return !(ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)
    || ts.isExportSpecifier(parent));
}

function nodes(root: ts.Node): ts.Node[] {
  const all: ts.Node[] = [];
  const visit = (node: ts.Node) => { all.push(node); ts.forEachChild(node, visit); };
  visit(root);
  return all;
}

const keyName = (property: ts.ObjectLiteralElementLike): string | null =>
  property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : null;

/** A spread that cannot set a bound: object literals with plain keys other than the bounds, picked by a condition. */
function inertSpread(expression: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(expression)) return inertSpread(expression.expression);
  if (ts.isConditionalExpression(expression)) return inertSpread(expression.whenTrue) && inertSpread(expression.whenFalse);
  return ts.isObjectLiteralExpression(expression) && expression.properties.every(property =>
    (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
    && !["timeout", "killSignal", null].includes(keyName(property)));
}

/** The one property named `name`; problems when it is missing, repeated or replaceable by a later spread or computed key. */
function soleProperty(object: ts.ObjectLiteralExpression, name: string): { property?: ts.ObjectLiteralElementLike; problem?: string } {
  const props = object.properties;
  const matches = props.filter(property => keyName(property) === name);
  if (matches.length > 1) return { problem: `sets ${name} more than once` };
  const property = matches[0];
  if (!property) return {};
  const at = props.indexOf(property);
  const later = props.slice(at + 1).some(next => (ts.isSpreadAssignment(next) && !inertSpread(next.expression))
    || (next.name && ts.isComputedPropertyName(next.name)));
  return later ? { problem: `lets a spread or computed key after ${name} replace it` } : { property };
}

/**
 * Scans one script module. `helpers` names the functions allowed to start a
 * synchronous child; `known` resolves bounds the module imports from another.
 */
export function scanScriptChildren(
  text: string,
  helpers: readonly string[],
  ceiling: number,
  known: Record<string, number> = {},
): ScanResult {
  const sf = ts.createSourceFile("script.mjs", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const problems: string[] = [];
  const calls: SyncCall[] = [];
  const parsed = (sf as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  if (parsed.length) {
    const message = ts.flattenDiagnosticMessageText(parsed[0].messageText, " ");
    return { calls, problems: [`the module does not parse (${message}): the scan cannot read it`] };
  }
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const all = nodes(sf);
  if (text.includes(builtinLookup)) problems.push(`a builtin-module lookup (${builtinLookup})`);

  const syncLocal = new Map<string, string>(); // local name -> synchronous name
  const namespaces = new Set<string>();
  const isChildModule = (node: ts.Node) => ts.isStringLiteralLike(node) && [childModule, `node:${childModule}`].includes(node.text);
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !isChildModule(statement.moduleSpecifier)) continue;
    const clause = statement.importClause;
    if (clause?.name) namespaces.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (isSyncName(imported)) syncLocal.set(element.name.text, imported);
        else problems.push(`imports "${imported}": only the synchronous names are parsed`);
      }
    }
  }
  for (const node of all) {
    if (isChildModule(node) && !ts.isImportDeclaration(node.parent)) {
      problems.push(`line ${lineOf(node)}: the child module is reached other than by a static import`);
    }
  }

  const topLevel = new Map<string, ts.FunctionDeclaration[]>();
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      topLevel.set(statement.name.text, [...(topLevel.get(statement.name.text) ?? []), statement]);
    }
  }
  const constants = new Map<string, ts.Expression>();
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) constants.set(declaration.name.text, declaration.initializer);
    }
  }

  /** Resolves a bound to a number; inside `fn`, a parameter resolves to its default and says the caller can set it. */
  const resolve = (expression: ts.Expression, fn?: ts.FunctionDeclaration, depth = 0): Resolved => {
    if (depth > 8) return { value: null };
    if (ts.isParenthesizedExpression(expression)) return resolve(expression.expression, fn, depth + 1);
    if (ts.isNumericLiteral(expression)) return { value: Number(expression.text) };
    if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.AsteriskToken) {
      const left = resolve(expression.left, undefined, depth + 1).value;
      const right = resolve(expression.right, undefined, depth + 1).value;
      return { value: left === null || right === null ? null : left * right };
    }
    const param = (name: ts.Node) => fn?.parameters.findIndex(p => ts.isIdentifier(p.name) && ts.isIdentifier(name) && p.name.text === name.text) ?? -1;
    if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      && ts.isPropertyAccessExpression(expression.left) && expression.left.name.text === "timeout" && fn) {
      const index = param(expression.left.expression);
      const fallback = index < 0 ? undefined : fn.parameters[index].initializer;
      const defaultClear = !fallback || (ts.isObjectLiteralExpression(fallback) && fallback.properties.length === 0);
      if (index < 0 || !defaultClear) return { value: null };
      return { value: resolve(expression.right, undefined, depth + 1).value, via: { param: index, property: true } };
    }
    if (!ts.isIdentifier(expression)) return { value: null };
    const index = param(expression);
    if (fn && index >= 0) {
      const fallback = fn.parameters[index].initializer;
      return { value: fallback ? resolve(fallback, undefined, depth + 1).value : null, via: { param: index, property: false } };
    }
    const constant = constants.get(expression.text);
    if (constant) return resolve(constant, undefined, depth + 1);
    return { value: known[expression.text] ?? null };
  };
  const inRange = (value: number | null) => value !== null && Number.isInteger(value) && value > 0 && value <= ceiling;
  const unresolved = (expression: ts.Expression) => `a timeout (${expression.getText(sf)}) that does not resolve to 1..${ceiling} ms`;

  const callerBounds = new Map<string, CallerBound>();
  const checkCall = (call: ts.CallExpression, name: string, node: ts.Node) => {
    let fn: ts.Node | undefined = node.parent;
    while (fn && !ts.isFunctionDeclaration(fn)) fn = fn.parent;
    const helper = fn && ts.isFunctionDeclaration(fn) && fn.name ? fn.name.text : null;
    calls.push({ name, line: lineOf(node), helper });
    const where = `line ${lineOf(node)}: ${name} in ${helper ?? "the top level"}`;
    if (!helper || !helpers.includes(helper) || fn?.parent !== sf) {
      problems.push(`${where} is outside the bounded helpers (${helpers.join(", ")})`);
      return;
    }
    const declaration = fn as ts.FunctionDeclaration;
    if ((topLevel.get(helper) ?? []).length > 1) problems.push(`${where}: ${helper} is declared more than once`);
    const options = optionsObject(call, declaration, sf);
    if (typeof options === "string") {
      problems.push(`${where} ${options}`);
      return;
    }
    const kill = soleProperty(options, "killSignal");
    const signal = kill.property && ts.isPropertyAssignment(kill.property) ? kill.property.initializer : undefined;
    if (kill.problem) problems.push(`${where} ${kill.problem}`);
    else if (!signal || !ts.isStringLiteralLike(signal) || signal.text !== "SIGKILL") problems.push(`${where} has no killSignal "SIGKILL"`);
    const time = soleProperty(options, "timeout");
    if (time.problem) return problems.push(`${where} ${time.problem}`);
    const property = time.property;
    const expression = property && ts.isPropertyAssignment(property) ? property.initializer
      : property && ts.isShorthandPropertyAssignment(property) ? property.name : undefined;
    if (!property) return problems.push(`${where} has no timeout`);
    if (!expression) return problems.push(`${where} has a timeout the scan cannot read`);
    const resolved = resolve(expression, declaration);
    if (!inRange(resolved.value)) problems.push(`${where} has ${unresolved(expression)}`);
    if (resolved.via) callerBounds.set(helper, resolved.via);
  };

  for (const node of all) {
    if (!ts.isIdentifier(node) || !isReference(node)) continue;
    const parent = node.parent;
    const imported = syncLocal.get(node.text);
    if (imported) {
      if (ts.isCallExpression(parent) && parent.expression === node) checkCall(parent, imported, node);
      else problems.push(`line ${lineOf(node)}: ${imported} is used other than as a direct call`);
    } else if (namespaces.has(node.text)) {
      const member = ts.isPropertyAccessExpression(parent) && parent.expression === node ? parent : undefined;
      const call = member?.parent;
      if (member && isSyncName(member.name.text) && call && ts.isCallExpression(call) && call.expression === member) {
        checkCall(call, member.name.text, node);
      } else {
        problems.push(`line ${lineOf(node)}: ${node.text} is used other than to call a synchronous name directly`);
      }
    }
  }
  for (const [helper, bound] of callerBounds) problems.push(...callSiteProblems(all, helper, bound, sf, resolve, inRange, unresolved));
  return { calls, problems };
}

/** The call's options: an object literal argument, or a const object the helper builds and never changes. */
function optionsObject(call: ts.CallExpression, helper: ts.FunctionDeclaration, sf: ts.SourceFile): ts.ObjectLiteralExpression | string {
  if (call.arguments.some(ts.isSpreadElement)) return "spreads its arguments";
  const argument = call.arguments.length > 1 ? call.arguments[call.arguments.length - 1] : undefined;
  if (argument && ts.isObjectLiteralExpression(argument)) return argument;
  if (!argument || !ts.isIdentifier(argument)) return "passes no options object the scan can read";
  const declarations = nodes(helper).filter((node): node is ts.VariableDeclaration => ts.isVariableDeclaration(node)
    && ts.isIdentifier(node.name) && node.name.text === argument.text);
  const declaration = declarations[0];
  const constant = declaration && declarations.length === 1 && (declaration.parent.flags & ts.NodeFlags.Const);
  if (!constant || !declaration.initializer || !ts.isObjectLiteralExpression(declaration.initializer)) {
    return "passes no options object the scan can read";
  }
  for (const node of nodes(helper)) {
    if (!ts.isIdentifier(node) || node.text !== argument.text || node === argument || node === declaration.name) continue;
    const parent = node.parent;
    const read = ts.isPropertyAccessExpression(parent) && parent.expression === node
      && !(ts.isBinaryExpression(parent.parent) && parent.parent.left === parent)
      && !ts.isDeleteExpression(parent.parent) && !ts.isPrefixUnaryExpression(parent.parent) && !ts.isPostfixUnaryExpression(parent.parent);
    if (!read) return `uses its options object (${argument.text}) on line ${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} other than to read a property`;
  }
  return declaration.initializer;
}

/** Every call of a helper whose timeout its caller can set: that argument must be omitted or resolve to the range. */
function callSiteProblems(
  all: ts.Node[],
  helper: string,
  bound: CallerBound,
  sf: ts.SourceFile,
  resolve: (expression: ts.Expression) => Resolved,
  inRange: (value: number | null) => boolean,
  unresolved: (expression: ts.Expression) => string,
): string[] {
  const problems: string[] = [];
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const checkArguments = (call: ts.CallExpression, callee: string) => {
    const where = `line ${lineOf(call)}: ${callee}()`;
    if (call.arguments.some(ts.isSpreadElement)) return problems.push(`${where} spreads its arguments`);
    const argument = call.arguments[bound.param];
    if (!argument || (ts.isIdentifier(argument) && argument.text === "undefined")) return;
    if (!bound.property) {
      if (!inRange(resolve(argument).value)) problems.push(`${where} passes ${unresolved(argument)}`);
      return;
    }
    if (!ts.isObjectLiteralExpression(argument)) return problems.push(`${where} passes options the scan cannot read`);
    if (argument.properties.some(p => ts.isSpreadAssignment(p) || (p.name && ts.isComputedPropertyName(p.name)))) {
      return problems.push(`${where} passes options with a spread or computed key`);
    }
    const time = soleProperty(argument, "timeout");
    if (time.problem) return problems.push(`${where} ${time.problem}`);
    const value = time.property && ts.isPropertyAssignment(time.property) ? time.property.initializer : undefined;
    if (time.property && (!value || !inRange(resolve(value).value))) {
      problems.push(`${where} passes ${value ? unresolved(value) : "a timeout the scan cannot read"}`);
    }
  };
  for (const node of all) {
    if (!ts.isIdentifier(node) || node.text !== helper || !isReference(node)) continue;
    const parent = node.parent;
    if (ts.isCallExpression(parent) && parent.expression === node) {
      checkArguments(parent, helper);
    } else if (ts.isParameter(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) {
      const alias = parent.name.text; // `step = run`: each call of the parameter is a call of the helper
      for (const use of nodes(parent.parent)) {
        if (!ts.isIdentifier(use) || use.text !== alias || use === parent.name || !isReference(use)) continue;
        if (ts.isCallExpression(use.parent) && use.parent.expression === use) checkArguments(use.parent, alias);
        else problems.push(`line ${lineOf(use)}: ${alias} (${helper}) is used other than as a direct call`);
      }
    } else {
      problems.push(`line ${lineOf(node)}: ${helper} takes its timeout from its caller and is used other than as a call or a parameter default`);
    }
  }
  return problems;
}
