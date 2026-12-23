// @vitest-environment node
// scripts/ops/account.mjs with no stack: its arguments, what a dry run leaves alone, where
// the link goes and what it refuses. The writes themselves run only against the local stack.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REPO_ROOT } from "../../../scripts/local/candidate-target.mjs";
import { openLinkFolder, parseAccountArgs, runAccount } from "../../../scripts/ops/account.mjs";
import { runBounded } from "../bounded-child";

const EMAIL = "staff@example.test";
const HASH = "synthetic_hash_0123456789";
const LINK = `http://127.0.0.1:3140/login/reset#token_hash=${HASH}`;
const ACTION_LINK = "http://127.0.0.1:58321/auth/v1/verify?token=synthetic";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "account-command-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

function setUp(users: object[] = []) {
  const admin = {
    listUsers: vi.fn().mockImplementation(async ({ page }: { page: number }) => ({ data: { users: page === 1 ? users : [] }, error: null })),
    createUser: vi.fn().mockResolvedValue({ data: {}, error: null }),
    generateLink: vi.fn().mockResolvedValue({ data: { properties: { hashed_token: HASH, action_link: ACTION_LINK } }, error: null }),
    updateUserById: vi.fn().mockResolvedValue({ data: {}, error: null }),
  };
  const said: string[] = [];
  const written: string[] = [];
  const openLinks = vi.fn(() => (link: string) => { written.push(link); return "/private/link.txt"; });
  const run = (action: string, confirm: boolean) => runAccount({ action, email: EMAIL, confirm },
    { admin: admin as never, say: (line: string) => { said.push(line); }, openLinks });
  const writes = () => [admin.createUser, admin.generateLink, admin.updateUserById].reduce((sum, call) => sum + call.mock.calls.length, 0);
  return { admin, said, written, openLinks, run, writes };
}
const account = { id: "user-1", email: EMAIL };
const disabled = { ...account, banned_until: "2099-01-01T00:00:00Z" };

describe("the arguments", () => {
  it("takes an action, one address and an optional --confirm", () => {
    expect(parseAccountArgs(["create", "--email= Staff@Example.test "])).toEqual({ action: "create", email: EMAIL, confirm: false });
    expect(parseAccountArgs(["disable", "--confirm", `--email=${EMAIL}`]).confirm).toBe(true);
  });

  it.each([[[]], [["enable", `--email=${EMAIL}`]], [["create"]], [["create", EMAIL]], [["create", `--email=${EMAIL}`, "--password=x"]],
    [["create", `--email=${EMAIL}`, `--email=${EMAIL}`]], [["create", `--email=${EMAIL}`, "--url=https://elsewhere.example"]]])("refuses %j", (argv) => {
    expect(() => parseAccountArgs(argv)).toThrow(/usage/);
  });

  it.each(["staff", "staff@cafe.t", "staff@cafe.xn--p1ai", "jos\u00e9@example.test"])("refuses %s, which sign-in and reset refuse too", (address) => {
    expect(() => parseAccountArgs(["create", `--email=${address}`])).toThrow(/valid address/);
  });
});

describe("a dry run", () => {
  it.each([["create", []], ["recovery-link", [account]], ["disable", [account]]])("of %s says what it would do and writes nothing", async (action, users) => {
    const { said, written, openLinks, run, writes } = setUp(users);
    await run(action, false);
    expect(said[0]).toMatch(/^Would /);
    expect(said.at(-1)).toMatch(/Nothing was changed. Add --confirm/);
    expect(writes()).toBe(0);
    expect(written).toEqual([]);
    expect(openLinks).not.toHaveBeenCalled();
  });
});

describe("a confirmed run", () => {
  it("creates a confirmed account with no password and hands the link to the file only", async () => {
    const { admin, said, written, run } = setUp();
    await run("create", true);
    expect(admin.createUser).toHaveBeenCalledExactlyOnceWith({ email: EMAIL, email_confirm: true });
    expect(written).toEqual([LINK]);
    expect(said.join("\n")).toContain("/private/link.txt");
    expect(said.join("\n")).not.toMatch(new RegExp(`${HASH}|token|verify`));
  });

  it("says the account exists when only its link failed", async () => {
    const { admin, run } = setUp();
    admin.generateLink.mockResolvedValue({ data: null, error: { status: 500, code: "unexpected_failure", message: "private words" } });
    await expect(run("create", true)).rejects.toThrow(/link was not made \(Auth answered 500, unexpected_failure\)\. The account exists: run recovery-link/);
  });

  it.each([["create", []], ["recovery-link", [account]]])("of %s asks Auth for nothing when the link folder cannot be used", async (action, users) => {
    const { openLinks, run, writes } = setUp(users);
    openLinks.mockImplementation(() => { throw new Error("REFUSING: folder"); });
    await expect(run(action, true)).rejects.toThrow("REFUSING: folder");
    expect(writes()).toBe(0);
  });

  it("writes a recovery link for an account that exists, found on any page", async () => {
    const { admin, written, run } = setUp();
    admin.listUsers.mockImplementation(async ({ page }: { page: number }) => ({ data: { users: page === 1 ? [{ id: "other", email: "other@example.test" }] : page === 2 ? [account] : [] }, error: null }));
    await run("recovery-link", true);
    expect(admin.generateLink).toHaveBeenCalledExactlyOnceWith({ type: "recovery", email: EMAIL });
    expect(written).toEqual([LINK]);
  });

  it("disables an account once and keeps its records", async () => {
    const open = setUp([account]);
    await open.run("disable", true);
    expect(open.admin.updateUserById).toHaveBeenCalledExactlyOnceWith("user-1", { ban_duration: "876000h" });
    const closed = setUp([disabled]);
    await closed.run("disable", true);
    expect(closed.said).toEqual([expect.stringMatching(/already disabled/)]);
    expect(closed.writes()).toBe(0);
  });

  it.each([
    ["create", [account], /use recovery-link/], ["create", [disabled], /is disabled\. This command cannot enable/], ["recovery-link", [], /has no account/],
    ["recovery-link", [disabled], /is disabled/], ["disable", [], /has no account/],
  ])("refuses %s when the account is not in the right state", async (action, users, words) => {
    const { run, writes } = setUp(users);
    await expect(run(action, true)).rejects.toThrow(words);
    expect(writes()).toBe(0);
  });
});

describe("the link file", () => {
  it("is new each time, readable by this user only, in a private folder", () => {
    const [first, second] = [openLinkFolder(home)(LINK), openLinkFolder(home)(LINK)];
    expect(second).not.toBe(first);
    expect(readFileSync(first, "utf8")).toBe(`${LINK}\n`);
    expect(statSync(first).mode & 0o777).toBe(0o600);
    const folder = join(home, ".cache/terroir-rebuild/account-links");
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(readdirSync(folder)).toHaveLength(2);
    expect(first).not.toContain("staff");
    expect(() => openLinkFolder("relative")).toThrow(/absolute/);
  });

  it("does not stay behind when the link could not be written into it", () => {
    // A symbol cannot become text, so this fails where a full disk would: after the file was made.
    expect(() => openLinkFolder(home)(Symbol("synthetic") as unknown as string)).toThrow(TypeError);
    expect(readdirSync(join(home, ".cache/terroir-rebuild/account-links"))).toEqual([]);
  });

  it("is not written to a folder that others can open or that is a link to another", () => {
    const parent = join(home, ".cache/terroir-rebuild");
    const folder = join(parent, "account-links");
    mkdirSync(folder, { recursive: true });
    chmodSync(folder, 0o755);
    expect(() => openLinkFolder(home)).toThrow(/only you can open/);
    expect(readdirSync(folder)).toEqual([]);
    rmSync(folder, { recursive: true });
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere, { mode: 0o700 });
    symlinkSync(elsewhere, folder);
    expect(() => openLinkFolder(home)).toThrow(/only you can open/);
    expect(readdirSync(elsewhere)).toEqual([]);
  });
});

// Both refusals come before the stack lock; the bound is the floor for short children (src/test/bounded-child.ts).
describe("the command itself", () => {
  it.each([
    ["a hosted target in the environment", { NEXT_PUBLIC_SUPABASE_URL: "https://hosted.example" }, ["create", `--email=${EMAIL}`, "--confirm"], /clean process environment/],
    ["an unknown action", {}, ["enable", `--email=${EMAIL}`], /usage/],
  ])("refuses %s before it takes the lock", (_name, extra, argv, words) => {
    const child = runBounded(process.execPath, ["scripts/ops/account.mjs", ...argv], 8_000, {
      cwd: REPO_ROOT, env: { HOME: home, PATH: process.env.PATH, ...extra } as unknown as NodeJS.ProcessEnv,
    });
    expect(child.status).toBe(1);
    expect(child.stderr).toMatch(words);
    expect(child.stdout).toBe("");
    expect(existsSync(join(home, ".cache/terroir-rebuild"))).toBe(false);
  });
});
