import type { Page } from "@playwright/test";
import { expectSoundPage } from "./sound-page";
// This `test` keeps no recordings: the journey types passwords.
import { expect, test } from "./two-people";

/** The People lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-people.test.ts` runs it. */
test("a visitor can open the people, profile and join pages", async ({ page }) => {
  await expectSoundPage(page, "/pilot/people", "People");
  await expectSoundPage(page, "/pilot/people/me", "Your profile");
  await expectSoundPage(page, "/pilot/people/join", "Join Terroir");
});

type Newcomer = { name: string; handle: string; email: string; password: string };

function newcomer(name: string): Newcomer {
  const run = crypto.randomUUID().replaceAll("-", "");
  return { name, handle: `${name.split(" ")[0].toLowerCase()}_${run.slice(0, 12)}`, email: `journey-${run}@example.test`, password: crypto.randomUUID() };
}

/** Playwright's own message holds what was typed. */
async function typePassword(page: Page, label: string, { password }: Newcomer): Promise<void> {
  await page.getByLabel(label, { exact: true }).fill(password).catch(() => { throw new Error(`"${label}" could not be filled.`); });
}

async function signUp(page: Page, person: Newcomer): Promise<void> {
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
async function signIn(page: Page, person: Newcomer): Promise<void> {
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

async function signOut(page: Page): Promise<void> {
  await page.goto("/pilot/account");
  await page.getByRole("button", { name: "Sign out on this device" }).click();
  await page.waitForURL(({ pathname }) => pathname === "/login");
  await page.goto("/pilot/people/me");
  await expect(page.getByText("Sign in to see your profile.")).toBeVisible();
}

async function find(page: Page, handle: string): Promise<void> {
  await page.goto("/pilot/people");
  await page.getByLabel("Handle", { exact: true }).fill(handle);
  await page.getByRole("button", { name: "Find", exact: true }).click();
}

/** A sheet takes no press for a moment after it opens or changes, so that a double tap chooses nothing. */
async function sheetSays(page: Page, title: string): Promise<void> {
  await expect(page.getByRole("dialog").getByRole("heading", { name: title, exact: true })).toBeVisible();
  await page.waitForTimeout(500);
}

type Me = { accountId: string; marked: boolean; ageConfirmed: boolean; consent: string; profile: { memberId: string; handle: string; displayName: string; audience: string; profileVersion: number } };
async function whoAmI(page: Page): Promise<Me> {
  const response = await page.request.get("/api/pilot/people?view=me");
  expect(response.status()).toBe(200);
  return await response.json() as Me;
}

type Sent = { status: number; body: { code?: string; photo?: { mediaId: string } } };
/** Sends one invented photo as the browser's own form, as the photo picker does. Nothing uses it, so it is deleted after a day. */
async function addPhoto(page: Page, accountId: string, color: string): Promise<Sent> {
  return page.evaluate(async ({ accountId, color }) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 60, height: 40 });
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No canvas.");
    context.fillStyle = color;
    context.fillRect(0, 0, 60, 40);
    const file = await new Promise<Blob>((done, failed) => canvas.toBlob((made) => made ? done(made) : failed(new Error("No picture.")), "image/jpeg"));
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const form = new FormData();
    form.set("request", JSON.stringify({ version: 1, accountId, operationKey: crypto.randomUUID(),
      command: { kind: "upload", sourceSha256: digest, sourceBytes: file.size, rights: "took_it", rightsVersion: "media-rights-test-1" } }));
    form.set("photo", file, "photo.jpg");
    const response = await window.fetch("/api/pilot/media", { method: "POST", body: form });
    return { status: response.status, body: await response.json() };
  }, { accountId, color });
}

/** What this reader gets for one photo: a status, and a picture or the code of a refusal. */
async function seePhoto(page: Page, mediaId: string): Promise<[number, string]> {
  const response = await page.request.get(`/api/pilot/media?id=${mediaId}`);
  if (response.status() !== 200) return [response.status(), (await response.json() as { code: string }).code];
  // The browser may keep no copy, or the next person on this tablet could be shown it.
  expect(response.headers()["cache-control"]).toContain("no-store");
  const picture = await response.body();
  return [200, `${response.headers()["content-type"]} ${picture.toString("latin1", 0, 4)}${picture.toString("latin1", 8, 12)}`];
}
const SEEN: [number, string] = [200, "image/webp RIFFWEBP"], NOT_THERE: [number, string] = [404, "MEDIA_NOT_FOUND"];

/**
 * Two people, one after the other, on one shared tablet. Joining writes answers that nobody can delete, so each run leaves
 * its two invented members on the local stack (docs/runbooks/local-stack.md). It uses all five sign-in attempts of a minute.
 */
test("someone joins, signs out and comes back as the same member, and the next person reaches nothing of theirs", async ({ page }) => {
  test.setTimeout(240_000);
  const ada = newcomer("Ada Example"), bea = newcomer("Bea Example"), renamed = { ...ada, name: "Ada of the Cellar" };

  await signUp(page, ada);
  await signIn(page, ada);
  await expectSoundPage(page, "/pilot/people/me", "Your profile");
  await page.getByLabel("Name", { exact: true }).fill(renamed.name);
  await page.getByRole("radio", { name: /^Only me/ }).check();
  await page.getByRole("button", { name: "Save my profile" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  const saving = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download my data" }).click();
  expect((await saving).suggestedFilename()).toMatch(/^terroir-my-data-.*\.json$/);
  const before = await whoAmI(page);
  expect(before).toMatchObject({ marked: true, ageConfirmed: true, consent: "given", profile: { handle: ada.handle, displayName: renamed.name, audience: "only_me" } });
  const added = [await addPhoto(page, before.accountId, "#7a2b3a"), await addPhoto(page, before.accountId, "#2b3a7a")];
  expect(added.map(({ status }) => status)).toEqual([200, 200]);
  const [kept, dropped] = added.map(({ body }) => body.photo?.mediaId ?? "");
  expect([await seePhoto(page, kept), await seePhoto(page, dropped)]).toEqual([SEEN, SEEN]);
  await signOut(page);

  await signUp(page, bea);
  await signIn(page, bea);
  await expectSoundPage(page, "/pilot/people/me", "Your profile");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(bea.name);
  await expect(page.getByText(ada.handle)).toHaveCount(0);
  await find(page, ada.handle);
  await expect(page.getByText("We found nobody for that.")).toBeVisible();
  await page.goto(`/pilot/people?id=${before.profile.memberId}`);
  await expect(page.getByRole("heading", { name: "We can't find that person" })).toBeVisible();
  const headers = { Origin: new URL(page.url()).origin };
  const asAda = await page.request.post("/api/pilot/people", { headers, data: {
    version: 1, kind: "save_profile", accountId: before.accountId, operationKey: crypto.randomUUID(),
    expectedVersion: before.profile.profileVersion, displayName: "Not Ada", audience: "everyone",
  } });
  expect([asAda.status(), await asAda.json()]).toEqual([409, expect.objectContaining({ code: "ACCOUNT_CHANGED" })]);
  // A photo that is on nothing is its owner's alone. To anybody else it is the same as one that never existed.
  expect([await seePhoto(page, kept), await seePhoto(page, crypto.randomUUID())]).toEqual([NOT_THERE, NOT_THERE]);
  const herList = await page.request.get("/api/pilot/media?view=mine");
  expect([herList.status(), await herList.json()]).toEqual([200, expect.objectContaining({ photos: [], next: null })]);
  const notHers = await page.request.post("/api/pilot/media", { headers, data: { version: 1, accountId: (await whoAmI(page)).accountId, operationKey: crypto.randomUUID(), command: { kind: "delete", mediaId: kept } } });
  expect([notHers.status(), await notHers.json()]).toEqual([404, expect.objectContaining({ code: "MEDIA_NOT_FOUND" })]);
  // A member's account never becomes a restaurant's.
  const restaurant = await page.request.post("/api/pilot/setup", { headers, data: { requestKey: crypto.randomUUID(), businessName: "Example Bistro", venueName: "Example Bistro", places: ["Cellar"] } });
  expect(restaurant.status()).toBe(403);
  await signOut(page);

  await signIn(page, renamed);
  expect(await whoAmI(page)).toEqual(before);
  await page.goto("/pilot/people/me");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(renamed.name);
  await expect(page.getByRole("radio", { name: /^Only me/ })).toBeChecked();
  // Bea is open to her followers, so her whole handle finds her, by name only.
  await find(page, bea.handle);
  await page.getByRole("list", { name: "People found" }).getByRole("link", { name: new RegExp(bea.name) }).click();
  await expect(page.getByRole("heading", { level: 1, name: bea.name })).toBeVisible();
  await expect(page.getByText("Only their followers see more here.")).toBeVisible();
  await expect(page.getByText(bea.email)).toHaveCount(0);
  // Bea has to say yes first, so asking to follow her shows nothing more.
  const follow = await page.request.post("/api/pilot/people", { headers, data: {
    version: 1, kind: "follow", accountId: before.accountId, operationKey: crypto.randomUUID(), memberId: new URL(page.url()).searchParams.get("id"),
  } });
  expect([follow.status(), await follow.json()]).toEqual([200, expect.objectContaining({ relation: { iFollow: "requested", followsMe: "no" } })]);
  await page.reload();
  await expect(page.getByText("You asked to follow them.")).toBeVisible();

  const beaId = new URL(page.url()).searchParams.get("id") as string;
  await page.getByRole("button", { name: "Report this profile" }).click();
  await sheetSays(page, "Report this profile");
  await page.getByRole("radio", { name: "Spam or a scam" }).check();
  await page.getByRole("button", { name: "Send report" }).click();
  await sheetSays(page, "Report sent");
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).last().click();
  await page.getByRole("button", { name: "Block or mute" }).click();
  await sheetSays(page, "Block this person?");
  await page.getByRole("button", { name: "Block", exact: true }).click();
  await sheetSays(page, "Blocked");
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(page.getByRole("heading", { name: "You blocked this person" })).toBeVisible();
  // It holds after a reload, and the search no longer finds her.
  await page.reload();
  await expect(page.getByRole("heading", { name: "We can't find that person" })).toBeVisible();
  await find(page, bea.handle);
  await expect(page.getByText("We found nobody for that.")).toBeVisible();
  // The Safety page can't show this list before the rest of its reads are connected, so the way back is asked for directly.
  const held = await page.request.get("/api/pilot/safety?view=blocks");
  expect([held.status(), await held.json()]).toEqual([200, expect.objectContaining({ body: { rows: [expect.objectContaining({ memberId: beaId })], next: null } })]);
  const undo = await page.request.post("/api/pilot/safety", { headers, data: { version: 1, accountId: before.accountId, operationKey: crypto.randomUUID(), command: { kind: "unblock", memberId: beaId } } });
  expect([undo.status(), await undo.json()]).toEqual([200, expect.objectContaining({ outcome: "done" })]);
  // The block ended the request to follow, and taking it back does not bring that back.
  await page.goto(`/pilot/people?id=${beaId}`);
  await expect(page.getByRole("heading", { level: 1, name: bea.name })).toBeVisible();
  await expect(page.getByText("You asked to follow them.")).toHaveCount(0);

  // Her photos came back with her. One that she deletes is gone for her too.
  const drop = await page.request.post("/api/pilot/media", { headers, data: { version: 1, accountId: before.accountId, operationKey: crypto.randomUUID(), command: { kind: "delete", mediaId: dropped } } });
  expect(drop.status()).toBe(200);
  expect([await seePhoto(page, kept), await seePhoto(page, dropped)]).toEqual([SEEN, NOT_THERE]);
  const left = await page.request.get("/api/pilot/media?view=mine");
  expect([left.status(), await left.json()]).toEqual([200, expect.objectContaining({ photos: [expect.objectContaining({ mediaId: kept, uses: [] })] })]);
  // A visitor is asked for their age first, and then finds nothing either.
  await signOut(page);
  expect(await seePhoto(page, kept)).toEqual([403, "age_needed"]);
  const ofAge = await page.request.post("/api/pilot/age", { headers, data: { oldEnough: true, ruleVersion: "age-1" } });
  expect(ofAge.status()).toBe(200);
  expect(await seePhoto(page, kept)).toEqual(NOT_THERE);
});
