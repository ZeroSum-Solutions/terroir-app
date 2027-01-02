import type { Locator, Page } from "@playwright/test";
import { comeBack, find, newcomer, sheetSays, signIn, signOut, signUp } from "./newcomer";
// This `test` keeps no recordings: the journey types passwords.
import { test } from "./restaurants";
import { expectSoundPage } from "./sound-page";
import { expect } from "./two-people";

/** The People lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-people.test.ts` runs it. */
test("a visitor can open the people, profile and join pages", async ({ page }) => {
  await expectSoundPage(page, "/pilot/people", "People");
  await expectSoundPage(page, "/pilot/people/me", "Your profile");
  await expectSoundPage(page, "/pilot/people/join", "Join Terroir");
});

test("someone who did not finish joining is taken there from the home page", async ({ unfinished: { page, accountId } }) => {
  await page.goto("/pilot");
  await expect(page).toHaveURL("/pilot/people/join");
  const workspaces = await page.request.get("/api/pilot/workspaces");
  expect(await workspaces.json()).toEqual({ accountId, member: true, contexts: [] });
});

/** The buttons to follow take no press for a moment after they appear or change, so that a double tap is one. */
async function press(within: Page | Locator, name: string): Promise<void> {
  const button = within.getByRole("button", { name, exact: true });
  await expect(button).toBeVisible();
  await button.page().waitForTimeout(500);
  await button.click();
}

type Me = { accountId: string; marked: boolean; ageConfirmed: boolean; consent: string; profile: { memberId: string; handle: string; displayName: string; audience: string; profileVersion: number } };
async function whoAmI(page: Page): Promise<Me> {
  const response = await page.request.get("/api/pilot/people?view=me");
  expect(response.status()).toBe(200);
  return await response.json() as Me;
}

/** What the server gives this account to work in. */
async function worksIn(page: Page): Promise<string[]> {
  const { contexts } = await (await page.request.get("/api/pilot/workspaces")).json() as { contexts: { kind: string; tenantName: string }[] };
  return contexts.map(({ kind, tenantName }) => `${kind}: ${tenantName}`);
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
test("someone joins, signs out and comes back as the same member, and the next person reaches nothing of theirs", async ({ page, restaurants }) => {
  test.setTimeout(240_000);
  const ada = newcomer("Ada Example"), bea = newcomer("Bea Example"), renamed = { ...ada, name: "Ada of the Cellar" };
  const were = restaurants();

  await signUp(page, ada);
  await expect(page.getByRole("main").getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute("href", "/login?next=%2Fpilot%2Fpeople%2Fjoin");
  await signIn(page, ada);
  // From the welcome she lands in a cellar of her own, and nowhere else: joining made no restaurant.
  await page.getByRole("link", { name: "Open Terroir", exact: true }).click();
  await page.waitForURL(({ pathname }) => pathname === "/pilot");
  const cellar = page.getByRole("heading", { level: 1, name: "My cellar", exact: true });
  await expect(cellar).toBeVisible();
  expect(await worksIn(page)).toEqual(["personal: My cellar"]);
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
  expect([restaurant.status(), await restaurant.json()]).toEqual([403, expect.objectContaining({ code: "SETUP_DENIED" })]);
  expect(await worksIn(page)).toEqual(["personal: My cellar"]);
  expect(restaurants(), "neither joining nor asking made one").toEqual(were);
  await signOut(page);

  await comeBack(page, renamed, "/pilot");
  await expect(cellar).toBeVisible();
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
  await press(page, "Ask to follow");
  await expect(page.getByText("You asked to follow them.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("You asked to follow them.")).toBeVisible();
  await expect(page.getByText("Only their followers see more here.")).toBeVisible();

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

/**
 * Ada and Bo, each in a session of their own. Every step goes through the page, as a person does it, and the other one's page or
 * the server tells what came of it. Each run leaves its two invented members on the local stack, with Ada following Bo.
 */
test("somebody follows another from their page: a request, a yes, the end of it, and at once when the profile is open", async ({ openSession }) => {
  test.setTimeout(300_000);
  const ada = newcomer("Ada Example"), bo = newcomer("Bo Example");
  const adaPage = await openSession(), boPage = await openSession();
  for (const [page, person] of [[adaPage, ada], [boPage, bo]] as const) {
    await signUp(page, person);
    await signIn(page, person);
    await page.setViewportSize({ width: 390, height: 844 });
  }
  const follow = adaPage.getByRole("group", { name: "Follow", exact: true });
  const following = async () => {
    const answer = await adaPage.request.get("/api/pilot/people?view=following");
    expect(answer.status()).toBe(200);
    return (await answer.json() as { people: { person: { displayName: string } }[] }).people.map(({ person }) => person.displayName);
  };
  const isFollowed = async () => {
    await expect(follow.getByRole("status")).toHaveText("You follow them.");
    await expect(follow.getByRole("button")).toHaveText(["Unfollow"]);
    expect(await following()).toEqual([bo.name]);
  };

  await find(adaPage, bo.handle);
  await adaPage.getByRole("list", { name: "People found" }).getByRole("link", { name: new RegExp(bo.name) }).click();
  await press(follow, "Ask to follow");
  await expect(follow.getByRole("status")).toHaveText("You asked to follow them. They haven't answered yet.");
  await press(follow, "Take back your request");
  await expect(follow.getByRole("status")).toHaveText("You took back your request.");
  await boPage.goto("/pilot/people");
  await expect(boPage.getByText("Nobody is waiting for your answer.")).toBeVisible();

  await press(follow, "Ask to follow");
  await expect(follow.getByRole("button")).toHaveText(["Take back your request"]);
  expect(await following()).toEqual([]);
  await boPage.reload();
  await boPage.getByRole("button", { name: new RegExp(`^Let them follow: .*${ada.name}`) }).click();
  await expect(boPage.getByText(`You said yes to ${ada.name}`)).toBeVisible();
  await adaPage.reload();
  await isFollowed();
  await expect(adaPage.getByText("Only their followers see more here.")).toHaveCount(0);

  await press(follow, "Unfollow");
  await press(follow, "Keep following");
  await isFollowed();
  await press(follow, "Unfollow");
  await press(follow, "Yes, unfollow");
  await expect(follow.getByRole("status")).toHaveText("You don't follow them any more.");
  await expect(adaPage.getByText("Only their followers see more here.")).toBeVisible();
  expect(await following()).toEqual([]);

  // Open to members, Bo's profile needs no yes.
  await boPage.goto("/pilot/people/me");
  await boPage.getByRole("radio", { name: /^Members/ }).check();
  await boPage.getByRole("button", { name: "Save my profile" }).click();
  await expect(boPage.getByText("Saved.", { exact: true })).toBeVisible();
  await adaPage.reload();
  await press(follow, "Follow");
  await isFollowed();
  await adaPage.reload();
  await isFollowed();
});
