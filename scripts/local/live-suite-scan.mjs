// The per-module scan behind live-suite admission (./live-suite-admission.mjs).
//
// A module is parsed with the TypeScript compiler, so names, string literals and
// template text are read after their JavaScript escapes are decoded (an HTML
// character reference in JSX is not decoded), and import and re-export
// declarations, import() and import-equals are read from the parse tree, not the
// text. The checks cover the spellings they name; docs/runbooks/local-stack.md
// ("Scope of admission") says what is not covered. The rules are allowlists
// where they can be:
//   - a package import must be on PACKAGES (node:child_process only for the
//     fixture's psql transport), and only the listed names come from vitest;
//   - a name that no declaration in the module binds (a global) must be on
//     GLOBALS; `globalThis` and its aliases only as `<global>.<listed name>`;
//     `process` only as `process.env.<NAME>` or `process.env["NAME"]`;
//   - `import.meta` only as `import.meta.url`; an import() only of a plain string;
//   - no identifier or property name from FORBIDDEN_NAMES, and none as a plain
//     string literal directly inside member-access brackets (x["constructor"]);
//   - none of the six network words (NETWORK_WORDS) as a whole word in a string
//     literal, a template text part, a quoted JSX attribute or the module
//     specifier of an import that is not type-only, so a literal key written in those forms is refused too;
//   - no Supabase client package or service-role name in a name or in those
//     string forms.
// A module that does not parse cleanly is refused.

import ts from "typescript";

/** The packages a scanned module may import. */
export const PACKAGES = Object.freeze([
  "vitest", "zod", "node:assert", "node:assert/strict", "node:crypto", "node:fs", "node:os", "node:path", "node:url", "node:util",
]);

/** The scanned modules that may start a process: the fixture's psql transport, bound to the verified cluster. */
export const SPAWN_MODULES = Object.freeze(["src/test/fixtures/pilot-fresh-sql.ts"]);

/** What a scanned module may import from vitest. */
export const VITEST_NAMES = Object.freeze([
  "afterAll", "afterEach", "beforeAll", "beforeEach", "describe", "expect", "it", "onTestFailed", "onTestFinished", "test",
]);

/** The globals a scanned module may use. */
export const GLOBALS = Object.freeze([
  "Array", "ArrayBuffer", "BigInt", "Boolean", "Buffer", "Date", "Error", "Infinity", "JSON", "Map", "Math", "NaN", "Number",
  "Object", "Promise", "RangeError", "RegExp", "Request", "Response", "Set", "String", "Symbol", "TextDecoder", "TextEncoder",
  "TypeError", "URL", "URLSearchParams", "Uint8Array", "WeakMap", "WeakSet", "clearTimeout", "console", "crypto",
  "decodeURIComponent", "encodeURIComponent", "isFinite", "isNaN", "localStorage", "parseFloat", "parseInt", "setTimeout",
  "structuredClone", "undefined",
]);

const GLOBAL_OBJECTS = new Set(["globalThis", "global", "window", "self"]);

/** Names refused as an identifier, a property name or a plain literal inside member-access brackets, escapes decoded. */
export const FORBIDDEN_NAMES = Object.freeze([
  "fetch", "undici", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon", "eval", "Function", "constructor",
  "__proto__", "getBuiltinModule", "binding", "_linkedBinding", "dlopen", "mainModule", "require", "createRequire",
  "importActual", "importMock", "requireActual", "requireMock",
]);

/** Refused in a name or a parsed string form (string literal, template text, JSX attribute, module specifier). */
const FORBIDDEN_TEXT = [["a Supabase client package", /supabase-js|@supabase\//i], ["the service-role key", /service_?role/i]];
const NETWORK_WORDS = /\b(fetch|undici|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b/;

const KINDS = { ".ts": ts.ScriptKind.TS, ".mts": ts.ScriptKind.TS, ".cts": ts.ScriptKind.TS, ".tsx": ts.ScriptKind.TSX,
  ".js": ts.ScriptKind.JS, ".mjs": ts.ScriptKind.JS, ".cjs": ts.ScriptKind.JS, ".jsx": ts.ScriptKind.JSX };
export const SCANNED_EXTENSIONS = Object.freeze(Object.keys(KINDS));

const OPTIONS = { noLib: true, noResolve: true, allowJs: true, types: [], noEmit: true, target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.Preserve };

/** One module's program: binding only (no lib, no resolution), to tell locals from globals. */
function programFor(path, source) {
  const ext = /\.[^./]+$/.exec(path)?.[0] ?? "";
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ESNext, true, KINDS[ext] ?? ts.ScriptKind.TS);
  const host = ts.createCompilerHost(OPTIONS);
  host.getSourceFile = (name) => (name === path ? file : undefined);
  host.fileExists = (name) => name === path;
  host.readFile = (name) => (name === path ? source : undefined);
  host.writeFile = () => {};
  const program = ts.createProgram({ rootNames: [path], options: OPTIONS, host });
  return { file, program, checker: program.getTypeChecker() };
}

const isString = (node) => node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));

/** A name in a slot that names a property, a label or an export, not a variable. */
function isNameSlot(node) {
  const parent = node.parent;
  if ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) ||
    ts.isPropertyDeclaration(parent) || ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent) ||
    ts.isEnumMember(parent) || ts.isPropertySignature(parent) || ts.isMethodSignature(parent)) && parent.name === node) return true;
  if ((ts.isImportSpecifier(parent) || ts.isBindingElement(parent)) && parent.propertyName === node) return true;
  return ts.isExportSpecifier(parent) || ts.isQualifiedName(parent) || ts.isLabeledStatement(parent) ||
    ts.isBreakOrContinueStatement(parent) || ts.isMetaProperty(parent);
}

/** A type, except a class's `extends` expression, which is a runtime value. */
const isTypePosition = (node) => (ts.isTypeNode(node) && !(ts.isExpressionWithTypeArguments(node) &&
  node.parent.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(node.parent.parent))) ||
  ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);

/** `process.env.NAME` or `process.env["NAME"]`, with `process` being the node given. */
function isStaticEnvRead(node) {
  const env = node.parent;
  if (!ts.isPropertyAccessExpression(env) || env.expression !== node || ts.idText(env.name) !== "env") return false;
  const read = env.parent;
  return (ts.isPropertyAccessExpression(read) && read.expression === env) ||
    (ts.isElementAccessExpression(read) && read.expression === env && isString(read.argumentExpression));
}

/** `<global object>.<listed global>`. */
function isListedGlobalMember(node) {
  const access = node.parent;
  return ts.isPropertyAccessExpression(access) && access.expression === node && GLOBALS.includes(ts.idText(access.name));
}

function checkText(text, what, reasons) {
  for (const [name, pattern] of FORBIDDEN_TEXT) if (pattern.test(text)) reasons.add(`has ${what} that names ${name}`);
}

/** The module specifiers a scanned module imports, with the reasons it is refused. */
export function scanModule(path, source) {
  const reasons = new Set();
  const specifiers = [];
  const { file, program, checker } = programFor(path, source);
  for (const diagnostic of program.getSyntacticDiagnostics(file)) {
    reasons.add(`does not parse cleanly (${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")})`);
  }
  const addSpecifier = (node, names) => {
    if (!isString(node)) {
      reasons.add("has an import() or require() of a computed specifier");
      return;
    }
    const specifier = node.text;
    checkText(specifier, `the import ${JSON.stringify(specifier)}`, reasons);
    if (specifier.startsWith(".") || specifier.startsWith("@/")) {
      specifiers.push(specifier);
      return;
    }
    const allowed = PACKAGES.includes(specifier) || (specifier === "node:child_process" && SPAWN_MODULES.includes(path));
    if (!allowed) reasons.add(`imports ${JSON.stringify(specifier)}, which is not on the live-suite package list`);
    if (specifier === "vitest") {
      if (names === null) reasons.add("imports vitest other than by name");
      for (const name of names ?? []) if (!VITEST_NAMES.includes(name)) reasons.add(`imports ${name} from vitest`);
    }
  };
  /** The runtime names an import or export declaration takes; null for a namespace, a default or `export *`. */
  const importedNames = (node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (!clause) return [];
      if (clause.name || !clause.namedBindings || ts.isNamespaceImport(clause.namedBindings)) return null;
      return clause.namedBindings.elements.filter((one) => !one.isTypeOnly).map((one) => ts.idText(one.propertyName ?? one.name));
    }
    if (!node.exportClause || ts.isNamespaceExport(node.exportClause)) return null;
    return node.exportClause.elements.filter((one) => !one.isTypeOnly).map((one) => ts.idText(one.propertyName ?? one.name));
  };
  const visit = (node, inType) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const typeOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : node.isTypeOnly;
      if (node.moduleSpecifier && !typeOnly) addSpecifier(node.moduleSpecifier, importedNames(node));
      if (typeOnly) return;
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      if (!node.isTypeOnly) addSpecifier(node.moduleReference.expression, null);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      addSpecifier(node.arguments.length === 1 ? node.arguments[0] : undefined, null);
    } else if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
      const access = node.parent;
      if (!ts.isPropertyAccessExpression(access) || ts.idText(access.name) !== "url") reasons.add("uses import.meta other than import.meta.url");
    } else if (ts.isElementAccessExpression(node) && isString(node.argumentExpression)) {
      if (FORBIDDEN_NAMES.includes(node.argumentExpression.text)) reasons.add(`uses ${node.argumentExpression.text}`);
    } else if (isString(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      checkText(node.text, "a string", reasons);
      const word = NETWORK_WORDS.exec(node.text);
      if (word) reasons.add(`uses ${word[1]}`);
    } else if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      const name = ts.idText(node);
      if (FORBIDDEN_NAMES.includes(name)) reasons.add(`uses ${name}`);
      checkText(name, `the name ${name}`, reasons);
      if (!inType && ts.isIdentifier(node) && !isNameSlot(node)) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        // Bound by a declaration in this module; an ambient (`declare`) one binds nothing at run time.
        const bound = (symbol?.declarations ?? []).some((declaration) =>
          declaration.getSourceFile() === file && (declaration.flags & ts.NodeFlags.Ambient) === 0);
        if (!bound) {
          if (GLOBAL_OBJECTS.has(name)) {
            if (!isListedGlobalMember(node)) reasons.add(`uses ${name} other than as ${name}.<a listed global>`);
          } else if (name === "process") {
            if (!isStaticEnvRead(node)) reasons.add("uses process other than to read one named environment variable");
          } else if (!GLOBALS.includes(name)) {
            reasons.add(`uses the global ${name}, which is not on the live-suite list`);
          }
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, inType || isTypePosition(child)));
  };
  visit(file, false);
  return { reasons: [...reasons], specifiers };
}
