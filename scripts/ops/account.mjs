// The operator's account command, for the local stack only:
//   pnpm ops:account create        --email=<address> [--confirm]
//   pnpm ops:account recovery-link --email=<address> [--confirm]
//   pnpm ops:account disable       --email=<address> [--confirm]
// Without --confirm it reads, says what it would do and changes nothing. A one-time link
// is written to a new file that only this user can read; it is never printed, and no
// password is ever made. See docs/runbooks/accounts.md.
import { randomBytes } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

import { acquireStackLock } from "../db/lock.mjs";
import { CANDIDATE, REPO_ROOT, assertCandidateApiUrl, assertCandidateConfig, assertCleanProcessEnvironment } from "../local/candidate-target.mjs";
import { checkOwnedStack } from "../local/live-stack.mjs";

const ACTIONS = ["create", "recovery-link", "disable"];
const USAGE = "usage: pnpm ops:account create|recovery-link|disable --email=<address> [--confirm]";
/** The rule of sign-in and password reset, so no account is made that they would refuse. */
const EMAIL = z.string().trim().toLowerCase().max(320).pipe(z.email());
const TOKEN_HASH = /^[A-Za-z0-9_-]{16,256}$/;
/** Auth has no "disabled" flag; a block of a hundred years is its way to close an account. */
const DISABLED_FOR = "876000h";
const PAGE = 500;

/** @param {string[]} argv */
export function parseAccountArgs(argv) {
  const [action, ...rest] = argv;
  const emails = rest.filter((arg) => arg.startsWith("--email="));
  const confirms = rest.filter((arg) => arg === "--confirm");
  if (!ACTIONS.includes(action) || emails.length !== 1 || confirms.length > 1 || rest.length !== emails.length + confirms.length) throw new Error(USAGE);
  const email = EMAIL.safeParse(emails[0].slice("--email=".length));
  if (!email.success) throw new Error("REFUSING: --email needs one valid address.");
  return { action, email: email.data, confirm: confirms.length === 1 };
}

/** Auth's words can carry request detail, so only its status and code are shown. */
function why(error) {
  return `Auth answered ${error.status ?? "nothing"}${error.code ? `, ${error.code}` : ""}`;
}

async function findAccount(admin, email) {
  for (let page = 1; ; page += 1) {
    const { data, error } = await admin.listUsers({ page, perPage: PAGE });
    if (error) throw new Error(`The accounts could not be read (${why(error)}). Nothing was changed.`);
    if (data.users.length === 0) return null;
    const user = data.users.find((candidate) => candidate.email?.toLowerCase() === email);
    if (user) return { id: user.id, disabled: Boolean(user.banned_until && Date.parse(user.banned_until) > Date.now()) };
  }
}

/**
 * Opens the private folder for link files and returns what writes one: mode 0600, no overwrite,
 * no symlink. It is called before Auth is asked for anything, so a folder that cannot be used
 * leaves no account without its link and cancels no earlier link.
 */
export function openLinkFolder(home) {
  if (!home || !isAbsolute(home)) throw new Error("REFUSING: HOME must be an absolute path for the link file.");
  const folder = resolve(home, ".cache/terroir-rebuild/account-links");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // mkdir leaves a folder that was already there as it is, so what is there is checked.
  const found = lstatSync(folder);
  if (!found.isDirectory() || found.uid !== process.getuid() || (found.mode & 0o077) !== 0) {
    throw new Error(`REFUSING: ${folder} must be a real folder that only you can open (mode 0700).`);
  }
  return (link) => {
    const path = resolve(folder, `link-${randomBytes(8).toString("hex")}.txt`);
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      writeFileSync(fd, `${link}\n`);
    } catch (error) {
      // Nobody is told of this file, so it must not stay with part of a link in it.
      unlinkSync(path);
      throw error;
    } finally {
      closeSync(fd);
    }
    return path;
  };
}

/** The app's own page, never Auth's action link: that one is spent by whatever opens it first. No server sees a fragment. */
async function makeLink(admin, email, writeLink) {
  const { data, error } = await admin.generateLink({ type: "recovery", email });
  if (error) throw new Error(`The link was not made (${why(error)}).`);
  const token = data.properties?.hashed_token;
  if (typeof token !== "string" || !TOKEN_HASH.test(token)) throw new Error("The link was not made (Auth returned no usable token).");
  return writeLink(`${CANDIDATE.app}/login/reset#token_hash=${token}`);
}

const HANDOVER = "It works once, for one hour. Give it to that person only, then delete the file.";

async function create({ admin, email, confirm, account, openLinks, say }) {
  if (account?.disabled) throw new Error(`REFUSING: ${email} already has an account, and it is disabled. This command cannot enable it again.`);
  if (account) throw new Error(`REFUSING: ${email} already has an account. To let them back in, use recovery-link.`);
  if (!confirm) return say(`Would create a confirmed account for ${email} with no password, and write a one-time link to choose one.`);
  const writeLink = openLinks();
  const { error } = await admin.createUser({ email, email_confirm: true });
  if (error) throw new Error(`The account was not created (${why(error)}).`);
  say(`Created the account for ${email}. It has no password yet.`);
  let path;
  try {
    path = await makeLink(admin, email, writeLink);
  } catch (failure) {
    throw new Error(`${failure.message} The account exists: run recovery-link for ${email}.`);
  }
  say(`The link to choose a password is in ${path}`);
  say(HANDOVER);
  say("They can open a restaurant only after its owner gives them access on the Team page.");
}

async function recoveryLink({ admin, email, confirm, account, openLinks, say }) {
  if (!account) throw new Error(`REFUSING: ${email} has no account. Nothing was changed.`);
  if (account.disabled) throw new Error(`REFUSING: the account for ${email} is disabled, so a link would not work.`);
  if (!confirm) return say(`Would write a one-time link to set a new password for ${email}. Any earlier link would stop working.`);
  say(`The link to set a new password for ${email} is in ${await makeLink(admin, email, openLinks())}`);
  say(HANDOVER);
}

async function disable({ admin, email, confirm, account, say }) {
  if (!account) throw new Error(`REFUSING: ${email} has no account. Nothing was changed.`);
  if (account.disabled) return say(`The account for ${email} is already disabled. Nothing was changed.`);
  if (!confirm) return say(`Would disable the account for ${email}. Their records stay.`);
  const { error } = await admin.updateUserById(account.id, { ban_duration: DISABLED_FOR });
  if (error) throw new Error(`The account was not disabled (${why(error)}).`);
  say(`Disabled the account for ${email}. They cannot sign in again. Their records stay.`);
  say("A screen that is already open can keep working for up to one hour. To stop it now, remove their access on the Team page.");
}

/** `admin`, `openLinks` and `say` are injectable, so the contracts need no stack. */
export async function runAccount({ action, email, confirm }, { admin, openLinks, say = console.log }) {
  const account = await findAccount(admin, email);
  const step = { create, "recovery-link": recoveryLink, disable }[action];
  await step({ admin, email, confirm, account, openLinks, say });
  if (!confirm && !(action === "disable" && account?.disabled)) say("Nothing was changed. Add --confirm to do it.");
}

export async function main(argv = process.argv.slice(2)) {
  assertCleanProcessEnvironment();
  assertCandidateConfig();
  const request = parseAccountArgs(argv);
  const home = process.env.HOME ?? "";
  const release = acquireStackLock({ command: `account ${request.action}`, worktree: REPO_ROOT });
  try {
    const { status } = checkOwnedStack();
    assertCandidateApiUrl(status.API_URL);
    const client = createClient(CANDIDATE.api, status.SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    await runAccount(request, { admin: client.auth.admin, openLinks: () => openLinkFolder(home) });
  } finally {
    release();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
