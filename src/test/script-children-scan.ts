// A static scan of a script module's synchronous children, for
// script-children-bounded.test.ts. That test proves each bounded helper starts
// its child under the child guard; this scan proves, for the grammar below, that
// nothing else in the module starts one and that no caller in the module widens
// a helper's bound. It is default-deny: a form it does not list is reported.
//
// Names are resolved with the TypeScript checker over a program that holds the
// module and the modules it imports (scripts/db/stack.mjs, for example), never by
// their text. A local or a parameter that shadows a module constant or a helper is
// a different declaration, so it is never read as one.
//
// Accepted:
// - The child module, imported statically by name: named imports of spawnSync,
//   execFileSync or execSync (aliases included), or a namespace or default import.
//   Each such binding appears only as the callee of a direct call
//   (`spawnSync(...)` or `cp.spawnSync(...)`).
// - Each call sits in a top-level function declaration the test names (a
//   helper), declared once. Its options are the third argument (spawnSync,
//   execFileSync) or the second (execSync), and nothing follows them. They are an
//   object literal, or a `const` object literal the helper builds whose other
//   uses only read a property. They hold killSignal "SIGKILL" and one timeout, and
//   no spread or computed key after either. The one spread allowed after them is
//   a condition that picks between object literals with plain keys other than
//   these two (check-types-drift spawnGenerator).
// - The argument list (spawnSync, execFileSync) is allow-list only, because Node
//   reads an object there as the options and drops the real ones. It is exactly
//   one of: (a) an array literal, whose elements may be anything; (b) the bare
//   name of the helper's own parameter, declared once, not a rest parameter, with
//   no default or an array-literal default, and never written; (c) a call, by its
//   bare name, of a function declaration that is never written, whose arguments
//   hold a parameter of the helper only inside an array literal. Everything else is
//   refused: a property access, `arguments[n]`, a local alias, an arrow or inner
//   function's parameter, a const or let, `new`, a spread, a condition or logical
//   expression, a template, a parenthesised expression and a method call such as
//   JSON.parse. A helper that takes the whole list from a parameter (b) is
//   checked at each call like a helper whose caller sets the timeout (below).
// - The timeout is a numeric literal or an arithmetic expression of numeric
//   literals in 1..ceiling, or names a module top-level `const` with such an
//   initializer. A helper may let its caller set it: a parameter whose default is
//   such a value, or `param.timeout ?? <such a value>` where `param` has no
//   default or `{}`. Inside that helper the parameter is never written; the
//   options parameter is only read (`param.name`, not called as a method) or
//   spread into a literal.
// - A helper whose timeout is fixed inside it, and that takes no argument list from
//   a parameter, may be used as a value: every caller gets that bound. Any other
//   helper appears only as the callee of a direct call or as a parameter default
//   (`step = run`, also inside a destructured parameter), whose binding in turn
//   appears only as a callee. Where the helper forwards a list, each such call
//   omits it or passes (a), (c), or the calling helper's own list parameter that
//   the scan already tracks under (b); and it omits the timeout or passes one of the accepted values above
//   (`undefined` written out is refused). Options a caller passes are an object
//   literal without a spread, a computed key, an accessor, a `__proto__` key or a
//   shorthand timeout. A local or a parameter that only shares a helper's name
//   (verify-phase runSql's `run`) is not the helper and is not checked as one.
//
// Refused anywhere in the module: eval, Function and `constructor` (as a name or
// a string key), an import of vm, a `with` statement, an import of the module
// itself, a data: import, a relative, absolute, file: or # import the program
// cannot resolve, any `export ... from`, a child binding or a helper in an export
// list under any name, a string literal naming the child module anywhere but a
// static import, a builtin-module lookup and a module that does not parse.
//
// Blind spots, where the runtime guard (src/test/child-guard.ts) is the boundary:
// a child module or a property name built at run time (a computed require,
// createRequire or import() specifier, `globalThis[name]`), process.binding, a
// worker started from text (`new Worker(code, { eval: true })`), the result of a
// call accepted under (c) (the one blind spot in the argument list: the declared
// function could return an object), a child started by another module the script
// imports, and a caller in another module that imports an exported helper
// (verify-phase and restore-drill run() check their own timeout and argument list
// at run time for that reason).
import ts from "typescript";

import {
  FIXTURE_PATH, childModule, fold, isPropertyRead, isWritten, nodes, programFor, rawDeclaration, refusedConstructs,
  symbolAt, targetDeclaration, topLevelConstant,
} from "./script-children-program";

export const SYNC_CHILD_NAMES = ["spawnSync", "execFileSync", "execSync"] as const;
const isSyncName = (name: string) => (SYNC_CHILD_NAMES as readonly string[]).includes(name);

export type SyncCall = { name: string; line: number; helper: string | null };
export type ScanResult = { calls: SyncCall[]; problems: string[] };
/** How a helper's timeout depends on its caller: a positional argument, or that argument's `timeout`. */
type CallerBound = { param: number; property: boolean };

/** Scans a fixture's text, held in memory at FIXTURE_PATH. */
export function scanScriptChildren(text: string, helpers: readonly string[], ceiling: number): ScanResult {
  return scanModule(programFor(FIXTURE_PATH, text), helpers, ceiling);
}

/** Scans a script module on disk, with the modules it imports. */
export function scanScriptFile(path: string, helpers: readonly string[], ceiling: number): ScanResult {
  return scanModule(programFor(path), helpers, ceiling);
}

const keyName = (property: ts.ObjectLiteralElementLike): string | null =>
  property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : null;

/** A spread that cannot set a bound: object literals with plain keys other than the bounds, picked by a condition. */
function inertSpread(expression: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(expression)) return inertSpread(expression.expression);
  if (ts.isConditionalExpression(expression)) return inertSpread(expression.whenTrue) && inertSpread(expression.whenFalse);
  return ts.isObjectLiteralExpression(expression) && expression.properties.every(property =>
    (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
    && !["timeout", "killSignal", "__proto__", null].includes(keyName(property)));
}

/** The one property named `name`; a problem when it is repeated or replaceable by a later spread or computed key. */
function soleProperty(object: ts.ObjectLiteralExpression, name: string): { property?: ts.ObjectLiteralElementLike; problem?: string } {
  const props = object.properties;
  const matches = props.filter(property => keyName(property) === name);
  if (matches.length > 1) return { problem: `sets ${name} more than once` };
  const property = matches[0];
  if (!property) return {};
  const later = props.slice(props.indexOf(property) + 1).some(next => (ts.isSpreadAssignment(next) && !inertSpread(next.expression))
    || (next.name && ts.isComputedPropertyName(next.name)));
  return later ? { problem: `lets a spread or computed key after ${name} replace it` } : { property };
}

function scanModule({ program, file }: ReturnType<typeof programFor>, helpers: readonly string[], ceiling: number): ScanResult {
  const calls: SyncCall[] = [];
  const syntax = program.getSyntacticDiagnostics(file);
  if (syntax.length) {
    const message = ts.flattenDiagnosticMessageText(syntax[0].messageText, " ");
    return { calls, problems: [`the module does not parse (${message}): the scan cannot read it`] };
  }
  const checker = program.getTypeChecker();
  const all = nodes(file);
  const problems = refusedConstructs(file, all, checker);
  const lineOf = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const identifiers = all.filter(ts.isIdentifier);
  const referencesTo = (declaration: ts.Node) => identifiers.filter(id => rawDeclaration(checker, id) === declaration
    && (declaration as ts.NamedDeclaration).name !== id);
  const inRange = (value: number | null) => value !== null && Number.isInteger(value) && value > 0 && value <= ceiling;
  /** An accepted value: folded literals, or a name whose declaration is a module top-level const of them. */
  const accepted = (expression: ts.Expression): number | null => (ts.isIdentifier(expression)
    ? (expression.text === "undefined" ? null : topLevelConstant(targetDeclaration(checker, expression)))
    : fold(expression));
  const unresolved = (expression: ts.Node) => `a timeout (${expression.getText(file)}) that does not resolve to 1..${ceiling} ms`;

  // The child bindings: the declarations a static import of the child module makes.
  const childBindings = new Map<ts.Node, string | null>(); // declaration -> synchronous name (null: a namespace or default)
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (![childModule, `node:${childModule}`].includes(statement.moduleSpecifier.text)) continue;
    const clause = statement.importClause;
    if (clause?.name) childBindings.set(clause, null);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) childBindings.set(bindings, null);
    for (const element of bindings && ts.isNamedImports(bindings) ? bindings.elements : []) {
      const imported = (element.propertyName ?? element.name).text;
      if (isSyncName(imported)) childBindings.set(element, imported);
      else problems.push(`imports "${imported}": only the synchronous names are parsed`);
    }
  }

  // The helpers, as declarations.
  const helperDeclarations = new Map<ts.Node, string>();
  for (const name of helpers) {
    const declared = file.statements.filter((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name);
    const symbol = declared[0]?.name && checker.getSymbolAtLocation(declared[0].name);
    if (declared.length > 1 || (symbol?.declarations?.length ?? 0) > 1) problems.push(`${name} is declared more than once`);
    if (declared[0]) helperDeclarations.set(declared[0], name);
  }

  /** The timeout inside helper `fn`; `via` says when the caller can set it. */
  const helperBound = (expression: ts.Expression, fn: ts.FunctionDeclaration): { value: number | null; via?: CallerBound } => {
    const parameterOf = (node: ts.Expression) => {
      const declaration = ts.isIdentifier(node) ? targetDeclaration(checker, node) : undefined;
      return declaration && ts.isParameter(declaration) && declaration.parent === fn && ts.isIdentifier(declaration.name) ? declaration : undefined;
    };
    if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      && ts.isPropertyAccessExpression(expression.left) && expression.left.name.text === "timeout") {
      const param = parameterOf(expression.left.expression);
      const fallback = param?.initializer;
      if (!param || (fallback && !(ts.isObjectLiteralExpression(fallback) && fallback.properties.length === 0))) return { value: null };
      for (const use of referencesTo(param)) {
        if (!isPropertyRead(use) && !ts.isSpreadAssignment(use.parent)) {
          problems.push(`line ${lineOf(use)}: ${fn.name?.text} uses its options parameter (${use.text}) other than to read a property or spread it`);
        }
      }
      return { value: accepted(expression.right), via: { param: fn.parameters.indexOf(param), property: true } };
    }
    const param = parameterOf(expression);
    if (param) {
      for (const use of referencesTo(param)) {
        if (isWritten(use)) problems.push(`line ${lineOf(use)}: ${fn.name?.text} writes its timeout parameter (${use.text})`);
      }
      return { value: param.initializer ? accepted(param.initializer) : null, via: { param: fn.parameters.indexOf(param), property: false } };
    }
    return { value: accepted(expression) };
  };

  /** The call's options: an object literal argument, or a const object literal the helper builds and only reads. */
  const optionsObject = (call: ts.CallExpression, name: string, fn: ts.FunctionDeclaration): ts.ObjectLiteralExpression | string => {
    if (call.arguments.some(ts.isSpreadElement)) return "spreads its arguments";
    const at = name === "execSync" ? 1 : 2;
    if (call.arguments.length > at + 1) return "passes an argument after its options";
    const argument = call.arguments[at];
    if (argument && ts.isObjectLiteralExpression(argument)) return argument;
    const declaration = argument && ts.isIdentifier(argument) ? rawDeclaration(checker, argument) : undefined;
    const list = declaration?.parent;
    const constant = declaration && ts.isVariableDeclaration(declaration) && list && ts.isVariableDeclarationList(list)
      && (list.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const && nodes(fn).includes(declaration);
    if (!constant || !declaration.initializer || !ts.isObjectLiteralExpression(declaration.initializer)) {
      return "passes no options object the scan can read";
    }
    for (const use of referencesTo(declaration)) {
      if (use !== argument && !isPropertyRead(use)) {
        return `uses its options object (${use.text}) on line ${lineOf(use)} other than to read a property`;
      }
    }
    return declaration.initializer;
  };

  // The argument-list slot is allow-list only: Node reads an object there as the options and drops the real ones.
  const objectArgs = "passes an argument list the scan cannot read (only an array literal, the helper's own list parameter "
    + "or a call of a declared function): Node would read an object there as the options";
  const binds = (id: ts.Identifier) => (ts.isVariableDeclaration(id.parent) || ts.isFunctionDeclaration(id.parent) || ts.isClassDeclaration(id.parent)
    || ts.isParameter(id.parent) || ts.isBindingElement(id.parent) || ts.isFunctionExpression(id.parent) || ts.isClassExpression(id.parent)
    || ts.isImportSpecifier(id.parent) || ts.isImportClause(id.parent) || ts.isNamespaceImport(id.parent)) && id.parent.name === id;
  /** A call, by its bare name, of a function declaration that is never written and is the only binding of that name
   * in the module (a later `var` or `function` of the same name replaces it). Its result is the declared blind spot. */
  const declaredCall = (expression: ts.Expression): boolean => {
    if (!ts.isCallExpression(expression) || !ts.isIdentifier(expression.expression)) return false;
    const symbol = symbolAt(checker, expression.expression);
    const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const declaration = target?.declarations?.length === 1 ? target.declarations[0] : undefined;
    const name = expression.expression.text;
    if (identifiers.some(id => id.text === name && binds(id) && id.parent !== declaration && id.parent !== symbol?.declarations?.[0])) return false;
    return !!declaration && ts.isFunctionDeclaration(declaration)
      && !identifiers.some(id => isWritten(id) && targetDeclaration(checker, id) === declaration);
  };
  /** `fn`'s own plain parameter named by `id`: declared once, not a rest parameter, no default but an array literal. */
  const listParameter = (id: ts.Expression, fn: ts.Node | undefined): ts.ParameterDeclaration | undefined => {
    const target = ts.isIdentifier(id) ? targetDeclaration(checker, id) : undefined;
    if (!fn || !target || !ts.isParameter(target) || target.parent !== fn || !ts.isIdentifier(target.name)) return undefined;
    if (target.dotDotDotToken || (symbolAt(checker, id as ts.Identifier)?.declarations?.length ?? 0) !== 1) return undefined;
    return !target.initializer || ts.isArrayLiteralExpression(target.initializer) ? target : undefined;
  };

  const callerBounds = new Map<ts.Node, CallerBound>();
  const argsParams = new Map<ts.Node, Set<number>>(); // helper -> the parameters that feed a child's argument list
  const checkChildCall = (call: ts.CallExpression, name: string, node: ts.Node) => {
    let fn: ts.Node | undefined = node.parent;
    while (fn && !ts.isFunctionDeclaration(fn)) fn = fn.parent;
    const helper = fn && ts.isFunctionDeclaration(fn) && fn.name ? fn.name.text : null;
    calls.push({ name, line: lineOf(node), helper });
    const where = `line ${lineOf(node)}: ${name} in ${helper ?? "the top level"}`;
    if (!fn || !helperDeclarations.has(fn)) return problems.push(`${where} is outside the bounded helpers (${helpers.join(", ")})`);
    const declaration = fn as ts.FunctionDeclaration;
    const args = name === "execSync" ? undefined : call.arguments[1];
    const param = args && listParameter(args, declaration);
    if (args && !ts.isArrayLiteralExpression(args) && !param && !declaredCall(args)) problems.push(`${where} ${objectArgs}`);
    if (param) {
      for (const use of referencesTo(param)) {
        if (isWritten(use)) problems.push(`line ${lineOf(use)}: ${helper} writes its arguments parameter (${use.text})`);
      }
      argsParams.set(declaration, (argsParams.get(declaration) ?? new Set()).add(declaration.parameters.indexOf(param)));
    }
    // Inside an array literal or a call's arguments, a parameter of the helper is only an array element.
    const ownParameter = (id: ts.Identifier) => {
      const target = targetDeclaration(checker, id);
      return !!target && ts.isParameter(target) && target.parent === declaration;
    };
    const loose = args && !param ? nodes(args).filter((id): id is ts.Identifier => ts.isIdentifier(id) && ownParameter(id)
      && !ts.findAncestor(id, up => ts.isArrayLiteralExpression(up) || (up === args ? "quit" : false))) : [];
    for (const id of loose) {
      problems.push(`${where} builds its argument list from its parameter ${id.text} other than as the bare name or an array element`);
    }
    const options = optionsObject(call, name, declaration);
    if (typeof options === "string") return problems.push(`${where} ${options}`);
    const kill = soleProperty(options, "killSignal");
    const signal = kill.property && ts.isPropertyAssignment(kill.property) ? kill.property.initializer : undefined;
    if (kill.problem) problems.push(`${where} ${kill.problem}`);
    else if (!signal || !ts.isStringLiteralLike(signal) || signal.text !== "SIGKILL") problems.push(`${where} has no killSignal "SIGKILL"`);
    const time = soleProperty(options, "timeout");
    if (time.problem) return problems.push(`${where} ${time.problem}`);
    const property = time.property;
    if (!property) return problems.push(`${where} has no timeout`);
    const expression = ts.isPropertyAssignment(property) ? property.initializer
      : ts.isShorthandPropertyAssignment(property) ? property.name : undefined;
    if (!expression) return problems.push(`${where} has a timeout the scan cannot read`);
    const bound = helperBound(expression, declaration);
    if (!inRange(bound.value)) problems.push(`${where} has ${unresolved(expression)}`);
    if (bound.via) callerBounds.set(declaration, bound.via);
  };

  /** True when `id` (a name or a property name) is the callee of a direct call. */
  const calleeCall = (id: ts.Identifier): ts.CallExpression | undefined => {
    const callee = ts.isPropertyAccessExpression(id.parent) && id.parent.name === id ? id.parent : id;
    return ts.isCallExpression(callee.parent) && callee.parent.expression === callee ? callee.parent : undefined;
  };

  // Pass 1: every use of a child binding is a direct call, checked in its helper.
  for (const id of identifiers) {
    if (ts.isImportSpecifier(id.parent) || ts.isImportClause(id.parent) || ts.isNamespaceImport(id.parent)) continue;
    if (ts.isExportSpecifier(id.parent) && id.parent.propertyName && id.parent.name === id) continue; // one report per specifier
    const declaration = rawDeclaration(checker, id);
    if (!declaration || !childBindings.has(declaration)) continue;
    const imported = childBindings.get(declaration);
    const parent = id.parent;
    if (ts.isExportSpecifier(parent)) problems.push(`line ${lineOf(id)}: exports a child binding (${id.text})`);
    else if (imported) {
      if (ts.isCallExpression(parent) && parent.expression === id) checkChildCall(parent, imported, id);
      else problems.push(`line ${lineOf(id)}: ${imported} is used other than as a direct call`);
    } else {
      const member = ts.isPropertyAccessExpression(parent) && parent.expression === id && ts.isIdentifier(parent.name) ? parent : undefined;
      const call = member && calleeCall(member.name as ts.Identifier);
      if (member && call && isSyncName(member.name.text)) checkChildCall(call, member.name.text, id);
      else problems.push(`line ${lineOf(id)}: ${id.text} is used other than to call a synchronous name directly`);
    }
  }

  // Pass 2: every use of a helper is a direct call or a parameter default; a caller-set timeout is checked at each call.
  const checkArguments = (call: ts.CallExpression, callee: string, bound: CallerBound | undefined, argsAt: Set<number> | undefined) => {
    const where = `line ${lineOf(call)}: ${callee}()`;
    if (call.arguments.some(ts.isSpreadElement)) return problems.push(`${where} spreads its arguments`);
    // A forwarded list is omitted, an array literal, a declared call, or the calling helper's own tracked list parameter.
    const caller = ts.findAncestor(call.parent, ts.isFunctionLike);
    const forwarded = (list: ts.Expression) => {
      const param = listParameter(list, caller);
      return !!param && !!caller && !!argsParams.get(caller)?.has((caller as ts.FunctionDeclaration).parameters.indexOf(param));
    };
    const fits = (list: ts.Expression | undefined) => !list || ts.isArrayLiteralExpression(list) || declaredCall(list) || forwarded(list);
    if ([...argsAt ?? []].some(at => !fits(call.arguments[at]))) problems.push(`${where} ${objectArgs}`);
    if (!bound) return;
    const argument = call.arguments[bound.param];
    if (!argument) return;
    if (!bound.property) {
      if (!inRange(accepted(argument))) problems.push(`${where} passes ${unresolved(argument)}`);
      return;
    }
    if (!ts.isObjectLiteralExpression(argument)) return problems.push(`${where} passes options the scan cannot read`);
    if (argument.properties.some(p => !(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))
      || (p.name && ts.isComputedPropertyName(p.name)) || keyName(p) === "__proto__")) {
      return problems.push(`${where} passes options with a spread, a computed key, an accessor or a __proto__ key`);
    }
    const time = soleProperty(argument, "timeout");
    if (time.problem) return problems.push(`${where} ${time.problem}`);
    if (!time.property) return;
    const value = ts.isPropertyAssignment(time.property) ? time.property.initializer : undefined;
    if (!value || !inRange(accepted(value))) problems.push(`${where} passes ${value ? unresolved(value) : "a timeout the scan cannot read"}`);
  };
  for (const id of identifiers) {
    if (ts.isExportSpecifier(id.parent) && id.parent.propertyName && id.parent.name === id) continue; // one report per specifier
    const declaration = targetDeclaration(checker, id);
    const helper = declaration && helperDeclarations.get(declaration);
    if (!helper || (declaration as ts.FunctionDeclaration).name === id) continue;
    const bound = callerBounds.get(declaration);
    const argsAt = argsParams.get(declaration);
    const parent = id.parent;
    const call = calleeCall(id);
    if (ts.isExportSpecifier(parent)) problems.push(`line ${lineOf(id)}: exports the helper ${helper} under another binding`);
    else if (!bound && argsAt === undefined) continue; // its bound is fixed inside it: any caller, with any arguments, gets that bound
    else if (call) checkArguments(call, id.text, bound, argsAt);
    else if ((ts.isParameter(parent) || ts.isBindingElement(parent)) && parent.initializer === id && ts.isIdentifier(parent.name)) {
      for (const use of referencesTo(parent)) { // `step = run`: each call of the parameter is a call of the helper
        const aliasCall = calleeCall(use);
        if (aliasCall && aliasCall.expression === use) checkArguments(aliasCall, use.text, bound, argsAt);
        else problems.push(`line ${lineOf(use)}: ${use.text} (${helper}) is used other than as a direct call`);
      }
    } else {
      problems.push(`line ${lineOf(id)}: ${helper} is used other than as a call or a parameter default`);
    }
  }
  return { calls, problems };
}
