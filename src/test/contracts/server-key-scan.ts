import path from "node:path";
import ts from "typescript";

/** The compiler's own print of the code without its comments, so a file may talk about the key or a function, and "image/*" hides nothing. */
export function codeOnly(name: string, text: string): string {
  return ts.createPrinter({ removeComments: true }).printFile(ts.createSourceFile(name, text, ts.ScriptTarget.Latest));
}

const isAssignment = (node: ts.Node): node is ts.BinaryExpression => ts.isBinaryExpression(node)
  && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;

/**
 * Whether a file holds a `readPublic` of its own. All a lane does with that name is to read it off the reader, as in
 * `reader.readPublic(…)`, or to look up its type. So any other place is one: a variable, function, property, method, parameter, import or taken-apart name.
 */
export function hasOwnReader(name: string, text: string): boolean {
  const own = (node: ts.Node): boolean => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === "readPublic") {
      const place = node.parent;
      if (ts.isLiteralTypeNode(place)) return false;
      return !ts.isPropertyAccessExpression(place) || place.name !== node || (isAssignment(place.parent) && place.parent.left === place);
    }
    return ts.forEachChild(node, (child) => own(child) || undefined) ?? false;
  };
  return own(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true));
}

const ROOT = process.cwd();
const { options } = ts.parseJsonConfigFileContent({ ...ts.readConfigFile(path.join(ROOT, "tsconfig.json"), ts.sys.readFile).config, files: [], include: undefined }, ts.sys, ROOT);

/**
 * The exports that let another file have the server's database client: the client, what makes it, a part of it such as one
 * bucket, or a function, object or class that gives one of these back. The compiler says what each export is, so it does
 * not matter how the file is written. `made` holds files that are not on disk. Paths are from the root.
 */
export function clientExports(onDisk: readonly string[], made: Readonly<Record<string, string>> = {}): string[] {
  const extra = new Map(Object.entries(made).map(([name, text]) => [path.join(ROOT, name), text]));
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (name) => extra.has(name) || fileExists(name);
  host.readFile = (name) => extra.get(name) ?? readFile(name);
  host.getSourceFile = (name, target, ...rest) => extra.has(name) ? ts.createSourceFile(name, extra.get(name)!, target) : getSourceFile(name, target, ...rest);
  const program = ts.createProgram([...onDisk.map((name) => path.join(ROOT, name)), ...extra.keys()], options, host);
  const checker = program.getTypeChecker();

  /** A class of the client's packages, or a method of one. Their errors are classes too, and hold no key. */
  const ofClient = (symbol: ts.Symbol | undefined) => symbol?.declarations?.some((node) => {
    const owner = ts.isClassDeclaration(node) ? node : node.parent;
    return owner !== undefined && ts.isClassDeclaration(owner) && !owner.name?.text.endsWith("Error") && owner.getSourceFile().fileName.includes("/@supabase/");
  }) ?? false;
  const inPackage = (symbol: ts.Symbol | undefined) => symbol?.declarations?.every((node) => node.getSourceFile().fileName.includes("/node_modules/")) ?? false;
  const hidden = (symbol: ts.Symbol) => symbol.valueDeclaration !== undefined && ((ts.getCombinedModifierFlags(symbol.valueDeclaration) & ts.ModifierFlags.Private) !== 0
    || (ts.isClassElement(symbol.valueDeclaration) && symbol.valueDeclaration.name !== undefined && ts.isPrivateIdentifier(symbol.valueDeclaration.name)));

  const gives = (type: ts.Type, at: ts.Node, seen: Set<ts.Type>): boolean => {
    if (seen.has(type)) return false;
    seen.add(type);
    const typeOf = (symbol: ts.Symbol) => checker.getTypeOfSymbolAtLocation(symbol, at);
    const passes = (part: ts.Type) => gives(part, at, seen);
    if (type.isUnionOrIntersection()) return type.types.some(passes);
    const awaited = checker.getAwaitedType(type);
    // A call that is on its way, such as `client.rpc(…)`, is a class of theirs too. What it brings is data.
    if (awaited && awaited !== type) return passes(awaited);
    if (ofClient(type.symbol)) return true;
    // A function gives what it returns, and what it hands to a function that its caller passes in.
    const calls = [...type.getCallSignatures(), ...type.getConstructSignatures()];
    const handed = calls.flatMap((call) => call.getParameters()).flatMap((item) => checker.getNonNullableType(typeOf(item)).getCallSignatures()).flatMap((call) => call.getParameters());
    if (calls.some((call) => passes(call.getReturnType())) || handed.some((item) => passes(typeOf(item)))) return true;
    // A list, a map or a generator of them.
    if (((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0 && checker.getTypeArguments(type as ts.TypeReference).some(passes)) return true;
    const properties = type.getProperties().filter((property) => !hidden(property));
    // Asked of each property: `Readonly<{ db }>` is itself a type of the compiler's.
    return properties.some((property) => ofClient(property) || (!inPackage(property) && passes(typeOf(property))));
  };
  return program.getRootFileNames().flatMap((name) => {
    const source = program.getSourceFile(name)!;
    const file = checker.getSymbolAtLocation(source);
    // `module.exports = …` and `export = …` are one export, for the whole file.
    const whole = file?.exports?.get(ts.InternalSymbolName.ExportEquals);
    return (whole ? [whole] : file ? checker.getExportsOfModule(file) : []).filter((item) => gives(checker.getTypeOfSymbolAtLocation(item, source), source, new Set()))
      .map((item) => `${path.relative(ROOT, name)}: ${item.name}`);
  });
}
