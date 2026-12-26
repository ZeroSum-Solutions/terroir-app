import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/**
 * What every migration of the consumer build must do, from 0198 on. These checks read SQL text. The pgTAP suite of each
 * migration proves its behaviour on a database.
 */
const FOLDER = join(process.cwd(), "supabase/migrations");
const files = readdirSync(FOLDER).filter((file) => /^\d{4}_.+\.sql$/.test(file)).sort();
const withoutComments = (sql: string) => sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
const consumer = files.filter((file) => file >= "0198").map((file) => {
  const name = file.replace(/\.sql$/, "");
  return { name, up: readFileSync(join(FOLDER, file), "utf8"), down: readFileSync(join(FOLDER, "down", `${name}.down.sql`), "utf8") };
});

/** Each function of a file by name: from its name to the end of its body. A later one with the same name wins. */
function functionsOf(sql: string): Map<string, { text: string; replaces: boolean }> {
  const found = new Map<string, { text: string; replaces: boolean }>();
  for (const match of sql.matchAll(/^create (or replace )?function ([\w.]+)\(/gim)) {
    const start = match.index + match[0].length - `${match[2]}(`.length;
    const quote = /\bas\s+(\$\w*\$)/i.exec(sql.slice(start));
    if (!quote) throw new Error(`no body found for ${match[2]}`);
    const bodyStart = start + quote.index + quote[0].length;
    found.set(match[2]!, { text: sql.slice(start, sql.indexOf(quote[1]!, bodyStart)), replaces: Boolean(match[1]) });
  }
  return found;
}
/** The function as the migrations before this one left it. */
function before(name: string, migration: string): string | undefined {
  return files.filter((file) => file < migration && readFileSync(join(FOLDER, file), "utf8").includes(`function ${name}(`))
    .map((file) => functionsOf(readFileSync(join(FOLDER, file), "utf8")).get(name)?.text).findLast((text) => text !== undefined);
}

describe.each(consumer)("migration $name", ({ name, up, down }) => {
  const code = withoutComments(up);
  const made = [...functionsOf(up)];

  it("says which functions it replaces, and its down file puts back exactly what was there", () => {
    const restored = functionsOf(down);
    const replaced = made.filter(([, { replaces }]) => replaces).map(([functionName]) => functionName).sort();
    expect([...restored.keys()].sort()).toEqual(replaced);
    for (const functionName of replaced) expect(restored.get(functionName)?.text, functionName).toBe(before(functionName, name));
    for (const [functionName, { replaces }] of made) if (!replaces) expect(before(functionName, name), functionName).toBeUndefined();
  });

  it("drops everything it made when it goes down", () => {
    const drops = [...withoutComments(down).matchAll(/^drop (?:function|table|schema) [\s\S]*?;/gm)].map(([text]) => text).join("\n");
    const things = [...made.filter(([, { replaces }]) => !replaces).map(([functionName]) => `${functionName}(`),
      ...[...code.matchAll(/^create table ([\w.]+)/gm)].map(([, table]) => table!)];
    const left = things.filter((thing) => !drops.includes(thing) && !drops.includes(`drop schema ${thing.split(".")[0]} cascade;`));
    expect(left).toEqual([]);
    const rows = /^insert into public\.write_allowances\(action,hourly\) values([\s\S]*?);/m.exec(code)?.[1] ?? "";
    const deleted = /^delete from public\.write_allowances where [\s\S]*?;/m.exec(down)?.[0] ?? "";
    if (!drops.includes("public.write_allowances")) for (const [action] of rows.matchAll(/'\w+'/g)) expect(deleted).toContain(action);
  });

  it("goes down only after it checked that nothing would be lost, or makes and drops no table", () => {
    if (!/^create table /m.test(code) && !/^(drop|alter) table /m.test(down)) return;
    const refusal = /_DOWN_REQUIRES_\w+/.exec(down)?.index ?? Infinity;
    expect(refusal).toBeLessThan(withoutComments(down).length);
    expect(refusal).toBeLessThan(down.search(/^(drop|delete|alter|create) /m));
  });

  it("gives an API role single functions only, and never a visitor's", () => {
    const grants = [...code.matchAll(/^grant ([\s\S]*?) to ([\s\S]*?);/gm)];
    for (const [text, what, who] of grants) {
      expect(what, text).toMatch(/^execute on function public\./);
      expect(["authenticated", "service_role"], text).toContain(who);
    }
    const closed = [...code.matchAll(/^revoke all on [\s\S]*? from public,anon,authenticated,service_role;/gm)].map(([text]) => text).join("\n");
    for (const [functionName] of made) if (functionName.startsWith("public.") && functionName !== "public.handle_new_user") expect(closed).toContain(`${functionName}(`);
    for (const [, table] of code.matchAll(/^create table (public\.\w+)/gm)) {
      expect(closed).toContain(table);
      expect(code).toContain(`alter table ${table} enable row level security;`);
    }
  });

  it("fixes the search path of every function", () => {
    for (const [functionName, { text }] of made) expect(text, functionName).toMatch(/^[\s\S]*?set search_path\s*=\s*(''|public\nas )/);
  });

  it("tells the API to read the schema again, last", () => {
    for (const text of [up, down]) expect(text.trimEnd().endsWith("notify pgrst,'reload schema';")).toBe(true);
  });

  it("has a suite and a round trip", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${name}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS.map((pair) => pair.name)).toContain(name);
  });
});

it("0198 adds one step at the start of the two functions it replaces, and nothing else", () => {
  const { name, up } = consumer[0]!;
  const steps = {
    "public.handle_new_user": "\n  -- 0198: an announced member account gets no restaurant.\n  if member_internal.is_member_account(new.id) then\n    return new;\n  end if;\n",
    "setup_internal.serialize_caller": "\n if member_internal.is_member_account(auth.uid()) then raise exception using errcode='42501',message='SETUP_DENIED';end if;",
  };
  for (const [functionName, step] of Object.entries(steps)) {
    const text = functionsOf(up).get(functionName)!.text;
    expect(text).toContain(`begin${step}`);
    expect(text.replace(step, "")).toBe(before(functionName, name));
  }
});
