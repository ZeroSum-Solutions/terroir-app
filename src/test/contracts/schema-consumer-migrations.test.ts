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

type Made = { kind: "table" | "relation" | "function"; name: string; args: string; replaces: boolean; at: number; statement: Statement };
const RELATION = /^create (?:or replace )?(?:global |local )?(?:temp |temporary |unlogged |foreign |materialized |recursive )*(table|view|sequence) (?:if not exists )?([^\s(]+)/;
const FUNCTION = /^create (or replace )?(?:function|procedure) ([^\s(]+)(\(.*)$/;
function madeBy(statement: Statement, at = 0): Made | undefined {
  const relation = RELATION.exec(statement.head);
  if (relation) return { kind: relation[1] === "table" ? "table" : "relation", name: relation[2]!, args: "", replaces: false, at, statement };
  const made = FUNCTION.exec(statement.head);
  if (!made) return undefined;
  let depth = 0, close = 0;
  for (; close < made[3]!.length; close += 1) { if (made[3]![close] === "(") depth += 1; else if (made[3]![close] === ")" && (depth -= 1) === 0) break; }
  const args = parts(made[3]!.slice(1, close)).map((arg) => arg.replace(/( default |=).*$/, "")).filter((arg) => !arg.startsWith("out ")).join();
  return { kind: "function", name: made[2]!, args, replaces: Boolean(made[1]), at, statement };
}
const functionsIn = (list: Statement[]) => list.map(madeBy).filter((made) => made?.kind === "function") as Made[];
/** From the function's name to the end of the statement, as it was written. */
const written = ({ statement }: Made) => statement.raw.replace(/^create\s+(or\s+replace\s+)?(function|procedure)\s+/i, "");

/** Functions by name, each with its written text by arguments. */
type Functions = Map<string, Map<string, string>>;
/** What one statement does to the functions that exist: it makes, drops, renames or moves one. */
function follow(state: Functions, statement: Statement): void {
  const made = madeBy(statement);
  if (made?.kind === "function") state.set(made.name, new Map([...(state.get(made.name) ?? []), [made.args, written(made)]]));
  const remove = (thing: string): string | undefined => {
    const types = parts(thing.slice(thing.indexOf("(") + 1).replace(/\)$/, "")), live = state.get(nameOf(thing));
    const args = [...(live?.keys() ?? [])].find((key) => live!.size === 1 || (parts(key).length === types.length && parts(key).every((arg, i) => arg.endsWith(types[i]!))));
    const text = args === undefined ? undefined : live!.get(args);
    if (args !== undefined && live!.delete(args) && live!.size === 0) state.delete(nameOf(thing));
    return text;
  };
  for (const thing of parts(/^drop function (?:if exists )?(.*?)(?: cascade| restrict)?$/.exec(statement.head)?.[1] ?? "")) remove(thing);
  const moved = /^alter function (.+?\)) (?:rename to|set schema) (\w+)$/.exec(statement.head);
  if (!moved) return;
  const [schema, own] = nameOf(moved[1]!).split("."), text = remove(moved[1]!);
  const name = statement.head.includes(" rename to ") ? `${schema}.${moved[2]}` : `${moved[2]}.${own}`;
  if (text !== undefined) state.set(name, new Map([...(state.get(name) ?? []), [parts(moved[1]!.slice(moved[1]!.indexOf("(") + 1, -1)).join(), text]]));
}

type Migration = { name: string; up: Statement[]; down: Statement[]; made: Made[]; earlier: Functions };
const cache = new Map<string, Statement[]>();
const readUp = (file: string) => cache.get(file) ?? cache.set(file, statements(readFileSync(join(FOLDER, file), "utf8"))).get(file)!;
/** The functions as the migrations before this one left them. */
function earlierThan(name: string): Functions {
  const state: Functions = new Map();
  for (const file of files.filter((other) => other.replace(/\.sql$/, "") < name)) for (const statement of readUp(file)) follow(state, statement);
  return state;
}
function migration(name: string, up: string, down: string): Migration {
  const read = statements(up);
  return { name, up: read, down: statements(down), made: read.map(madeBy).filter((made) => made !== undefined), earlier: earlierThan(name) };
}

/** The names a file drops. A schema dropped with cascade counts as everything in it. */
const drops = (list: Statement[]) => list.flatMap(({ head }) => {
  const drop = /^drop (function|procedure|table|view|materialized view|foreign table|sequence|schema) (?:if exists )?(.*?)( cascade| restrict)?$/.exec(head);
  return drop ? parts(drop[2]!).map((thing) => (drop[1] === "schema" ? (drop[3] === " cascade" ? `${thing}.*` : "") : nameOf(thing))) : [];
});
const schemaOf = (name: string) => name.split(".")[0]!;
function lockOf({ head }: Statement): { tables: string[]; waits: boolean } | undefined {
  const lock = /^lock table (.*) in access exclusive mode( nowait)?$/.exec(head);
  return lock ? { tables: parts(lock[1]!), waits: !lock[2] } : undefined;
}
/** The block of a down file that refuses while rows would be lost. */
const isGuard = ({ head, bodies }: Statement) => head === "do $body$" && statements(bodies[0]!).some(({ text }) => /\braise exception\b[^']*('[^']*'[^']*)*?'\w*_DOWN_REQUIRES_\w+'/.test(text));

const CHECKS = {
  "names the schema of all it makes, and makes no overload": ({ made, down }: Migration) => [
    ...made.filter(({ name }) => !/^\w+\.\w+$/.test(name)).map(({ name }) => `${name}: say which schema`),
    ...[made, functionsIn(down)].flatMap((list) => list.filter(({ name }, i) => list.findIndex((other) => other.name === name) < i)).map(({ name }) => `${name}: made twice, or an overload`),
  ],

  "says which functions it replaces, and its down file puts back exactly what was there": ({ up, down, made, earlier }: Migration) => {
    const problems: string[] = [], state: Functions = new Map([...earlier].map(([name, texts]) => [name, new Map(texts)])), replaced = new Set<string>();
    for (const [at, statement] of up.entries()) {
      const one = made.find((other) => other.kind === "function" && other.at === at);
      if (one?.replaces && !state.get(one.name)?.has(one.args)) problems.push(`${one.name}: replaces nothing with these arguments`);
      else if (one?.replaces) replaced.add(one.name);
      else if (one && state.has(one.name)) problems.push(`${one.name}: is there already`);
      follow(state, statement);
    }
    const restored = functionsIn(down);
    for (const name of replaced) {
      const back = restored.find((one) => one.name === name);
      if (!back) problems.push(`${name}: not put back`);
      else if (earlier.get(name)?.get(back.args) !== written(back)) problems.push(`${name}: put back as something else`);
    }
    return [...problems, ...restored.filter(({ name }) => !replaced.has(name)).map(({ name }) => `${name}: put back, but not replaced`)];
  },

  "drops everything it made when it goes down": ({ up, down, made }: Migration) => {
    const dropped = drops(down), values = (list: Statement[], start: string) => list.filter(({ text }) => text.startsWith(start)).flatMap(({ text }) => text.slice(start.length).match(/'\w+'/g) ?? []);
    const left = made.filter(({ name, replaces }) => !replaces && !dropped.includes(name) && !dropped.includes(`${schemaOf(name)}.*`)).map(({ name }) => `${name}: not dropped`);
    if (dropped.includes("public.write_allowances")) return left;
    const gone = values(down, "delete from public.write_allowances where ");
    return [...left, ...values(up, "insert into public.write_allowances(action,hourly) values").filter((action) => !gone.includes(action)).map((action) => `${action}: allowance not deleted`)];
  },

  "goes down only after it locked and checked that nothing would be lost, or makes and drops no table": ({ down, made }: Migration) => {
    if (!made.some(({ kind }) => kind === "table") && !down.some(({ head }) => /^(drop|alter) table /.test(head))) return [];
    const change = down.findIndex(({ head }) => /^(drop|delete|alter|create|truncate|update|insert) /.test(head)), before = change < 0 ? down : down.slice(0, change);
    const guard = before.findIndex(isGuard);
    if (guard < 0) return ["no exception _DOWN_REQUIRES_ is raised before the first change"];
    const locked = before.slice(0, guard).flatMap((statement) => lockOf(statement)?.tables ?? []);
    if (locked.length === 0) return ["no table is locked before the check"];
    const asked = statements(before[guard]!.bodies[0]!).flatMap(({ head }) => [...head.matchAll(/\bfrom ([\w.]+)/g)].map((match) => match[1]!));
    return asked.filter((table) => made.some(({ name }) => name === table) && !locked.includes(table)).map((table) => `${table}: checked but not locked`);
  },

  "takes every lock before it goes down, and waits for the first one only": ({ down, made }: Migration) => {
    const first = down.findIndex(({ head }) => /^(drop|delete|alter|create|truncate|update|insert|do) /.test(head)), later = first < 0 ? [] : down.slice(first), gone = drops(later);
    const touched = new Set(later.flatMap(({ head }) => /^(?:alter table (?:only )?|(?:drop|create) trigger .* on )([\w.]+)/.exec(head)?.[1] ?? []));
    for (const { kind, name, statement } of made) {
      if (kind !== "table" || !(gone.includes(name) || gone.includes(`${schemaOf(name)}.*`))) continue;
      touched.add(name);
      // Dropping a table also locks each table it refers to.
      for (const [, other] of statement.head.matchAll(/ references ([\w.]+)/g)) touched.add(other!);
    }
    const locks = down.slice(0, Math.max(first, 0)).map(lockOf).filter((lock) => lock !== undefined);
    const waits = locks.filter(({ tables, waits: slow }, i) => slow && (i > 0 || tables.length > 1)).map(({ tables }) => `${tables.join()}: add nowait, or this file and live work can wait for each other`);
    return [...waits, ...[...touched].filter((table) => !locks.some(({ tables }) => tables.includes(table))).map((table) => `${table}: locked only when it changes`)];
  },

  "gives an API role single functions only, and never a visitor": ({ up, made }: Migration) => {
    const problems = up.filter(({ head }) => /^grant /.test(head)).flatMap(({ head }) => {
      const [, what, who] = /^grant execute on function (.*) to (authenticated|service_role)$/.exec(head) ?? [];
      return who && parts(what!).every((thing) => /^public\.\w+\(/.test(thing)) ? [] : [`${head}: not a grant of single public functions to one role`];
    });
    const closed = up.flatMap(({ head }, at) => {
      const [, all, list] = /^revoke all on (all tables in schema |all functions in schema |function |sequence |table )?(.*) from public,anon,authenticated,service_role$/.exec(head) ?? [];
      return parts(list ?? "").map((thing) => ({ at, name: all?.startsWith("all ") ? `${thing}.* ${all.includes("tables")}` : nameOf(thing) }));
    });
    for (const { kind, name, replaces, at } of made) {
      const whole = schemaOf(name) !== "public" && `${schemaOf(name)}.* ${kind !== "function"}`;
      if (!replaces && !closed.some((one) => one.at > at && (one.name === name || one.name === whole))) problems.push(`${name}: not closed after it is made`);
      if (kind === "table" && !up.some(({ head }, i) => i > at && head === `alter table ${name} enable row level security`)) problems.push(`${name}: no row level security`);
    }
    return [...problems, ...up.filter(({ head }) => /^alter table .* (disable|no force) row level security/.test(head)).map(({ head }) => head)];
  },

  "fixes the search path of every function in its header": ({ made }: Migration) => made.filter(({ kind }) => kind === "function").flatMap(({ name, statement: { head } }) => {
    const paths = [...head.matchAll(/ set search_path(?:=| to )(.*?)(?= as \$body\$| (?:language|security|stable|volatile|immutable|set|as|returns|strict|parallel|cost|rows) |$)/g)].map((match) => match[1]);
    const right = paths.length === 1 && (paths[0] === "''" || (paths[0] === "public" && name === "public.handle_new_user"));
    return right ? [] : [`${name}: search_path is ${paths.join(" and ") || "not set"}`];
  }),

  "hides nothing from these checks": ({ up }: Migration) => up.flatMap(({ head, bodies }) => {
    const later = head === "do $body$" && statements(bodies[0]!).some((step) => /\b(grant|revoke|create|alter|drop|execute)\b/.test(step.head));
    const changed = /^alter (default privileges|function|procedure|routine) /.test(head) && !/ (rename to|set schema) \w+$/.test(head);
    return later || changed ? [`${head}: write it as a statement of its own`] : [];
  }),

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
  const UP = `create table public.posts (id uuid primary key);
create table shop.keys (id uuid primary key);
alter table public.posts enable row level security;
alter table shop.keys enable row level security;
create function public.read_posts(p_after uuid) returns text language sql stable security definer set search_path='' as $$ select '' $$;
revoke all on public.posts,shop.keys from public,anon,authenticated,service_role;
revoke all on function public.read_posts(uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_posts(uuid) to authenticated;
notify pgrst,'reload schema';`;
  const DOWN = `lock table public.posts in access exclusive mode;
lock table shop.keys in access exclusive mode nowait;
do $$begin if exists(select 1 from public.posts) then raise exception using errcode='55000',message='POSTS_DOWN_REQUIRES_NO_ROWS';end if;end $$;
drop function public.read_posts(uuid);
drop table public.posts,shop.keys;
notify pgrst,'reload schema';`;
  const sample = (up: string, down: string) => problemsOf(migration("9999_sample", up, down));
  const swap = (sql: string, from: string, to: string) => { expect(sql).toContain(from); return sql.replace(from, () => to); };
  const [LOCK, SECOND, GUARD] = DOWN.split("\n") as [string, string, string];
  const isMember = (file: string) => functionsIn(readUp(file)).find((one) => one.name === "public.is_member")!.statement.raw;

  it("accepts the good one, also in upper case, indented and with comments", () => {
    expect(sample(UP, DOWN)).toEqual([]);
    const loud = (sql: string) => sql.replace(/\b(create|table|function|grant|execute|on|to|drop|lock|revoke|all|from|alter)\b/g, (word) => word.toUpperCase()).replace(/^/gm, "  /* note; */ ").replace(/$/gm, " -- ' ; $$");
    expect(sample(loud(UP), loud(DOWN))).toEqual([]);
  });

  it.each<[string, string, string, string]>([
    ["a down guard that is only a comment", UP, swap(DOWN, GUARD, "-- POSTS_DOWN_REQUIRES_NO_ROWS"), "no exception _DOWN_REQUIRES_ is raised before the first change"],
    ["a guard whose exception is a comment", UP, swap(DOWN, GUARD, "do $$begin\n -- raise exception 'POSTS_DOWN_REQUIRES_NO_ROWS';\n null;end $$;"), "no exception _DOWN_REQUIRES_ is raised before the first change"],
    ["a guard that only warns", UP, swap(DOWN, "raise exception using", "raise notice using"), "no exception _DOWN_REQUIRES_ is raised before the first change"],
    ["a guard after an indented, upper-case drop", UP, swap(DOWN, GUARD, `  DROP TABLE shop.keys;\n${GUARD}`), "no exception _DOWN_REQUIRES_ is raised before the first change"],
    ["locks that are only comments", UP, swap(swap(DOWN, LOCK, `-- ${LOCK}`), SECOND, `/* ${SECOND} */`), "no table is locked before the check"],
    ["a lock on other tables only", UP, swap(DOWN, `${LOCK}\n`, ""), "public.posts: checked but not locked"],
    ["a second lock that waits", UP, swap(DOWN, " nowait", ""), "shop.keys: add nowait, or this file and live work can wait for each other"],
    ["two locks that wait in one statement", UP, swap(DOWN, `${LOCK}\n${SECOND}`, "lock table public.posts,shop.keys in access exclusive mode;"), "public.posts,shop.keys: add nowait, or this file and live work can wait for each other"],
    ["a trigger's table that is not locked first", UP, swap(DOWN, "drop function", "drop trigger posts_trg on public.actors;\ndrop function"), "public.actors: locked only when it changes"],
    ["a table it refers to that is not locked first", swap(UP, "posts (id uuid primary key", "posts (id uuid primary key references public.actors(id)"), DOWN, "public.actors: locked only when it changes"],
    ["an indented, upper-case grant to a visitor", `  GRANT SELECT ON public.posts TO anon;\n${UP}`, DOWN, "grant select on public.posts to anon: not a grant of single public functions to one role"],
    ["an indented, upper-case table", swap(UP, "notify", "  CREATE TABLE public.notes (id uuid);\nnotify"), DOWN, "public.notes: not closed after it is made"],
    ["an indented function", swap(UP, "notify", " create function public.other() returns void language sql as $$ select $$;\nnotify"), DOWN, "public.other: search_path is not set"],
    ["a private table without row security", swap(UP, "alter table shop.keys enable row level security;", ""), DOWN, "shop.keys: no row level security"],
    ["row security on a longer name", swap(UP, "alter table public.posts enable", "alter table public.posts_items enable"), DOWN, "public.posts: no row level security"],
    ["a longer name revoked", swap(UP, "revoke all on public.posts,", "revoke all on public.posts_items,"), DOWN, "public.posts: not closed after it is made"],
    ["a longer name dropped", UP, swap(DOWN, "drop table public.posts,", "drop table public.posts_items,"), "public.posts: not dropped"],
    ["a longer function name dropped", UP, swap(DOWN, "drop function public.read_posts(", "drop function public.read_posts_items("), "public.read_posts: not dropped"],
    ["the older body of a function that a later migration wrote in upper case", swap(UP, "notify", `${isMember("0182_disable_actor_with_account.sql")};\nnotify`), swap(DOWN, "drop", `${isMember("0001_auth_boundary.sql")};\ndrop`), "public.is_member: put back as something else"],
    ["a search path that stands in the body", swap(UP, "security definer set search_path='' as $$ select '' $$", "security definer as $$ select ' set search_path='''' ' $$"), DOWN, "public.read_posts: search_path is not set"],
    ["the path public outside the sign-up function", swap(UP, "set search_path=''", "set search_path = public"), DOWN, "public.read_posts: search_path is public"],
    ["a path that starts empty", swap(UP, "set search_path=''", "set search_path = '', public"), DOWN, "public.read_posts: search_path is '',public"],
    ["two overloads", swap(UP, "revoke", "create function public.read_posts(p_after text) returns text language sql set search_path='' as $$ select '' $$;\nrevoke"), DOWN, "public.read_posts: made twice, or an overload"],
    ["an overload of an older function", swap(UP, "notify", "create or replace function public.is_member(p_name text) returns boolean language sql set search_path='' as $$ select true $$;\nnotify"), DOWN, "public.is_member: replaces nothing with these arguments"],
    ["a grant inside a do block", swap(UP, "notify", "do $$begin execute 'grant select on public.posts to anon';end $$;\nnotify"), DOWN, "do $body$: write it as a statement of its own"],
    ["a path that is changed later", swap(UP, "notify", "alter function public.read_posts(uuid) set search_path=public;\nnotify"), DOWN, "alter function public.read_posts(uuid) set search_path=public: write it as a statement of its own"],
  ])("refuses %s", (_, up, down, problem) => expect(sample(up, down)).toContain(problem));

  it("finds what older migrations wrote in upper case, renamed or moved", () => {
    const now = earlierThan("0198");
    expect([...now.get("public.is_member")!.values()][0]).toContain("u.deleted_at is null");
    expect(now.has("scope_internal.current_actor_id")).toBe(true);
    expect(now.has("stock_internal.check_operation_before_batches") && now.has("stock_internal.check_operation")).toBe(true);
  });
});
