import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * 0238 writes 22 functions in PL/pgSQL that were in SQL, and promises the same questions, word for word. So each one is held to its
 * text in the down file, which `schema-consumer-migrations.test.ts` holds to the migrations before.
 */
const plain = (sql: string) => sql.replace(/\s+/g, " ").trim();
const up = functions("supabase/migrations/0238_member_check_plans.sql");
const down = functions("supabase/migrations/down/0238_member_check_plans.down.sql");
const suite = readFileSync("supabase/tests/0238_member_check_plans.sql", "utf8");

function functions(file: string) {
  const found = readFileSync(file, "utf8").matchAll(/^create or replace function member_internal\.(\w+)([\s\S]*?)\slanguage (\w+) ([^$]*?) as \$\$([\s\S]*?)\$\$;/gm);
  return new Map([...found].map(([, name, takes, language, how, body]) => [name!, { takes: plain(takes!), language, how, body: plain(body!) }]));
}

/** The question inside a PL/pgSQL body: without what stands around it, and without the names of the answers. */
function question(body: string): string {
  const inside = /^begin return \((.*)\);end$/.exec(body)?.[1] ?? /^begin return query (.*);end$/.exec(body)?.[1];
  if (inside) return inside.trim();
  const put = /^begin (.*);end$/.exec(body)![1]!.replace(/ into (?:joined,age_confirmed,consent_given,consent_withdrawn|place,since) from /, " from ");
  return put.startsWith("select s.* from ") ? put.replace("select s.* from ", "select * from ").replace(/ s$/, "") : put;
}

describe("0238: the same questions in another language", () => {
  const names = [...up.keys()];

  it("replaces 22 functions, and the down file the same ones", () => {
    expect(names).toHaveLength(22);
    expect([...down.keys()].sort()).toEqual([...names].sort());
  });

  it.each(names)("%s takes, answers and may do what it did", (name) => {
    const now = up.get(name)!, before = down.get(name)!;
    expect([now.language, before.language]).toEqual(["plpgsql", "sql"]);
    expect([now.takes, now.how]).toEqual([before.takes, before.how]);
    expect(now.how).toBe("stable security definer set search_path=''");
  });

  it.each(names.filter((name) => name !== "chats_of"))("%s asks the same question, word for word", (name) => {
    expect(question(up.get(name)!.body)).toBe(down.get(name)!.body);
  });

  it("chats_of asks its question once for one chat and once for all of them", () => {
    const old = down.get("chats_of")!.body, one = "m.member_id=p_member and (p_chat is null or m.chat_id=p_chat)";
    expect(old.endsWith(` where ${one}`)).toBe(true);
    expect(up.get("chats_of")!.body).toBe(
      `begin if p_chat is null then return query ${old.replace(one, "m.member_id=p_member")}; else return query ${old.replace(one, "m.member_id=p_member and m.chat_id=p_chat")};end if;end`);
    expect(plain(/^update s_questions set question=\$\$([\s\S]*?)\$\$ where name='chats_of';/m.exec(suite)![1]!)).toBe(old);
  });
});
