import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/**
 * What every migration of the consumer build must do, from 0198 on. These checks read SQL text. The pgTAP suite of each
 * migration proves its behaviour on a database.
 *
 * Every check reads one normalised copy, statement by statement: comments are gone, also inside bodies, what stands
 * outside quotes is in lower case, and white space is a single space or none. So a comment, an indent or an upper-case word
 * changes nothing. A check gives back the problems it found, so the bad samples at the end can call it too.
 */
const FOLDER = join(process.cwd(), "supabase/migrations");
const files = readdirSync(FOLDER).filter((file) => /^\d{4}_.+\.sql$/.test(file)).sort();
const QUOTED = /\u0000(\d+)\u0000/g;

/** `head`: no text of a body or a literal, only '' stays as it is. `text`: with its literals. `raw`: as it was written. */
type Statement = { head: string; text: string; raw: string; bodies: string[] };

function statements(sql: string): Statement[] {
  const found: Statement[] = [];
  let code = "", start = -1, quotes: { text: string; body?: string }[] = [], at = 0;
  const end = () => {
    const tidy = code.replace(/\s+/g, " ").replace(/ ?([(,.=]) ?/g, "$1").replace(/ \)/g, ")").trim();
    if (tidy) found.push({
      head: tidy.replace(QUOTED, (_, n) => (quotes[Number(n)]!.body !== undefined ? "$body$" : quotes[Number(n)]!.text === "''" ? "''" : "'…'")),
      text: tidy.replace(QUOTED, (_, n) => (quotes[Number(n)]!.body !== undefined ? "$body$" : quotes[Number(n)]!.text)),
      raw: sql.slice(start, at).trimEnd(), bodies: quotes.flatMap(({ body }) => (body === undefined ? [] : [body])),
    });
    code = ""; start = -1; quotes = [];
  };
  const quote = (length: number, body?: string) => {
    code += `\u0000${quotes.push({ text: sql.slice(at, at + length), body }) - 1}\u0000`;
    at += length;
  };
  while (at < sql.length) {
    const rest = sql.slice(at, at + 200), char = sql[at]!;
    if (rest.startsWith("--")) { const line = sql.indexOf("\n", at); at = line < 0 ? sql.length : line; continue; }
    if (rest.startsWith("/*")) {
      let depth = 1;
      for (at += 2; depth > 0 && at < sql.length;) {
        if (sql.startsWith("/*", at)) { depth += 1; at += 2; } else if (sql.startsWith("*/", at)) { depth -= 1; at += 2; } else at += 1;
      }
      code += " ";
      continue;
    }
    if (char === ";") { end(); at += 1; continue; }
    if (start < 0 && char.trim()) start = at;
    const inWord = /[\w$]$/.test(code), tag = inWord ? null : /^\$(?:[a-z_]\w*)?\$/i.exec(rest)?.[0];
    if (tag) {
      const close = sql.indexOf(tag, at + tag.length);
      if (close < 0) throw new Error(`a body is not closed: ${rest.slice(0, 60)}`);
      quote(close + tag.length - at, sql.slice(at + tag.length, close));
    } else if (char === "'") {
      const escapes = /(^|\W)e$/i.test(code);
      let close = at + 1;
      while (close < sql.length && (sql[close] !== "'" || sql[close + 1] === "'")) close += sql[close] === "'" || (escapes && sql[close] === "\\") ? 2 : 1;
      quote(close + 1 - at);
    } else if (char === '"') {
      const close = sql.indexOf('"', at + 1), name = sql.slice(at + 1, close);
      if (/^[a-z_]\w*$/.test(name) && name === name.toLowerCase()) { code += name; at = close + 1; } else quote(close + 1 - at);
    } else { code += char.toLowerCase(); at += 1; }
  }
  end();
  return found;
}

/** The parts of a list, not split inside brackets: "f(uuid,text),g(uuid)" has two. */
function parts(list: string): string[] {
  const found: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i <= list.length; i += 1) {
    if (list[i] === "(") depth += 1; else if (list[i] === ")") depth -= 1;
    if (i === list.length || (list[i] === "," && depth === 0)) { if (i > from) found.push(list.slice(from, i)); from = i + 1; }
  }
  return found;
}
const nameOf = (thing: string) => thing.split("(")[0]!;
const schemaOf = (name: string) => name.split(".")[0]!;

type Made = { kind: "table" | "function" | "view"; name: string; args: string; replaces: boolean; at: number; statement: Statement };
function madeBy(statement: Statement, at = 0): Made | undefined {
  const table = /^create table (?:if not exists )?([^\s(]+)/.exec(statement.head);
  if (table) return { kind: "table", name: table[1]!, args: "", replaces: false, at, statement };
  const view = /^create (or replace )?view ([^\s(]+)/.exec(statement.head);
  if (view) return { kind: "view", name: view[2]!, args: "", replaces: Boolean(view[1]), at, statement };
  const made = /^create (or replace )?(?:function|procedure) ([^\s(]+)(\(.*)$/.exec(statement.head);
  if (!made) return undefined;
  let depth = 0, close = 0;
  for (; close < made[3]!.length; close += 1) { if (made[3]![close] === "(") depth += 1; else if (made[3]![close] === ")" && (depth -= 1) === 0) break; }
  const args = parts(made[3]!.slice(1, close)).map((arg) => arg.replace(/( default |=).*$/, "")).filter((arg) => !arg.startsWith("out ")).join();
  return { kind: "function", name: made[2]!, args, replaces: Boolean(made[1]), at, statement };
}
const functionsIn = (list: Statement[]) => list.map(madeBy).filter((made) => made?.kind === "function") as Made[];
/** From the function's name to the end of the statement, as it was written. */
const written = ({ statement }: Made) => statement.raw.replace(/^create\s+(or\s+replace\s+)?(function|procedure)\s+/i, "");

/** Functions by name, each with its written text by arguments. A view is there too, as "view <name>", as it was written. */
type Functions = Map<string, Map<string, string>>;
const keyOf = ({ kind, name }: Made) => (kind === "view" ? `view ${name}` : name);
/** What one statement does to the functions and views that exist: it makes, drops, renames or moves one, or drops a whole schema. */
function follow(state: Functions, statement: Statement): void {
  const { head } = statement, made = madeBy(statement);
  const put = (name: string, args: string, text: string) => state.set(name, new Map([...(state.get(name) ?? []), [args, text]]));
  const take = (thing: string): [string, string] | undefined => {
    const types = parts(thing.slice(thing.indexOf("(") + 1).replace(/\)$/, "")), live = state.get(nameOf(thing));
    const found = [...(live ?? [])].find(([key]) => live!.size === 1 || (parts(key).length === types.length && parts(key).every((arg, i) => arg.endsWith(types[i]!))));
    if (found && live!.delete(found[0]) && live!.size === 0) state.delete(nameOf(thing));
    return found;
  };
  if (made?.kind === "function") put(made.name, made.args, written(made));
  if (made?.kind === "view") put(keyOf(made), "", statement.raw.replace(/^create\s+(or\s+replace\s+)?view\s+/i, ""));
  for (const view of parts(/^drop view (?:if exists )?(.*?)(?: cascade| restrict)?$/.exec(head)?.[1] ?? "")) state.delete(`view ${view}`);
  for (const thing of parts(/^drop function (?:if exists )?(.*?)(?: cascade| restrict)?$/.exec(head)?.[1] ?? "")) take(thing);
  const schema = /^drop schema (\w+) cascade$/.exec(head)?.[1];
  for (const name of schema ? [...state.keys()] : []) if (schemaOf(name.replace("view ", "")) === schema) state.delete(name);
  const [, moved, how, to] = /^alter function (.+?\)) (rename to|set schema) (\w+)$/.exec(head) ?? [], found = moved && take(moved);
  if (!found) return;
  const name = how === "rename to" ? `${schemaOf(moved)}.${to}` : `${to}.${nameOf(moved).split(".")[1]}`;
  put(name, found[0], found[1].replace(/^[^(]+/, name));
}

type Migration = { name: string; up: Statement[]; down: Statement[]; made: Made[]; earlier: Functions; kinds: Map<string, string> };
const cache = new Map<string, Statement[]>();
const readUp = (file: string) => cache.get(file) ?? cache.set(file, statements(readFileSync(join(FOLDER, file), "utf8"))).get(file)!;
/** The functions as the migrations before this one left them. */
function earlierThan(name: string): Functions {
  const state: Functions = new Map();
  for (const file of files.filter((other) => other.replace(/\.sql$/, "") < name)) for (const statement of readUp(file)) follow(state, statement);
  return state;
}
/** The kinds that the `_kind_check` of each table lets in, as the last of these statements wrote them. */
const kindsOf = (list: Statement[]) => new Map(list.flatMap(({ text }) => {
  const [, table, kinds] = new RegExp(`^alter table (${NAME}) .*add constraint \\w+_kind_check check\\(kind in\\(([^)]*)\\)\\)$`).exec(text) ?? [];
  return table ? [[table, kinds!] as const] : [];
}));
/** An "alter table" with several actions reads as one statement for each. */
const single = (list: Statement[]) => list.flatMap((statement) => {
  const [, table, actions] = /^(alter table \S+ )(.*)$/.exec(statement.head) ?? [];
  return table ? parts(actions!).map((action) => ({ ...statement, head: table + action })) : [statement];
});
function migration(name: string, up: string, down: string, earlier = earlierThan(name), kinds = kindsOf(files.filter((other) => other.replace(/\.sql$/, "") < name).flatMap(readUp))): Migration {
  const read = single(statements(up));
  return { name, up: read, down: single(statements(down)), made: read.map(madeBy).filter((made) => made !== undefined), earlier, kinds };
}

/**
 * The forms of a statement that the checks below can read. Every other form is refused, so nothing hides in one that nobody
 * thought of. A migration that needs one more adds it here, with the check it asks for.
 */
const NAME = "[a-z_]\\w*\\.[a-z_]\\w*";
const forms = (...patterns: string[]) => new RegExp(`^(?:${patterns.join("|").replaceAll("NAME", NAME)})$`);
const BOTH = [
  "create (?:or replace )?function NAME\\(.* as \\$body\\$.*", "drop function NAME\\(.*\\)", "alter function NAME\\(.*\\) (?:rename to|set schema) \\w+",
  "alter table NAME (?:drop constraint \\w+|add constraint \\w+ .*)", "grant .*", "revoke .*", "notify pgrst,'…'",
  // A view that asks as its reader, so the row security of its tables holds.
  "create or replace view NAME with\\(security_invoker=true,security_barrier=true\\) as select .*",
];
const UP = forms(
  ...BOTH, "create schema \\w+", "create table NAME\\(.*\\)", "create (?:unique )?index \\w+ on NAME(?:\\(| using ).*",
  "create trigger \\w+ .* on NAME .*execute function NAME\\(.*\\)",
  "create constraint trigger \\w+ after insert on NAME deferrable initially deferred for each row execute function NAME\\(\\)",
  "create view NAME with\\(security_invoker=true,security_barrier=true\\) as select .*", "alter table NAME (?:enable row level security|add column \\w+ .*)",
  "insert into NAME\\([^()]*\\) values(?:,?\\((?:[^()]|\\([^()]*\\))*\\))+",
  "select NAME\\((\\w+)\\) from NAME \\1",
);
// Not "drop trigger", nor a policy: Supabase then also locks its own tables of sign-in, photos and live updates, and waits for each of
// them (supautils.drop_trigger_grants). A trigger goes with its function: "drop function ... cascade".
const DOWN = forms(
  ...BOTH, "drop function NAME\\(\\) cascade", "drop schema \\w+ cascade", "drop table NAME(?:,NAME)*", "drop view NAME", "drop index NAME",
  "alter table NAME drop column \\w+", "delete from NAME where \\w+(?:='…'| in\\(['…,]*\\))",
);
/** A do block that looks and raises. It changes nothing and calls no function of this application. */
const onlyLooks = ({ head, bodies }: Statement, but = /^$/) =>
  head === "do $body$" && statements(bodies[0]!).every((step) => but.test(step.text) || !CHANGES.test(step.head));
const CHANGES = /\b(?:grant|revoke|create|alter|drop|truncate|insert|update|delete|merge|copy|lock|perform|call|execute|set_config)\b|\b(?!pg_catalog\.)[a-z_]\w*\.\w+\(/;
/** A guard may first hold the row of a bucket, so that no file lands after it looked. It never waits for that row. */
const HOLD = "perform 1 from storage\\.buckets (\\w+) where \\1\\.id='[\\w-]+' for update nowait";
/** Supabase lets nobody delete a bucket before this setting allows it. */
const BUCKET = /^(?:begin )?(?:perform pg_catalog\.set_config\('storage\.allow_delete_query',.*,true\)|delete from storage\.buckets where id='[\w-]+')$/;
/** The block of a down file that refuses while rows would be lost. */
const isGuard = (statement: Statement) => onlyLooks(statement, new RegExp(`^begin ${HOLD}$`))
  && statements(statement.bodies[0]!).some(({ text }) => /\braise exception\b[^']*('[^']*'[^']*)*?'\w*_DOWN_REQUIRES_\w+'/.test(text));
/**
 * The one row that a statement adds to a table, if it is of a kind that the table's check lets in since this up file and not before. So no row that was there changes.
 * What was let in before is read from the older up files, and the down file must write the same.
 */
const ofNewKind = ({ up, down, kinds }: Migration, text: string) => {
  const [, table = "", kind = ""] = new RegExp(`^(?:begin )?insert into (${NAME})\\(kind,[\\w,]+\\) values\\(('\\w+')(?:,(?:[^()]|\\([^()]*\\))*)?\\)(?: returning \\w+ into \\w+)?$`).exec(text) ?? [];
  const before = kinds.get(table), lets = (list?: string) => parts(list ?? "").includes(kind);
  return before !== undefined && lets(kindsOf(up).get(table)) && !lets(before) && kindsOf(down).get(table) === before ? `row kind=${kind} on ${table}` : undefined;
};
/** What the functions do that an up file calls for each row that is there. */
const filling = ({ up, made }: Migration) => each(up, "select (NAME)\\(\\w+\\) from ").flatMap((name) =>
  made.filter((one) => one.kind === "function" && one.name === name).flatMap(({ statement }) => statement.bodies.flatMap(statements)));
/** What an up file holds before it changes tables that people use, in a block of its own. Readers take such tables in any order, so it waits for the first one only. */
const onlyLocks = ({ head, bodies }: Statement) => head === "do $body$" && statements(bodies[0]!).every((step, i, all) => (i > 0 && i === all.length - 1
  ? step.head === "end" : new RegExp(`^${i ? "" : "begin "}lock table ${NAME}${i ? `(?:,${NAME})*` : ""} in (?:access|share row) exclusive mode${i ? " nowait" : ""}$`).test(step.head)));
const lockOf = ({ head }: Statement) => {
  const [, tables, nowait] = new RegExp(`^lock table (${NAME}(?:,${NAME})*) in access exclusive mode( nowait)?$`).exec(head) ?? [];
  return tables ? { tables: parts(tables), waits: !nowait } : undefined;
};
/** A down file starts with its locks. Then comes the check, then the changes. */
const opening = (down: Statement[]) => {
  const at = down.findIndex((statement) => !lockOf(statement));
  return { locks: down.slice(0, at).map((statement) => lockOf(statement)!), rest: down.slice(at) };
};
/**
 * The role that owns the access checks of 0152. A migration may borrow it as 0164 did, for the functions in between and nothing else. It
 * first stops when the account lent it to itself before, because giving it back would take that away too.
 */
const BORROW = "do $$begin\n execute format('grant scope_authorizer to %I with set false,inherit true,admin false granted by %I',current_user,current_user);\nend $$";
const GIVE_BACK = "do $$begin\n execute format('revoke scope_authorizer from %I granted by %I restrict',current_user,current_user);\nend $$";
const LENT = "do $$begin\n if exists(select 1 from pg_auth_members m where m.roleid='scope_authorizer'::regrole and m.member=current_user::regrole and m.grantor=current_user::regrole) then\n  raise exception ";
/** The whole block, so that nothing in it can keep the look from counting. */
const looksForLoan = ({ raw }: Statement) => raw.startsWith(LENT) && /^using errcode='55000',message='\w+_ROLE_ALREADY_BORROWED';end if;\nend \$\$$/.test(raw.slice(LENT.length));
/** The two blocks of each loan that only replaces functions of that role and is given back at once. */
const loans = (list: Statement[]) => list.flatMap((statement, at) => {
  if (!list.slice(0, at).some(looksForLoan)) return [];
  const end = list.findIndex((next, i) => i > at && !next.head.startsWith("create or replace function scope_internal."));
  return statement.raw === BORROW && end > at + 1 && list[end]!.raw === GIVE_BACK ? [statement, list[end]!] : [];
});
const find = (head: string, pattern: string) => new RegExp(`^${pattern.replaceAll("NAME", NAME)}`).exec(head)?.slice(1) as string[] | undefined;
const each = (list: Statement[], pattern: string) => list.flatMap(({ head }) => find(head, pattern)?.[0] ?? []);

/**
 * Adds up what a statement makes (1) and drops (-1), as "table a.c", "index a.b on a.c" or "trigger b by a.f on a.c". What
 * stands on a dropped table goes with it, and a trigger also goes with its function.
 */
function count(sum: Map<string, number>, { head, text }: Statement): void {
  const add = (by: number, thing: string) => {
    const key = [...sum.keys()].find((one) => one === thing || one.startsWith(`${thing} on `)) ?? thing, now = (sum.get(key) ?? 0) + by;
    if (now === 0) sum.delete(key); else sum.set(key, now);
  };
  const forget = (part: string) => { for (const key of [...sum.keys()]) if (`${key};`.includes(part)) sum.delete(key); };
  const when = (pattern: string, then: (...found: string[]) => void) => { const found = find(head, pattern); if (found) then(...found); };
  when("create schema (\\w+)", (schema) => add(1, `schema ${schema}`));
  when("create table (NAME)", (table) => add(1, `table ${table}`));
  when("create (?:unique )?index (\\w+) on (NAME)", (index, table) => add(1, `index ${schemaOf(table!)}.${index} on ${table}`));
  when("create (?:constraint )?trigger (\\w+) .*? on (NAME) .*execute function (NAME)\\(", (trigger, table, by) => add(1, `trigger ${trigger} by ${by} on ${table}`));
  when("alter table (NAME) (add|drop) (column|constraint) (?:if not exists )?(\\w+)", (table, how, kind, name) => add(how === "add" ? 1 : -1, `${kind} ${name} on ${table}`));
  when("insert into (NAME)\\((\\w+)", (table, key) => {
    for (const row of parts(text.slice(text.indexOf(") values(") + 8))) add(1, `row ${key}=${/^\(('[^']*')/.exec(row)?.[1]} on ${table}`);
  });
  when("delete from (NAME) where (\\w+)", (table, key) => { for (const value of text.match(/'[^']*'/g) ?? []) add(-1, `row ${key}=${value} on ${table}`); });
  when("drop index (NAME)", (index) => add(-1, `index ${index}`));
  when("drop function (NAME)\\(\\) cascade", (name) => forget(` by ${name} on `));
  const drop = (table: string) => { add(-1, `table ${table}`); forget(` on ${table};`); };
  when("drop table (.*)$", (tables) => parts(tables!).forEach(drop));
  when("drop schema (\\w+)", (schema) => {
    add(-1, `schema ${schema}`);
    forget(` by ${schema}.`);
    [...sum.keys()].filter((key) => key.startsWith(`table ${schema}.`)).forEach((key) => drop(key.slice(6)));
  });
}

/**
 * The commands of a migration keep their answers in a table of 0199, whose down file looks for profiles only. So the down
 * file of each migration deletes the answers of its own commands: every kind that its functions store and no earlier one
 * did. A kind is written out, or it is a parameter that its function lets in with one "<parameter> not in (...)". Anything
 * else stands for itself, so no down file can match it.
 */
const ANSWERS = "member_internal.requests", STORE = "member_internal.remember(";
const kindsIn = (bodies: string[]) => bodies.flatMap((body) => {
  const text = statements(body).map((one) => one.text).join(";");
  return text.split(STORE).slice(1).flatMap((call) => {
    const kind = parts(call.slice(0, closing(call)))[1] ?? "", lists = [...text.matchAll(/([\w.]+) not in ?\(([^()]*)\)/g)].filter(([, name]) => name === kind);
    return /^'\w+'$/.test(kind) || lists.length !== 1 ? [kind] : parts(lists[0]![2]!);
  });
});
/** Where the bracket ends that was open at the start. */
function closing(text: string): number {
  let depth = 1, at = 0;
  for (; at < text.length; at += 1) { if (text[at] === "(") depth += 1; else if (text[at] === ")" && (depth -= 1) === 0) break; }
  return at;
}
function answersOf({ made, earlier }: Migration): Set<string> {
  const older = new Set([...earlier.values()].flatMap((texts) => [...texts.values()]).filter((text) => text.toLowerCase().includes(STORE))
    .flatMap((text) => kindsIn(statements(`create function ${text}`).flatMap(({ bodies }) => bodies))));
  return new Set(kindsIn(made.flatMap(({ statement }) => statement.bodies)).filter((kind) => !older.has(kind)));
}

/** The deletes of answers that a suite doesn't run word for word between two looks at the answers, by itself or with a helper. */
function unseen(down: Statement[], text: string): string[] {
  const suite = statements(text), helpers = suite.filter(({ bodies }) => bodies.some((body) => body.includes(ANSWERS))).flatMap(({ head }) => /^create function (pg_temp\.\w+\()/.exec(head)?.[1] ?? []);
  const looks = (step?: Statement) => !!step?.head.startsWith("select is(") && [ANSWERS, ...helpers].some((name) => step.text.includes(name));
  return down.filter(({ head, raw }) => head.startsWith(`delete from ${ANSWERS} `) && !suite.some((step, at) => step.raw === raw && looks(suite[at - 1]) && looks(suite[at + 1]))).map(({ raw }) => raw);
}

const CHECKS = {
  "uses only the forms that these checks can read": ({ up, down }: Migration) => [
    ...up.filter((statement) => !UP.test(statement.head) && !onlyLooks(statement) && !onlyLocks(statement) && !loans(up).includes(statement)),
    ...opening(down).rest.filter((statement) => !DOWN.test(statement.head) && !onlyLooks(statement, BUCKET) && !isGuard(statement) && !loans(down).includes(statement)),
  ].map(({ head }) => `${head}: these checks can't read this form`),

  "fills only its own tables from the rows that are there": (one: Migration) =>
    each(one.up, "select (NAME)\\(\\w+\\) from ").flatMap((name) => {
      const { made } = one, by = made.find(({ kind, name: its }) => kind === "function" && its === name), own = made.filter(({ kind }) => kind === "table").map((table) => table.name);
      const reads = made.filter(({ statement }) => / (?:stable|immutable) /.test(statement.head)).map((reader) => reader.name);
      const rest = (by?.statement.bodies ?? []).flatMap(statements).map(({ head, text }) => (ofNewKind(one, text) ? head.replace(/\binsert into \S+?(?=\()/, "") : head)
        .replace(new RegExp(`\\b(?:insert into|delete from) (${NAME})`, "g"), (all, table) => (own.includes(table) ? "" : all))
        .replace(new RegExp(`\\b(${NAME})\\(`, "g"), (all, called) => (reads.includes(called) ? "(" : all)));
      return by && !rest.some((head) => CHANGES.test(head)) ? [] : [`${name}: fills more than the tables made here`];
    }),

  "makes no overload": ({ made, down }: Migration) => [made, functionsIn(down)].flatMap((list) =>
    list.filter(({ name }, i) => list.findIndex((other) => other.name === name) < i).map(({ name }) => `${name}: made twice, or an overload`)),

  "says which functions and views it replaces, and its down file leaves every one as it was": ({ up, down, earlier }: Migration) => {
    const problems: string[] = [], state: Functions = new Map([...earlier].map(([name, texts]) => [name, new Map(texts)]));
    for (const statement of [...up, ...down]) {
      const one = madeBy(statement);
      if (one && one.kind !== "table" && one.replaces && !state.get(keyOf(one))?.has(one.args)) problems.push(`${keyOf(one)}: replaces nothing with these arguments`);
      if (one && one.kind !== "table" && !one.replaces && state.has(keyOf(one))) problems.push(`${keyOf(one)}: is there already`);
      follow(state, statement);
    }
    const same = (a = new Map<string, string>(), b = new Map<string, string>()) => a.size === b.size && [...a].every(([args, text]) => b.get(args) === text);
    return [...problems, ...[...new Set([...earlier.keys(), ...state.keys()])].filter((name) => !same(earlier.get(name), state.get(name)))
      .map((name) => `${name}: ${earlier.has(name) ? "not put back as it was" : "not dropped"}`)];
  },

  "takes nothing away from older migrations, and its down file drops all it made and nothing else": (one: Migration) => {
    const { up, down, made } = one;
    const sum = new Map<string, number>(), constraints = "alter table (NAME drop constraint \\w+)";
    for (const statement of up) count(sum, statement);
    for (const kind of answersOf(one)) sum.set(`row kind=${kind} on ${ANSWERS}`, 1);
    for (const { text } of filling(one)) { const row = ofNewKind(one, text); if (row) sum.set(row, 1); }
    // A foreign key may go when the up file gives the same table another one for it, and the down file puts it back.
    const swapped = each(up, "alter table (NAME drop constraint \\w+_fkey)").filter((thing) => each(down, "alter table (NAME add constraint \\w+)").includes(thing.replace(" drop ", " add "))
      && each(up, "alter table (NAME) add constraint \\w+_fkey foreign key").includes(thing.split(" ")[0]!));
    const taken = [...sum].filter(([thing, by]) => by < 0 && !swapped.some((key) => thing === `constraint ${key.split(" ")[3]} on ${key.split(" ")[0]}`)).map(([thing]) => `${thing}: an older migration made it`);
    const inside = down.flatMap(({ bodies }) => bodies.flatMap(statements)).filter(({ head }) => head.startsWith("delete "));
    for (const statement of [...down, ...inside]) count(sum, statement);
    // A constraint that is dropped and added again counts as nothing above, so the down file has to do the same.
    const again = each(up, constraints).filter((thing) => !swapped.includes(thing) && !each(down, constraints).includes(thing)).map((thing) => `${thing}: not put back`);
    const triggers = made.filter(({ statement }) => / returns trigger /.test(statement.head)).map(({ name }) => name);
    const wide = each(down, "drop function (NAME)\\(\\) cascade").filter((name) => !triggers.includes(name)).map((name) => `${name}: only the function of a trigger may take others with it`);
    return [...taken, ...again, ...wide, ...[...sum].map(([thing, by]) => `${thing}: ${by > 0 ? "not dropped" : "dropped, but not made here"}`)];
  },

  "goes down only after it checked that nothing would be lost, or makes and drops no table": ({ down, made }: Migration) =>
    (made.some(({ kind }) => kind === "table") || each(down, "((?:drop|alter) table) ").length > 0) && !isGuard(opening(down).rest[0]!)
      ? ["no exception _DOWN_REQUIRES_ is raised before the first change"] : [],

  "takes every lock before it goes down, and waits for the first one only": ({ up, down, made, earlier }: Migration) => {
    const { locks } = opening(down), schemas = each(down, "drop schema (\\w+)"), indexes = each(down, "drop index (NAME)");
    const touched = new Set([...each(down, "drop table (.*)$").flatMap(parts), ...each(down, "alter table (NAME)"), ...each(up, "create (?:constraint )?trigger \\w+ .*? on (NAME) "),
      // Whoever reads a view holds it before its tables. So a file that already holds a table can't wait for a view.
      ...each(down, "(?:create or replace|drop) view (NAME)")]);
    for (const { kind, name } of made) if (kind !== "function" && schemas.includes(schemaOf(name))) touched.add(name);
    for (const { head } of up) {
      const [index, table] = find(head, "create (?:unique )?index (\\w+) on (NAME)") ?? [];
      if (table && indexes.includes(`${schemaOf(table)}.${index}`)) touched.add(table);
    }
    // To drop a table, a column or a constraint also locks each table that it refers to.
    for (const { head } of up.filter((one) => touched.has(find(one.head, "(?:create|alter) table (NAME)")?.[0] ?? "")))
      for (const [, other] of head.matchAll(/ references ([\w.]+)/g)) touched.add(other!);
    // A lock on a view takes each table that it reads, one after the other, so it is more than one lock.
    const isView = (name: string) => earlier.has(`view ${name}`) || made.some((one) => one.kind === "view" && one.name === name);
    const slow = locks.filter(({ tables, waits }, i) => waits && (i > 0 || tables.length > 1 || isView(tables[0]!)));
    return [...slow.map(({ tables }) => `${tables.join()}: add nowait, or this file and live work can wait for each other`),
      ...[...touched].filter((table) => !locks.some(({ tables }) => tables.includes(table))).map((table) => `${table}: not locked first`)];
  },

  "gives an API role single functions only, or a new view to read, and never a visitor": ({ up, down, made }: Migration) => {
    // A new view asks as its reader, so it shows what they may see already.
    const views = made.filter(({ kind, replaces }) => kind === "view" && !replaces).map(({ name }) => `grant select on ${name} to authenticated`);
    const problems = [...up, ...down].filter((one) => one.head.startsWith("grant ") && !(up.includes(one) && views.includes(one.head))).flatMap(({ head }) => {
      const [, what, who] = /^grant execute on function (.*) to (authenticated|service_role)$/.exec(head) ?? [];
      return who && parts(what!).every((thing) => /^public\.\w+\(/.test(thing)) ? [] : [`${head}: not a grant of single public functions to one role`];
    });
    for (const [list, things] of [[up, made], [down, functionsIn(down)]] as const) {
      const closed = list.flatMap(({ head }, at) => {
        const [, all, names] = /^revoke all on ((?:all \w+ in schema|function|sequence|table) )?(.*) from public,anon,authenticated,service_role$/.exec(head) ?? [];
        return parts(names ?? "").map((thing) => ({ at, name: `${all?.startsWith("all ") ? all : ""}${nameOf(thing)}` }));
      });
      for (const { kind, name, replaces, at, statement } of things) {
        const all = schemaOf(name) === "public" ? "" : `all ${kind === "function" ? kind : "table"}s in schema ${schemaOf(name)}`; // A view is a table here.
        if (!replaces && !closed.some((one) => one.at > at && (one.name === name || one.name === all))) problems.push(`${name}: not closed after it is made`);
        if (kind !== "table") continue;
        if (!list.some(({ head }) => head === `alter table ${name} enable row level security`)) problems.push(`${name}: no row level security`);
        // A column that counts by itself has a sequence of its own, which no revoke on the table closes.
        for (const [, column] of statement.head.matchAll(/[(,](\w+) (?:(?:big|small)?serial\b|\w+ generated (?:always|by default) as identity)/g))
          if (!closed.some((one) => one.name === `${name}_${column}_seq`)) problems.push(`${name}_${column}_seq: not closed after it is made`);
      }
    }
    return problems;
  },

  "fixes the search path of every function in its header": ({ made }: Migration) => made.filter(({ kind, name, statement: { head } }) => {
    const right = name === "public.handle_new_user" ? / set search_path(=| to )(''|public)( |$)/ : / set search_path(=| to )''( |$)/;
    return kind === "function" && (head.split("search_path").length !== 2 || !right.test(head));
  }).map(({ name }) => `${name}: say set search_path='' once, in the header`),

  "tells the API to read the schema again, last": ({ up, down }: Migration) =>
    [up, down].filter((list) => list.at(-1)?.text !== "notify pgrst,'reload schema'").map((list) => `${list === up ? "up" : "down"}: no notify at the end`),
};
const problemsOf = (one: Migration) => Object.values(CHECKS).flatMap((check) => check(one));

const consumer = files.filter((file) => file >= "0198").map((file) => {
  const name = file.replace(/\.sql$/, "");
  return migration(name, readFileSync(join(FOLDER, file), "utf8"), readFileSync(join(FOLDER, "down", `${name}.down.sql`), "utf8"));
});

describe.each(consumer)("migration $name", (one) => {
  it.each(Object.entries(CHECKS))("%s", (_, check) => expect(check(one)).toEqual([]));

  it("has a suite and a round trip", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${one.name}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS.map((pair) => pair.name)).toContain(one.name);
  });

  it("has a suite that sees its down file refuse", () => {
    const guard = one.down.find(isGuard)?.raw;
    if (guard) expect(readFileSync(join(process.cwd(), "supabase/tests", `${one.name}.sql`), "utf8")).toContain(`throws_ok($down$${guard};$down$`);
  });

  it("has a suite that sees its down file delete the answers of its commands", () =>
    expect(unseen(one.down, readFileSync(join(process.cwd(), "supabase/tests", `${one.name}.sql`), "utf8"))).toEqual([]));
});

it("0198 adds one step at the start of the two functions it replaces, and nothing else", () => {
  const { made, earlier } = consumer[0]!;
  const steps = {
    "public.handle_new_user": "\n  -- 0198: an announced member account gets no restaurant.\n  if member_internal.is_member_account(new.id) then\n    return new;\n  end if;\n",
    "setup_internal.serialize_caller": "\n if member_internal.is_member_account(auth.uid()) then raise exception using errcode='42501',message='SETUP_DENIED';end if;",
  };
  for (const [name, step] of Object.entries(steps)) {
    const text = written(made.find((one) => one.name === name)!);
    expect(text).toContain(`begin${step}`);
    expect(text.replace(step, "")).toBe(earlier.get(name)!.get(""));
  }
});

describe("what the checks refuse", () => {
  /** A migration without a problem. Each sample changes one thing in it. */
  const UP = `do $$begin if to_regclass('public.actors') is null then raise exception 'NO_ACTORS';end if;end $$;
create schema shop;
create table public.posts (id uuid primary key);
create table shop.keys (id uuid primary key);
create index posts_idx on public.posts (id);
create trigger actors_trg after delete on public.actors for each row execute function shop.gone();
create trigger people_trg after delete on public.people for each row execute function public.left();
insert into public.switches (kind,is_on) values ('post',true),('note',false);
alter table public.actors add column shop_id uuid,drop constraint actors_ck,add constraint actors_ck check (true);
alter table public.posts enable row level security;
alter table shop.keys enable row level security;
create function shop.gone() returns trigger language plpgsql set search_path='' as $$begin return null;end $$;
create function public.read_posts(p_after uuid) returns text language sql stable security definer set search_path='' as $$ select '' $$;
create function public.left() returns trigger language plpgsql set search_path='' as $$begin return null;end $$;
revoke all on public.posts from public,anon,authenticated,service_role;
revoke all on all tables in schema shop from public,anon,authenticated,service_role;
revoke all on all functions in schema shop from public,anon,authenticated,service_role;
revoke all on function public.read_posts(uuid),public.left() from public,anon,authenticated,service_role;
grant execute on function public.read_posts(uuid) to authenticated;
notify pgrst,'reload schema';`;
  const DOWN = `lock table public.actors in access exclusive mode;
lock table public.people,public.posts,shop.keys in access exclusive mode nowait;
do $$begin if exists(select 1 from public.posts) then raise exception using errcode='55000',message='POSTS_DOWN_REQUIRES_NO_ROWS';end if;end $$;
drop function public.left() cascade;
alter table public.actors drop column shop_id,drop constraint actors_ck,add constraint actors_ck check (true);
delete from public.switches where kind in ('post','note');
drop function public.read_posts(uuid);
drop table public.posts;
drop schema shop cascade;
notify pgrst,'reload schema';`;
  const [LOCK, SECOND, GUARD] = DOWN.split("\n") as [string, string, string];
  const swap = (sql: string, from: string, to: string) => { expect(sql).toContain(from); return sql.replace(from, () => to); };
  /** One more statement before the last one. */
  const more = (sql: string, statement: string) => swap(sql, "notify pgrst", `${statement};\nnotify pgrst`);
  const earlier = earlierThan("9999_sample"), sample = (up: string, down: string) => problemsOf(migration("9999_sample", up, down, earlier));
  const raw = (file: string, name: string) => functionsIn(readUp(file)).find((one) => one.name === name)!.statement.raw;
  const cannot = (head: string) => `${head}: these checks can't read this form`, NO_GUARD = "no exception _DOWN_REQUIRES_ is raised before the first change";
  const CLOSE = "from public,anon,authenticated,service_role", PATH = (name: string) => `${name}: say set search_path='' once, in the header`;

  it("accepts the good one, also in upper case, indented and with comments", () => {
    expect(sample(UP, DOWN)).toEqual([]);
    const loud = (sql: string) => sql.replace(/\b(create|table|function|grant|execute|on|to|drop|lock|revoke|all|from|alter|do|insert|delete)\b/g, (word) => word.toUpperCase())
      .replace(/^/gm, "  /* note; */ ").replace(/$/gm, " -- ' ; $$");
    expect(sample(loud(UP), loud(DOWN))).toEqual([]);
  });

  it("lets an up file hold tables that are in use, and waits for the first one only", () => {
    const held = (...locks: string[]) => sample(swap(UP, "create schema shop;", `do $$begin ${locks.join(";")};end $$;\ncreate schema shop;`), DOWN);
    const first = "lock table public.actors in access exclusive mode", next = "lock table public.posts,public.people in share row exclusive mode nowait";
    for (const good of [[first], [first, next]]) expect(held(...good)).toEqual([]);
    for (const wrong of [[next], [first, next.replace(" nowait", "")], [first, next.replace("share row exclusive", "share")], [first, "delete from public.posts"], ["lock table public.actors,public.posts in access exclusive mode"]]) {
      expect(held(...wrong)).toEqual([cannot("do $body$")]);
    }
  });

  it("lets other foreign keys take the place of one, if the down file puts that back", () => {
    const gone = "drop constraint actors_a_fkey", other = "constraint actors_b_fkey foreign key(b) references public.posts(id)", was = "add constraint actors_a_fkey foreign key(a,b) references public.posts(a,b)";
    const up = more(UP, `alter table public.actors ${gone},add ${other}`), down = (...steps: string[]) => more(DOWN, `alter table public.actors ${["drop constraint actors_b_fkey", ...steps].join(",")}`);
    const TAKEN = "constraint actors_a_fkey on public.actors: an older migration made it";
    expect(sample(up, down(was))).toEqual([]);
    expect(sample(up, down())).toEqual([TAKEN, "public.actors drop constraint actors_a_fkey: not put back", "constraint actors_a_fkey on public.actors: dropped, but not made here"]);
    expect(sample(more(UP, `alter table public.actors ${gone}`), more(DOWN, `alter table public.actors ${was}`))).toContain(TAKEN);
  });

  it("accepts a function that fills a table made here, and nothing more", () => {
    const fill = (body: string, name = "shop.fill") => sample(more(swap(UP, "revoke all on all functions in schema shop", `create function shop.fill(p public.actors) returns void language sql volatile set search_path='' as $$ ${body} $$;
create function shop.fold(p text) returns text language sql immutable set search_path='' as $$ select lower(p) $$;\nrevoke all on all functions in schema shop`), `select ${name}(p) from public.actors p`), DOWN);
    const good = "delete from shop.keys where id=p.actor_id;insert into shop.keys(id) select p.actor_id where shop.fold('A')='a'";
    expect(fill(good)).toEqual([]);
    for (const bad of ["insert into public.people(id) select p.actor_id", "delete from public.actors", "update public.actors set email=null", `${good};select public.left()`])
      expect(fill(bad)).toEqual(["shop.fill: fills more than the tables made here"]);
    expect(fill(good, "public.is_member")).toEqual(["public.is_member: fills more than the tables made here"]);
  });

  it("lets it add rows of a new kind to an older table, if the down file takes them away", () => {
    const check = (kinds: string) => `alter table public.chats drop constraint chats_kind_check,add constraint chats_kind_check check(kind in (${kinds}))`, gone = "delete from public.chats where kind='room'";
    const fill = (body: string, kinds: string, ...steps: string[]) => problemsOf(migration("9999_sample", more(swap(UP, "revoke all on all functions in schema shop", `create function shop.fill(p public.actors) returns void language plpgsql volatile set search_path='' as
      $$ declare made uuid;begin ${body};end $$;\n${check(kinds)};\nrevoke all on all functions in schema shop`), "select shop.fill(p) from public.actors p"), steps.reduce(more, swap(DOWN, "public.people,", "public.people,public.chats,")), earlier, new Map([["public.chats", "'pair'"]])));
    const good = "insert into public.chats(kind,at) values('room',p.at) returning id into made;insert into shop.keys(id) values(made)", both = "'pair','room'", before = check("'pair'");
    const NO = "shop.fill: fills more than the tables made here";
    expect(fill(good, both, gone, before)).toEqual([]);
    expect(fill(good, both, before)).toEqual(["row kind='room' on public.chats: not dropped"]);
    expect(fill(good, both, gone, check(both))).toContain(NO);
    // What was there before is no matter of what the down file says: here it forgets a kind that an older migration let in, or takes it away.
    const older = (kind: string) => fill(good.replace("'room'", kind), both, `delete from public.chats where kind=${kind}`, check("'room'"));
    for (const kind of ["'pair'", "'room'"]) expect(older(kind)).toContain(NO);
    for (const bad of [good.replace("'room'", "'pair'"), good.replace("p.at)", "p.at),('pair',p.at)"), good.replace("p.at)", "p.at),(p.kind,p.at)"), good.replace("(kind,at) values('room',p.at)", "(at) values(p.at)"), good.replace("public.chats", "public.posts_of"), `${good};update public.chats set at=null`]) expect(fill(bad, both, gone, before)).toContain(NO);
  });

  it("wants the answers of new commands deleted, and no others", () => {
    const send = (kind: string, first = "") => swap(UP, "revoke all on public.posts", `create function shop.send(p_kind text) returns jsonb language plpgsql set search_path='' as $$begin ${first}
      return member_internal.remember(null, ${kind},null,'[]','{}');end $$;\nrevoke all on public.posts`);
    const gone = (kinds: string) => more(DOWN, `delete from member_internal.requests where kind in (${kinds})`);
    const LIST = "if p_kind not in ('buy','sell') then raise exception 'NO';end if;", left = (kind: string, how = "not dropped") => `row kind=${kind} on member_internal.requests: ${how}`;
    expect(sample(send("'buy'"), gone("'buy'"))).toEqual([]);
    expect(sample(send("'buy'"), DOWN)).toEqual([left("'buy'")]);
    expect(sample(send("'buy'"), gone("'buy','join'"))).toEqual([left("'join'", "dropped, but not made here")]);
    expect(sample(send("p_kind", LIST), gone("'buy','sell'"))).toEqual([]);
    expect(sample(send("p_kind", LIST), gone("'buy'"))).toEqual([left("'sell'")]);
    expect(sample(send("p_kind"), gone("'buy'"))).toEqual([left("p_kind"), left("'buy'", "dropped, but not made here")]);
  });

  it("reads an answer's kind however it is written, and refuses one that it can't read", () => {
    const send = (body: string) => swap(UP, "revoke all on public.posts", `create function shop.send(p_kind text) returns jsonb language plpgsql set search_path='' as $$begin
      ${body};end $$;\nrevoke all on public.posts`), rest = ",null,'[]','{}')";
    const problems = (body: string) => sample(send(body), more(DOWN, "delete from member_internal.requests where kind='buy'"));
    const unread = (kind: string) => [`row kind=${kind} on member_internal.requests: not dropped`, "row kind='buy' on member_internal.requests: dropped, but not made here"];
    for (const good of [`return MEMBER_INTERNAL.Remember ( null, -- the actor\n 'buy'${rest}`, `return member_internal.remember(null,/* kind */'buy'${rest}`,
      `-- return member_internal.remember(null,'old'${rest};\n return member_internal.remember(coalesce(null,gen_random_uuid()),'buy'${rest}`,
      `if p_kind NOT IN\n ('buy') then return null;end if;return member_internal.remember(null,p_kind${rest}`]) expect(problems(good)).toEqual([]);
    expect(problems(`return member_internal.remember(null,(case when true then 'buy' else 'sell' end)${rest}`)).toEqual(unread("(case when true then 'buy' else 'sell' end)"));
    expect(problems(`if p_kind not in ('buy') then return null;end if;if p_kind not in ('buy','sell') then return null;end if;return member_internal.remember(null,p_kind${rest}`))
      .toEqual(unread("p_kind"));
  });

  it("wants only the kinds deleted that no older function stores", () => {
    const send = (kinds: string, replace = " or replace") => `create${replace} function shop_send.send(p_kind text) returns jsonb language plpgsql set search_path='' as $$begin
      if p_kind not in (${kinds}) then return null;end if;return member_internal.remember(null,p_kind,null,'[]','{}');end $$`;
    const before: Functions = new Map(earlier);
    for (const statement of statements(send("'buy'", ""))) follow(before, statement);
    const run = (up: string, down: string) => problemsOf(migration("9999_sample", more(UP, up), more(DOWN, down), before));
    const gone = (kinds: string) => `;\ndelete from member_internal.requests where kind in (${kinds})`, left = (kind: string, how: string) => [`row kind=${kind} on member_internal.requests: ${how}`];
    expect(run(send("'buy','sell'"), send("'buy'") + gone("'sell'"))).toEqual([]);
    expect(run(send("'buy','sell'"), send("'buy'"))).toEqual(left("'sell'", "not dropped"));
    expect(run(send("'buy','sell'"), send("'buy'") + gone("'buy','sell'"))).toEqual(left("'buy'", "dropped, but not made here"));
  });

  it("wants the suite to look at the answers right before and right after the down file's delete", () => {
    const gone = "delete from member_internal.requests where kind='buy'", down = statements(`${DOWN};\n${gone};`);
    const look = "select is((select count(*) from member_internal.requests),1::bigint,'there')", helped = "select is(pg_temp.answers(),array['buy'],'there')";
    const helper = (body: string) => `create function pg_temp.answers() returns text[] language sql as $$ ${body} $$`, reads = helper("select array_agg(kind) from member_internal.requests");
    const run = (...steps: string[]) => unseen(down, `${steps.join(";\n")};`);
    expect(unseen(statements(DOWN), "select 1;")).toEqual([]);
    for (const good of [[look, gone, look], [reads, helped, gone, helped], [reads, "select 1", helped, `-- as the down file\n${gone}`, look]]) expect(run(...good)).toEqual([]);
    for (const bad of [[look, look], [look, gone], [gone, look], [look, gone, "select 1", look], [look, "select 1", gone, look], [look, `${gone} and true`, look], [helped, gone, helped],
      [helper("select array['buy']"), helped, gone, helped], [look, gone, "select count(*) from member_internal.requests"], [look, `-- ${gone}`, look]]) expect(run(...bad)).toEqual([gone]);
  });

  it("accepts a closed counter, and an older function that is renamed, or renamed and written new, and put back", () => {
    expect(sample(swap(swap(UP, "posts (id uuid primary key", "posts (id bigint generated always as identity primary key"),
      "revoke all on public.posts from", "revoke all on sequence public.posts_id_seq,public.actors_id_seq from public,anon,authenticated,service_role;\nrevoke all on public.posts from"), DOWN)).toEqual([]);
    const away = "alter function public.is_member(uuid) rename to is_member_before", back = "alter function public.is_member_before(uuid) rename to is_member";
    expect(sample(more(UP, away), more(DOWN, back))).toEqual([]);
    const written = `create function public.is_member(p_id uuid) returns boolean language sql set search_path='' as $$ select true $$;\nrevoke all on function public.is_member(uuid) ${CLOSE}`;
    expect(sample(more(UP, `${away};\n${written}`), more(DOWN, `drop function public.is_member(uuid);\n${back}`))).toEqual([]);
    const [out, home] = ["alter function public.is_member(uuid) set schema shop", "alter function shop.is_member(uuid) set schema public"];
    expect(sample(more(UP, out), swap(DOWN, "drop schema shop", `${home};\ndrop schema shop`))).toEqual([]);
    expect(sample(more(UP, out), more(DOWN, home))).toEqual(["public.is_member: not put back as it was"]);
  });

  it("accepts a guard that first holds the row of a bucket, and nothing more", () => {
    const held = (step: string) => sample(UP, swap(DOWN, "begin if", `begin ${step};if`)), hold = "perform 1 from storage.buckets b where b.id='photos' for update nowait";
    expect(held(hold)).toEqual([]);
    for (const other of [hold.replace(" nowait", ""), hold.replace("buckets", "objects"), hold.replace("b.id='photos'", "true"), hold.replace("1", "shop.empty()"), `${hold};${hold}`]) {
      expect(held(other)).toEqual([cannot("do $body$"), NO_GUARD]);
    }
  });

  it("wants no guard for functions alone, and one for a table that goes with its schema", () => {
    const make = (schema: string) => `create function ${schema}.small() returns boolean language sql set search_path='' as $$ select true $$;`, last = "notify pgrst,'reload schema';";
    expect(sample(`${make("public")}\nrevoke all on function public.small() ${CLOSE};\n${last}`, `drop function public.small();\n${last}`)).toEqual([]);
    const box = `create schema box;\ncreate table box.things (id uuid);\nalter table box.things enable row level security;\n${make("box")}
      revoke all on all tables in schema box ${CLOSE};\nrevoke all on all functions in schema box ${CLOSE};\n${last}`;
    expect(sample(box, `lock table box.things in access exclusive mode;\ndrop schema box cascade;\n${last}`)).toEqual([NO_GUARD]);
  });

  it.each<[string, string, string, ...string[]]>([
    // The down file: its guard comes first, and only looks.
    ["a guard that is only a comment", UP, swap(DOWN, GUARD, "-- POSTS_DOWN_REQUIRES_NO_ROWS"), NO_GUARD],
    ["a guard whose exception is a comment", UP, swap(DOWN, GUARD, "do $$begin\n -- raise exception 'POSTS_DOWN_REQUIRES_NO_ROWS';\n null;end $$;"), NO_GUARD],
    ["a guard that only warns", UP, swap(DOWN, "raise exception using", "raise notice using"), NO_GUARD],
    ["a guard without the name", UP, swap(DOWN, "POSTS_DOWN_REQUIRES_NO_ROWS", "POSTS_THERE"), NO_GUARD],
    ["a guard that deletes", UP, swap(DOWN, "begin if", "begin delete from public.posts;if"), cannot("do $body$"), NO_GUARD],
    ["a guard that calls a function", UP, swap(DOWN, "begin if", "begin if shop.empty() and"), cannot("do $body$"), NO_GUARD],
    ["a delete in front of the guard", UP, swap(DOWN, GUARD, `with gone as (delete from public.posts returning id) select 1 from gone;\n${GUARD}`),
      cannot("with gone as(delete from public.posts returning id) select 1 from gone"), NO_GUARD],
    // Its locks.
    ["locks that are only comments", UP, swap(swap(DOWN, LOCK, `-- ${LOCK}`), SECOND, `/* ${SECOND} */`), "public.posts: not locked first", "public.actors: not locked first",
      "public.people: not locked first", "shop.keys: not locked first"],
    ["a weaker lock", UP, swap(DOWN, `${LOCK}\n${SECOND}`, "lock table public.actors in share mode;"), cannot("lock table public.actors in share mode"), NO_GUARD,
      "public.posts: not locked first", "public.actors: not locked first", "public.people: not locked first", "shop.keys: not locked first"],
    ["a dropped table that is not locked", UP, swap(DOWN, "public.posts,shop", "shop"), "public.posts: not locked first"],
    ["a table that goes with its schema, not locked", UP, swap(DOWN, "public.posts,shop.keys", "public.posts"), "shop.keys: not locked first"],
    ["a changed table that is not locked", UP, swap(DOWN, LOCK, "lock table public.posts_items in access exclusive mode;"), "public.actors: not locked first"],
    ["the table of a dropped index, not locked", more(UP, "create index shops_idx on public.shops (id)"), more(DOWN, "drop index public.shops_idx"), "public.shops: not locked first"],
    ["a table that a dropped one refers to, not locked", swap(UP, "posts (id uuid primary key", "posts (id uuid primary key references public.shops(id)"), DOWN,
      "public.shops: not locked first"],
    ["a table that a dropped column refers to, not locked", swap(UP, "shop_id uuid", "shop_id uuid references public.shops(id)"), DOWN, "public.shops: not locked first"],
    ["a second lock that waits", UP, swap(DOWN, " nowait", ""), "public.people,public.posts,shop.keys: add nowait, or this file and live work can wait for each other"],
    ["two locks that wait in one statement", UP, swap(DOWN, `${LOCK}\n${SECOND}`, "lock table public.actors,public.people,public.posts,shop.keys in access exclusive mode;"),
      "public.actors,public.people,public.posts,shop.keys: add nowait, or this file and live work can wait for each other"],
    // What it leaves behind, or takes too much.
    ["a longer table name dropped", UP,
      swap(swap(DOWN, "public.posts,shop", "public.posts,public.posts_items,shop"), "drop table public.posts;", "drop table public.posts_items;"),
      "table public.posts: not dropped", "index public.posts_idx on public.posts: not dropped", "table public.posts_items: dropped, but not made here"],
    ["a longer function name dropped", UP, swap(DOWN, "read_posts(uuid)", "read_posts_items(uuid)"), "public.read_posts: not dropped"],
    ["a schema that stays", UP, swap(DOWN, "drop schema shop cascade;", ""), "shop.gone: not dropped", "schema shop: not dropped", "table shop.keys: not dropped",
      "trigger actors_trg by shop.gone on public.actors: not dropped"],
    ["the schema of an older migration dropped", UP, more(DOWN, "drop schema attic cascade"), "schema attic: dropped, but not made here"],
    ["a trigger that stays", UP, swap(DOWN, "drop function public.left() cascade;", "drop function public.left();"), "trigger people_trg by public.left on public.people: not dropped"],
    ["a trigger dropped by its name", UP, more(DOWN, "drop trigger actors_trg on public.actors"), cannot("drop trigger actors_trg on public.actors")],
    ["a trigger on an older table that stays, with a function named like a dropped table",
      swap(swap(UP, "function public.left();", "function public.posts_left();"), "create function public.left()", "create function public.posts_left()"),
      swap(DOWN, "public.left() cascade", "public.posts_left()"), "trigger people_trg by public.posts_left on public.people: not dropped",
      "public.posts_left: not closed after it is made"],
    ["a policy dropped by its name", UP, more(DOWN, "drop policy old on public.actors"), cannot("drop policy old on public.actors")],
    ["another function dropped with all that needs it",
      more(UP, `create function public.fine() returns boolean language sql set search_path='' as $$ select true $$;\nrevoke all on function public.fine() ${CLOSE}`),
      more(DOWN, "drop function public.fine() cascade"), "public.fine: only the function of a trigger may take others with it"],
    ["a column that stays", UP, swap(DOWN, "drop column shop_id,", ""), "column shop_id on public.actors: not dropped"],
    ["a constraint that is not put back", UP, swap(DOWN, ",drop constraint actors_ck,add constraint actors_ck check (true)", ""), "public.actors drop constraint actors_ck: not put back"],
    ["a row that stays", UP, swap(DOWN, " in ('post','note')", "='post'"), "row kind='note' on public.switches: not dropped"],
    ["a row that an older migration wrote", UP, swap(DOWN, "'note')", "'note','wine')"), "row kind='wine' on public.switches: dropped, but not made here"],
    ["rows without their key first", swap(UP, "(kind,is_on) values ('post',true),('note',false)", "(is_on,kind) values (true,'post')"), DOWN,
      "row is_on=undefined on public.switches: not dropped", "row kind='post' on public.switches: dropped, but not made here",
      "row kind='note' on public.switches: dropped, but not made here"],
    ["the older body of a function that a later migration wrote in upper case", more(UP, raw("0182_disable_actor_with_account.sql", "public.is_member")),
      more(DOWN, raw("0001_auth_boundary.sql", "public.is_member")), "public.is_member: not put back as it was", PATH("public.is_member")],
    ["a replaced function that is not put back", more(UP, raw("0182_disable_actor_with_account.sql", "public.is_member").replace("deleted_at", "disabled_at")), DOWN,
      "public.is_member: not put back as it was", PATH("public.is_member")],
    ["an older function that is dropped", UP, more(DOWN, "drop function public.is_member(uuid)"), "public.is_member: not put back as it was"],
    ["an older function that keeps its new name", more(UP, "alter function public.is_member(uuid) rename to is_member_before"), DOWN,
      "public.is_member: not put back as it was", "public.is_member_before: not dropped"],
    ["one of two older functions of a name dropped and written again", more(UP, "drop function public.match_xwines(text,text,float,integer)"),
      more(DOWN, raw("0134_match_xwines_top_n.sql", "public.match_xwines")), "public.match_xwines: replaces nothing with these arguments"],
    ["a drop that takes others with it", UP, swap(DOWN, "read_posts(uuid)", "read_posts(uuid) cascade"), cannot("drop function public.read_posts(uuid) cascade")],
    // The migration.
    ["a constraint taken away", swap(UP, ",add constraint actors_ck check (true)", ""), DOWN, "constraint actors_ck on public.actors: an older migration made it",
      "constraint actors_ck on public.actors: dropped, but not made here"],
    ["two overloads",
      more(UP, `create function shop.gone(p_all boolean) returns void language sql set search_path='' as $$ select $$;\nrevoke all on all functions in schema shop ${CLOSE}`),
      DOWN, "shop.gone: made twice, or an overload", "shop.gone: is there already"],
    ["an overload of an older function", more(UP, "create or replace function public.is_member(p_name text) returns boolean language sql set search_path='' as $$ select true $$"),
      DOWN, "public.is_member: replaces nothing with these arguments", "public.is_member: not put back as it was"],
    // Who may use it.
    ["a grant in the down file", UP, more(DOWN, "grant select on public.actors to anon"), "grant select on public.actors to anon: not a grant of single public functions to one role"],
    ["a public table left open", swap(UP, `revoke all on public.posts ${CLOSE};`, ""), DOWN, "public.posts: not closed after it is made"],
    ["a longer name closed", swap(UP, "revoke all on public.posts from", "revoke all on public.posts_items from"), DOWN, "public.posts: not closed after it is made"],
    ["a table closed for some roles only", swap(UP, `on public.posts ${CLOSE}`, "on public.posts from public,anon"), DOWN, "public.posts: not closed after it is made"],
    ["a function closed for public only", swap(UP, `public.left() ${CLOSE}`, "public.left() from public"), DOWN, "public.read_posts: not closed after it is made",
      "public.left: not closed after it is made"],
    ["a private function closed before it is made",
      swap(swap(UP, `revoke all on all functions in schema shop ${CLOSE};\n`, ""), "create function shop.gone", `revoke all on all functions in schema shop ${CLOSE};\ncreate function shop.gone`),
      DOWN, "shop.gone: not closed after it is made"],
    ["a counter left open", swap(UP, "posts (id uuid primary key", "posts (id bigint generated always as identity primary key"), DOWN, "public.posts_id_seq: not closed after it is made"],
    ["a private table without row security", swap(UP, "alter table shop.keys enable row level security;", ""), DOWN, "shop.keys: no row level security"],
    ["row security on a longer name", swap(UP, "alter table public.posts enable", "alter table public.posts_items enable"), DOWN, "public.posts: no row level security"],
    ["no notice to the API", swap(UP, "notify pgrst,'reload schema';", ""), more(DOWN, "notify pgrst,'reload schema';\ndrop function public.late()"), "up: no notify at the end"],
    ["a notice to the API that is not last", UP, `${DOWN}\nrevoke all on public.actors ${CLOSE};`, "down: no notify at the end"],
  ])("refuses %s", (_, up, down, ...problems) => expect(sample(up, down)).toEqual(problems));

  it.each([
    "drop function public.left() cascade;", "delete from public.switches where kind in ('post','note');", `${raw("0182_disable_actor_with_account.sql", "public.is_member")};`,
    "alter table public.actors drop column shop_id,drop constraint actors_ck,add constraint actors_ck check (true);",
  ])("refuses a guard after: %s", (change) => expect(sample(UP, swap(DOWN.replace(`${change}\n`, ""), GUARD, `${change}\n${GUARD}`))).toEqual([NO_GUARD]));

  it.each([
    "select on public.posts to anon", "execute on function public.read_posts(uuid) to anon", "execute on function public.read_posts(uuid) to authenticated,anon",
    "execute on function public.read_posts(uuid) to authenticated with grant option", "execute on function shop.gone() to authenticated",
    "execute on function public.read_posts(uuid),shop.gone() to authenticated", "execute on function shop_public.gone() to authenticated",
    "execute on all functions in schema public to authenticated", "usage on schema shop to authenticated", "authenticated to anon",
  ])("refuses, indented and in upper case: grant %s", (grant) =>
    expect(sample(more(UP, `  GRANT ${grant}`), DOWN)).toEqual([`grant ${grant}: not a grant of single public functions to one role`]));

  it.each([
    "as $$ select '' $$", "as $$ select ' set search_path='''' ' $$", "set search_path = public as $$ select '' $$", "set search_path = '', public as $$ select '' $$",
    "set search_path='' set search_path=public as $$ select '' $$",
  ])("refuses a function whose path is not empty: %s", (end) =>
    expect(sample(swap(UP, "definer set search_path='' as $$ select '' $$", `definer ${end}`), DOWN)).toEqual([PATH("public.read_posts")]));

  it.each([
    "do 'begin execute ''grant select on public.posts to anon'';end'", "do language plpgsql $$begin execute 'grant select on public.posts to anon';end $$",
    "do $$begin execute 'grant select on public.posts to anon';end $$ language plpgsql",
    "do $$begin execute 'grant select on public.posts to anon';end $$", "do $$begin grant select on public.posts to anon;end $$",
    "alter function public.read_posts(uuid) set search_path=public", "alter default privileges in schema public grant select on tables to anon",
    "drop table public.actors", "drop trigger actors_old_trg on public.actors", "alter table public.actors drop column email", "alter table public.actors disable trigger all",
    "alter table public.posts disable row level security", "truncate public.actors", "delete from public.actors",
    "insert into public.switches (kind,is_on) select 'x',true", "insert into public.switches (kind,is_on) values ('x',true) on conflict (kind) do update set (is_on)=(select true)",
    "create table if not exists public.notes (id uuid)", "create table public.notes as select 1", "create view public.notes as select 1",
    "create sequence public.notes_seq", "create function public.other() returns void language sql set search_path='' as 'select'",
    "create function other() returns void language sql set search_path='' as $$select$$", "select public.read_posts(null)", "alter role anon bypassrls",
  ])("refuses a form that it can't read: %s", (statement) => expect(sample(more(UP, statement), DOWN).filter((problem) => problem.endsWith(cannot("")))).toHaveLength(1));

  it.each([
    "revoke all on posts from anon", "create table notes (id uuid)", "alter table posts add note text", "drop table posts", "truncate posts", "insert into posts values (null)",
    "update posts set id=null", "merge into posts using people on true when matched then do nothing", "copy posts to stdout", "lock table posts", "perform gone()", "call gone()",
    "perform set_config('role','postgres',true)", "perform public.gone()", "x:=shop.gone()",
  ])("refuses a do block with: %s", (step) => {
    const block = `do $$begin ${step};end $$`;
    expect(sample(more(UP, block), DOWN)).toEqual([cannot("do $body$")]);
    expect(sample(UP, more(DOWN, block))).toEqual([cannot("do $body$")]);
  });

  describe("a borrowed role", () => {
    const old = `create or replace function ${[...earlier.get("scope_internal.current_actor_id")!.values()][0]!}`, NOTE = "notify pgrst,'reload schema'", LOOK = `${LENT}using errcode='55000',message='X_ROLE_ALREADY_BORROWED';end if;\nend $$`;
    const fresh = "create or replace function scope_internal.current_actor_id() returns uuid language plpgsql stable security definer set search_path='' as $$ begin return null;end $$";
    const run = (up: string[], down = [LOOK, BORROW, old, GIVE_BACK]) => sample([...up, NOTE].join(";\n"), [...down, NOTE].join(";\n")), block = cannot("do $body$");

    it("is given back right after the functions of that role", () => expect(run([LOOK, BORROW, fresh, GIVE_BACK])).toEqual([]));

    it.each<[string, string[]]>([
      ["kept", [BORROW, fresh]], ["given back twice", [BORROW, fresh, GIVE_BACK, GIVE_BACK]], ["for nothing", [BORROW, GIVE_BACK, fresh]],
      ["for another change too", [BORROW, fresh, "alter table public.actors add constraint actors_ck2 check (true)", GIVE_BACK]],
      ["with more than it needs", [BORROW.replace("set false", "set true"), fresh, GIVE_BACK]], ["another one", [BORROW, fresh, GIVE_BACK].map((one) => one.replace("scope_authorizer", "service_role"))],
      ["for somebody else", [BORROW.replace("current_user,current_user", "'authenticated',current_user"), fresh, GIVE_BACK]],
    ])("is refused when it is %s", (_, up) => expect(run([LOOK, ...up])).toContain(block));

    const look = LOOK.slice(LOOK.indexOf("\n"), LOOK.lastIndexOf("\n"));
    it.each([
      [[BORROW, fresh, GIVE_BACK]], [["-- " + LOOK.replaceAll("\n", " ") + "\nselect 1", BORROW, fresh, GIVE_BACK]], [[BORROW, fresh, LOOK, GIVE_BACK]],
      ...[`/*${look} */ null;`, `return;${look}`, `if 1=2 then${look} end if;`, `${look}\nexception when others then null;`, `perform $x$${look}$x$;`]
        .map((body) => [[`do $$begin ${body}\nend $$`, BORROW, fresh, GIVE_BACK]]),
    ])(
      "is refused when nobody looked first whether the account has it already", (up) => expect(run(up)).toContain(block));

    it("is refused in a down file that keeps it, or didn't look", () => {
      expect(run([LOOK, BORROW, fresh, GIVE_BACK], [LOOK, BORROW, old])).toEqual([block]);
      expect(run([LOOK, BORROW, fresh, GIVE_BACK], [BORROW, old, GIVE_BACK])).toEqual([block, block]);
    });
  });

  describe("views, and checks at commit", () => {
    const AS = "with (security_invoker=true, security_barrier=true) as select", cellar = files.flatMap(readUp).findLast(({ head }) => / view public\.stock_cellar with/.test(head))!.raw;
    const LATE = "create constraint trigger posts_checked after insert on public.posts deferrable initially deferred for each row execute function shop.gone()";
    const up = more(UP, `${LATE};
create view public.my_posts ${AS} id from public.posts;
create or replace view public.stock_cellar ${AS} null::uuid as lot_id;
revoke all on public.my_posts ${CLOSE};
grant select on public.my_posts to authenticated`);
    const down = swap(swap(DOWN, "public.posts,shop.keys", "public.posts,shop.keys,public.my_posts,public.stock_cellar"),
      "drop table public.posts;", `${cellar.replace(/^create view/, "create or replace view")};\ndrop view public.my_posts;\ndrop table public.posts;`);
    const grant = (what: string) => `grant ${what}: not a grant of single public functions to one role`, NOTE = "notify pgrst,'reload schema';";
    const NEW = "create view public.my_posts with(security_invoker=true,security_barrier=true) as select id from public.posts";
    const OLD = "create or replace view public.stock_cellar with(security_invoker=true,security_barrier=true) as select null::uuid as lot_id";

    it("accepts a new view, a replaced one and a check at commit", () => expect(sample(up, down)).toEqual([]));

    it("accepts a view that is closed and dropped with its schema, once it is locked", () => {
      const made = `create schema box;\ncreate view box.names ${AS} id from public.actors;\nrevoke all on all tables in schema box ${CLOSE};\n${NOTE}`, gone = `drop schema box cascade;\n${NOTE}`;
      expect(sample(made, `lock table box.names in access exclusive mode nowait;\n${gone}`)).toEqual([]);
      expect(sample(made, gone)).toEqual(["box.names: not locked first"]);
      expect(sample(swap(made, "all tables in", "all views in"), `lock table box.names in access exclusive mode nowait;\n${gone}`)).toEqual(["box.names: not closed after it is made"]);
    });

    it("lets no down file wait for a view, because that lock takes many tables", () => {
      const back = (lock: string) => `lock table ${lock} nowait;\n${cellar.replace(/^create view/, "create or replace view")};\n${NOTE}`, only = `create or replace view public.stock_cellar ${AS} null::uuid as lot_id;\n${NOTE}`;
      expect(sample(only, back("public.stock_cellar in access exclusive mode"))).toEqual([]);
      expect(sample(only, back("public.stock_cellar in access exclusive mode").replace(" nowait", ""))).toEqual(["public.stock_cellar: add nowait, or this file and live work can wait for each other"]);
      for (const name of ["only public.stock_cellar", "stock_cellar", "public.stock_cellar *"]) {
        expect(sample(only, back(`${name} in access exclusive mode`).replace(" nowait", ""))).toEqual([`lock table ${name} in access exclusive mode: these checks can't read this form`, "public.stock_cellar: not locked first"]);
      }
    });

    it("wants an older view back as it was written", () => {
      const before: Functions = new Map(earlier), old = `public.labels ${AS} id from public.actors where "user"='a' and note=$$a$$`;
      for (const statement of statements(`create view ${old}`)) follow(before, statement);
      const run = (text: string) => problemsOf(migration("9999_sample", `create or replace view public.labels ${AS} null::uuid as id;\n${NOTE}`,
        `lock table public.labels in access exclusive mode nowait;\ncreate or replace view ${text};\n${NOTE}`, before));
      expect(run(old)).toEqual([]);
      for (const [from, to] of [["='a'", "='b'"], ["$$a$$", "$$b$$"], ['"user"', "user"], ["actors", "people"]] as const) expect(run(swap(old, from, to))).toEqual(["view public.labels: not put back as it was"]);
    });

    it.each<[string, string, string, ...string[]]>([
      ["a grant on a new table", more(up, "grant select on public.posts to authenticated"), down, grant("select on public.posts to authenticated")],
      ["a grant on a view that was there", more(up, "grant select on public.stock_cellar to authenticated"), down, grant("select on public.stock_cellar to authenticated")],
      ["more than reading", more(up, "grant select,insert on public.my_posts to authenticated"), down, grant("select,insert on public.my_posts to authenticated")],
      ["a view for a visitor", more(up, "grant select on public.my_posts to anon"), down, grant("select on public.my_posts to anon")],
      ["a view for a visitor too", more(up, "grant select on public.my_posts to authenticated,anon"), down, grant("select on public.my_posts to authenticated,anon")],
      ["a view to hand on", more(up, "grant select on public.my_posts to authenticated with grant option"), down, grant("select on public.my_posts to authenticated with grant option")],
      ["a view for the server", more(up, "grant select on public.my_posts to service_role"), down, grant("select on public.my_posts to service_role")],
      ["a view given in the down file", up, more(down, "grant select on public.my_posts to authenticated"), grant("select on public.my_posts to authenticated")],
      ["a new view that asks as its owner", swap(up, `my_posts ${AS}`, "my_posts with (security_invoker=false, security_barrier=true) as select"), down, cannot(NEW.replace("invoker=true", "invoker=false"))],
      ["a replaced view that asks as its owner", swap(up, `stock_cellar ${AS}`, "stock_cellar with (security_invoker=false, security_barrier=true) as select"), down, cannot(OLD.replace("invoker=true", "invoker=false"))],
      ["a new view without a barrier", swap(up, `my_posts ${AS}`, "my_posts with (security_invoker=true) as select"), down, cannot(NEW.replace(",security_barrier=true", ""))],
      ["a replaced view without a barrier", swap(up, `stock_cellar ${AS}`, "stock_cellar with (security_invoker=true) as select"), down, cannot(OLD.replace(",security_barrier=true", ""))],
      ["a view left open", swap(up, `revoke all on public.my_posts ${CLOSE};`, ""), down, "public.my_posts: not closed after it is made"],
      ["a view that stays", up, swap(down, "drop view public.my_posts;", ""), "view public.my_posts: not dropped"],
      ["a view that is not there to replace", swap(up, "create view public.my_posts", "create or replace view public.my_posts"), down,
        "view public.my_posts: replaces nothing with these arguments", grant("select on public.my_posts to authenticated")],
      ["a second view of a name", swap(up, "create or replace view public.stock_cellar", "create view public.stock_cellar"), down, "view public.stock_cellar: is there already",
        "public.stock_cellar: not closed after it is made"],
      ["views that are not locked", up, swap(down, ",public.my_posts,public.stock_cellar in", " in"), "public.stock_cellar: not locked first", "public.my_posts: not locked first"],
      ["a view dropped with all that needs it", up, swap(down, "drop view public.my_posts;", "drop view public.my_posts cascade;"), cannot("drop view public.my_posts cascade")],
      ["a check at commit that never runs", swap(up, "for each row execute function shop.gone();\ncreate view", "for each row when (false) execute function shop.gone();\ncreate view"), down,
        cannot(LATE.replace("each row", "each row when(false)"))],
      ["a check that doesn't wait for the commit", swap(up, "initially deferred", "initially immediate"), down, cannot(LATE.replace("initially deferred", "initially immediate"))],
      ["a check at commit on an older table that stays", swap(up, "after insert on public.posts deferrable", "after insert on public.shops deferrable"), swap(down, "drop schema shop cascade;", ""),
        "shop.gone: not dropped", "schema shop: not dropped", "table shop.keys: not dropped", "trigger actors_trg by shop.gone on public.actors: not dropped",
        "trigger posts_checked by shop.gone on public.shops: not dropped", "public.shops: not locked first"],
      ["a policy", more(up, "create policy posts_owner on public.posts for select to authenticated using (id=auth.uid())"), down,
        cannot("create policy posts_owner on public.posts for select to authenticated using(id=auth.uid())")],
    ])("refuses %s", (_, changedUp, changedDown, ...problems) => expect(sample(changedUp, changedDown)).toEqual(problems));
  });

  it("splits SQL where the database does", () => {
    const [first, second, ...none] = statements(`/* a /* nested; */ note */ CREATE  "table"\t"Odd;Name" ( a TEXT DEFAULT E'it\\'s;' , b text default 'x''; --' ); -- end;
      do $a$begin perform $b$;$b$;end $a$ ;;  `);
    expect(first).toEqual({ head: "create table '…'(a text default e'…',b text default '…')", text: `create table "Odd;Name"(a text default e'it\\'s;',b text default 'x''; --')`, raw: expect.stringMatching(/^CREATE .*\)$/), bodies: [] });
    expect(second).toEqual({ head: "do $body$", text: "do $body$", raw: "do $a$begin perform $b$;$b$;end $a$", bodies: ["begin perform $b$;$b$;end "] });
    expect(none).toEqual([]);
    expect(() => statements("do $$begin")).toThrow("a body is not closed");
  });

  it("finds what older migrations wrote in upper case, renamed or moved", () => {
    const now = earlierThan("0198");
    expect([...now.get("public.is_member")!.values()][0]).toContain("u.deleted_at is null");
    expect(now.has("scope_internal.current_actor_id")).toBe(true);
    expect(now.has("stock_internal.check_operation_before_batches") && now.has("stock_internal.check_operation")).toBe(true);
  });
});
