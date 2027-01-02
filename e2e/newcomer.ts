import type { Page, Response } from "@playwright/test";
import { expect, test } from "./two-people";

/** Somebody new, who joins, signs in and out, and finds and reports people. A spec that uses these keeps no recordings, because they type passwords. */
export type Newcomer = { name: string; handle: string; email: string; password: string };

export function newcomer(name: string): Newcomer {
  const run = crypto.randomUUID().replaceAll("-", "");
  return { name, handle: `${name.split(" ")[0].toLowerCase()}_${run.slice(0, 12)}`, email: `journey-${run}@example.test`, password: crypto.randomUUID() };
}

/** Playwright's own message holds what was typed. */
async function typePassword(page: Page, label: string, { password }: Newcomer): Promise<void> {
  await page.getByLabel(label, { exact: true }).fill(password).catch(() => { throw new Error(`"${label}" could not be filled.`); });
}

/** The other specs make accounts from the same address and the limit is five a minute, so this waits it out, once, and presses again. */
export async function signUp(page: Page, person: Newcomer): Promise<void> {
  await page.goto("/pilot/people/join");
  await page.getByLabel("Email address", { exact: true }).fill(person.email);
  await typePassword(page, "Password", person);
  await typePassword(page, "Password again", person);
  await page.getByLabel("Handle", { exact: true }).fill(person.handle);
  await page.getByLabel("Name", { exact: true }).fill(person.name);
  await page.getByLabel("Country you live in").selectOption("US");
  await page.getByRole("checkbox", { name: "I am 21 or older" }).check();
  await page.getByRole("checkbox", { name: "I agree to the member terms" }).check();
  const press = async () => {
    const answer = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/pilot/people");
    await page.getByRole("button", { name: "Create my account" }).click();
    return answer;
  };
  const first = await press();
  if (first.status() === 429) {
    const wait = waitFor(first);
    test.info().setTimeout(test.info().timeout + wait);
    test.info().annotations.push({ type: "waited", description: `${wait} ms for the sign-up limit` });
    await page.waitForTimeout(wait);
    await press();
  }
  await expect(page.getByRole("heading", { name: "Now sign in" })).toBeVisible();
}

const LOGIN = "/api/pilot/session";
/** How long a refused attempt asks to wait, at most a minute, and a second more. */
function waitFor(response: Response): number {
  return (Math.min(Number(response.headers()["retry-after"] ?? "60") || 60, 60) + 1) * 1000;
}
/** What the login page got for its sign-in. */
async function tryLogin(page: Page, person: Newcomer, address: string): Promise<{ status: number; wait: number }> {
  await page.goto(address);
  await page.getByLabel(/^(?:Work email|Email)$/).fill(person.email); // Members sign in there too, so the field is about to lose "Work".
  await typePassword(page, "Password", person);
  const answer = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === LOGIN);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const response = await answer;
  return { status: response.status(), wait: waitFor(response) };
}

/**
 * The other specs sign in from the same address and the limit is five a minute, so this waits it out, as ./sign-in.ts does.
 * The server finishes a new account after it has answered, so the first sign-in may come too early.
 */
async function logIn(page: Page, person: Newcomer, address: string): Promise<void> {
  let login = await tryLogin(page, person, address);
  for (let again = 0; again < 2 && (login.status === 429 || login.status === 401); again += 1) {
    const wait = login.status === 429 ? login.wait : 3_000;
    test.info().setTimeout(test.info().timeout + wait);
    await page.waitForTimeout(wait);
    login = await tryLogin(page, person, address);
  }
  expect(login.status).toBe(200);
}
/** Signs in on the login page and goes on to the join page, which welcomes a member by name. That may take a reload for a new account. */
export async function signIn(page: Page, person: Newcomer): Promise<void> {
  await logIn(page, person, "/login?next=/pilot/people/join");
  await page.waitForURL(({ pathname }) => pathname === "/pilot/people/join");
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("heading", { name: `Welcome, ${person.name}` })).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: `Welcome, ${person.name}` })).toBeVisible();
  await expect(page.getByText(`@${person.handle}`, { exact: true })).toBeVisible();
}

/** Signs in on the login page that somebody opened by itself, and lands where it leads. */
export async function comeBack(page: Page, person: Newcomer, lands: string): Promise<void> {
  await logIn(page, person, "/login");
  await page.waitForURL(({ pathname }) => pathname === lands, { timeout: 30_000 });
}

export async function signOut(page: Page): Promise<void> {
  await page.goto("/pilot/account");
  await page.getByRole("button", { name: "Sign out on this device" }).click();
  await page.waitForURL(({ pathname }) => pathname === "/login");
  await page.goto("/pilot/people/me");
  await expect(page.getByText("Sign in to see your profile.")).toBeVisible();
}

export async function find(page: Page, handle: string): Promise<void> {
  await page.goto("/pilot/people");
  await page.getByLabel("Handle", { exact: true }).fill(handle);
  await page.getByRole("button", { name: "Find", exact: true }).click();
}

/** A sheet takes no press for a moment after it opens or changes, so that a double tap chooses nothing. */
export async function sheetSays(page: Page, title: string): Promise<void> {
  await expect(page.getByRole("dialog").getByRole("heading", { name: title, exact: true })).toBeVisible();
  await page.waitForTimeout(500);
}
