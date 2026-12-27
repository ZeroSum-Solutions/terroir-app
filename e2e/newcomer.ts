import type { Page } from "@playwright/test";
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
  await page.getByRole("button", { name: "Create my account" }).click();
  await expect(page.getByRole("heading", { name: "Now sign in" })).toBeVisible();
}

const LOGIN = "/api/pilot/session";
/** What the login page got for its sign-in. */
async function tryLogin(page: Page, person: Newcomer): Promise<{ status: number; wait: number }> {
  await page.goto("/login?next=/pilot/people/join");
  await page.getByLabel("Work email").fill(person.email);
  await typePassword(page, "Password", person);
  const answer = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === LOGIN);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const response = await answer;
  return { status: response.status(), wait: Math.min(Number(response.headers()["retry-after"] ?? "60") || 60, 60) + 1 };
}

/**
 * Signs in on the login page and goes on to the join page, which welcomes a member by name. The other specs sign in from the
 * same address and the limit is five a minute, so this waits it out, as ./sign-in.ts does. The server finishes a new
 * account after it has answered, so the first sign-in may come too early and the welcome may take a reload.
 */
export async function signIn(page: Page, person: Newcomer): Promise<void> {
  let login = await tryLogin(page, person);
  for (let again = 0; again < 2 && (login.status === 429 || login.status === 401); again += 1) {
    const wait = login.status === 429 ? login.wait * 1000 : 3_000;
    test.info().setTimeout(test.info().timeout + wait);
    await page.waitForTimeout(wait);
    login = await tryLogin(page, person);
  }
  expect(login.status).toBe(200);
  await page.waitForURL(({ pathname }) => pathname === "/pilot/people/join");
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("heading", { name: `Welcome, ${person.name}` })).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: `Welcome, ${person.name}` })).toBeVisible();
  await expect(page.getByText(`@${person.handle}`, { exact: true })).toBeVisible();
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
