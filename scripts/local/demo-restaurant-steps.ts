// The two steps of `pnpm demo:restaurant` (see ./demo-restaurant.mjs).
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { commitPhysicalRequest } from "../../src/adapters/pilot/physical-ledger";
import { readPhysicalStock } from "../../src/adapters/pilot/physical-stock";
import { commitPos } from "../../src/adapters/pilot/pos-ledger";
import { createAuthorityAdapter, readApprovedCatalog } from "../../src/adapters/pilot/receiving-catalog";
import { createStockLedgerAdapter } from "../../src/adapters/pilot/receiving-ledger";
import { addWines, createRestaurant, readSetupStatus, readTeam, revokeTeamAccess, setTeamAccess } from "../../src/adapters/pilot/setup/onboarding";
import { commitVenuePlace, readVenuePlaces } from "../../src/adapters/pilot/venue-places";
import { commitWineAssertion } from "../../src/adapters/pilot/wine-advice-assert";
import { createServiceCommand, type PhysicalBottle, type ServiceCommandInput } from "../../src/domains/custody/physical-command";
import { parseServiceReceipt } from "../../src/domains/custody/physical-request";
import { createVenueMoveRequest } from "../../src/domains/custody/venue-place-contract";
import { parseReceiveCommand } from "../../src/domains/pilot/receiving/receipt-command";
import { receive } from "../../src/domains/pilot/receiving/receive";
import { assertHttpStillVerified, loadFreshRuntimeEnv, type VerifiedRuntime } from "../../src/test/fixtures/pilot-fresh-env";

import { replaceRunRecord, writeExclusive } from "./agent-viewer-files.mjs";
import { DEMO_DELIVERIES, DEMO_PEOPLE, DEMO_RESTAURANT, DEMO_SERVICE, DEMO_STAFF, DEMO_WINES, type DemoPerson } from "./demo-restaurant-data";
import { DEMO_KIND, demoEmail, readDemoRecord } from "./demo-restaurant-files.mjs";

type Login = { person: DemoPerson; email: string; password: string };
type Person = { client: SupabaseClient; userId: string; scope: { actorId: string; tenantId: string; venueId: string } };
type People = Record<DemoPerson, Person>;

const newClient = (runtime: VerifiedRuntime, key: string) =>
  createClient(runtime.apiUrl, key, { auth: { persistSession: false, autoRefreshToken: false } });

async function signIn(runtime: VerifiedRuntime, login: Login): Promise<{ client: SupabaseClient; userId: string }> {
  const client = newClient(runtime, runtime.publishableKey);
  const { data, error } = await client.auth.signInWithPassword({ email: login.email, password: login.password });
  if (error || !data.user) throw new Error(`the demo ${login.person} could not sign in`);
  return { client, userId: data.user.id };
}

/** The ledger's own id for a signed-in person: their grants are the only ones they can read. */
async function actorId(client: SupabaseClient, businessId: string): Promise<string> {
  const { data, error } = await client.from("scope_grants").select("actor_id").eq("tenant_id", businessId).is("revoked_at", null).limit(1);
  const id = (data as { actor_id?: unknown }[] | null)?.[0]?.actor_id;
  if (error || typeof id !== "string") throw new Error("a demo account has no access to the demo restaurant");
  return id;
}

async function receiveDeliveries(people: People): Promise<Map<string, string>> {
  const { tenantId: businessId, venueId } = people.owner.scope;
  const added = await addWines(people.owner.client, { requestKey: randomUUID(), businessId, venueId, wines: DEMO_WINES.map((wine) => wine.line) });
  const packages = new Map(added.wines.map((line) => [DEMO_WINES[line.line - 1].key, line.packageId]));
  const approvals = new Map((await readApprovedCatalog(people.owner.client, { businessId, venueId })).map((row) => [row.packageId, row.approvalId]));
  for (const delivery of DEMO_DELIVERIES) {
    const { client, scope } = people[delivery.by];
    const ports = { ledger: createStockLedgerAdapter(client), authority: createAuthorityAdapter(client) };
    for (const line of delivery.lines) {
      const wine = DEMO_WINES.find((item) => item.key === line.wine);
      const packageId = packages.get(line.wine);
      if (!wine || !packageId) throw new Error(`the demo plan has no wine ${line.wine}`);
      await receive(parseReceiveCommand({
        actorId: scope.actorId, businessId, venueId, operationKey: randomUUID(), approvalId: approvals.get(packageId), packageId,
        packageCount: line.bottles, packageVolumeMl: wine.line.volumeMl, unitKind: "package", sourceRef: delivery.reference,
        cost: delivery.by === "manager" ? { costMinor: String(wine.costMinor), currency: "USD" } : null,
      }), ports);
    }
  }
  return packages;
}

/** Gives every delivered bottle its own identity, then puts away the ones the plan names a place for. */
async function putAway(people: People, packages: Map<string, string>): Promise<void> {
  const { client, userId, scope } = people.manager;
  const lots = (await readPhysicalStock(client, scope)).lots;
  for (const lot of lots) {
    await commitPhysicalRequest(client, { version: 1, actorUserId: userId, scope, operationKey: randomUUID(), action: "materialize", command: { version: 1, lotId: lot.lotId } });
  }
  const workspace = await readVenuePlaces(client, userId, scope);
  const { bottles } = await readPhysicalStock(client, scope);
  for (const line of DEMO_DELIVERIES.flatMap((delivery) => delivery.lines)) {
    if (!line.putAway) continue;
    const place = workspace.places.find((item) => item.name === line.putAway);
    if (!place) throw new Error(`the demo restaurant has no place called ${line.putAway}`);
    for (const { bottle, custodyLocationId, identity } of bottles.filter((item) => item.identity.packageId === packages.get(line.wine))) {
      await commitVenuePlace(client, createVenueMoveRequest(userId, scope, randomUUID(), workspace, bottle, identity.packageId, custodyLocationId, place.placeId, "Put away after delivery", true));
    }
  }
}

async function serve(people: People, packages: Map<string, string>): Promise<void> {
  const { client, userId, scope } = people.server;
  const till = people.manager;
  const sealed = (await readPhysicalStock(client, scope)).bottles.filter((item) => item.bottle.status === "sealed");
  let sale = 4101;
  for (const plan of DEMO_SERVICE) {
    const packageId = packages.get(plan.wine);
    const index = sealed.findIndex((item) => item.identity.packageId === packageId);
    if (index < 0 || !packageId) throw new Error(`the demo plan opens more ${plan.wine} than it received`);
    let bottle: PhysicalBottle = sealed.splice(index, 1)[0].bottle;
    const commit = async (input: ServiceCommandInput) => {
      const receipt = parseServiceReceipt(await commitPhysicalRequest(client, {
        version: 1, actorUserId: userId, scope, operationKey: input.operationKey, action: "service", command: createServiceCommand(bottle, scope, input),
      }));
      bottle = receipt.postState;
      return receipt.eventId;
    };
    await commit({ operationKey: randomUUID(), kind: "open", preservationMethod: plan.preservation });
    let last: { operationKey: string; ml: number } | null = null;
    for (const step of plan.steps) {
      const operationKey = randomUUID();
      if (step.kind === "close") await commit({ operationKey, kind: "close" });
      else if (step.kind === "waste") await commit({ operationKey, kind: "waste", amountMl: step.ml, reason: step.reason });
      else if (step.kind === "undo") {
        if (!last) throw new Error("the demo plan undoes nothing");
        await commit({ operationKey, kind: "undo", reversalOfOperationKey: last.operationKey, restoreMl: last.ml, confirmsSameBottlePresent: true });
      } else {
        const eventId = await commit({ operationKey, kind: "pour", amountMl: step.ml });
        if (step.sold) await recordSale(till, packageId, step.ml, `${sale++}`, step.sold === "matched" ? eventId : null);
      }
      last = step.kind === "pour" || step.kind === "waste" ? { operationKey, ml: step.ml } : null;
    }
  }
}

async function recordSale(till: Person, packageId: string, quantityMl: number, check: string, pourEventId: string | null): Promise<void> {
  const base = { actorUserId: till.userId, scope: till.scope };
  const receipt = await commitPos(till.client, { ...base, operationKey: randomUUID(), command: {
    version: 1, kind: "observe", sourceSystem: "manual_pos", sourceEventId: `check-${check}`, sourceRevision: "1", packageId, quantityMl,
    financialStatus: "sale", occurredAt: new Date().toISOString(), sourceRef: `Check ${check}`, provenance: "manual",
  } });
  if (pourEventId === null) return;
  await commitPos(till.client, { ...base, operationKey: randomUUID(), command: { version: 1, kind: "link", observationId: receipt.observationId, physicalEventId: pourEventId } });
}

async function describeWines(people: People, packages: Map<string, string>): Promise<void> {
  const { client, userId, scope } = people.owner;
  for (const wine of DEMO_WINES) {
    await commitWineAssertion(client, { scope: { actorUserId: userId, ...scope }, operationKey: randomUUID(), command: {
      version: 1, packageId: packages.get(wine.key) ?? "", sourceKind: "owner_label", sourceRef: "Back label", observedAt: new Date(Date.now() - 60_000).toISOString(),
      rights: "owner-provided", consent: true, facts: wine.facts,
    } });
  }
}

export async function provisionDemo(path: string): Promise<void> {
  const runtime = loadFreshRuntimeEnv();
  const run = randomBytes(6).toString("hex");
  const logins: Login[] = DEMO_PEOPLE.map((person) => ({ person, email: demoEmail(person, run), password: randomBytes(18).toString("base64url") }));
  const record = { kind: DEMO_KIND, state: "pending", run, systemIdentifier: runtime.verification.systemIdentifier, people: logins };
  writeExclusive(path, record);
  try {
    const admin = newClient(runtime, runtime.serviceRoleKey).auth.admin;
    for (const login of logins) {
      assertHttpStillVerified(runtime);
      const { error } = await admin.createUser({ email: login.email, password: login.password, email_confirm: true });
      if (error) throw new Error(`the demo ${login.person} account was not made`);
    }
    const sessions = await Promise.all(logins.map((login) => signIn(runtime, login)));
    const signedIn = (person: DemoPerson) => sessions[DEMO_PEOPLE.indexOf(person)];
    assertHttpStillVerified(runtime);
    const owner = signedIn("owner").client;
    const { businessId, venueId } = await createRestaurant(owner, { requestKey: randomUUID(), ...DEMO_RESTAURANT, places: [...DEMO_RESTAURANT.places] });
    for (const { person, role } of DEMO_STAFF) {
      await setTeamAccess(owner, { businessId, venueId, email: demoEmail(person, run), role });
    }
    const people = Object.fromEntries(await Promise.all(DEMO_PEOPLE.map(async (person) => {
      const session = signedIn(person);
      return [person, { ...session, scope: { actorId: await actorId(session.client, businessId), tenantId: businessId, venueId } }] as const;
    }))) as People;
    const packages = await receiveDeliveries(people);
    await putAway(people, packages);
    await serve(people, packages);
    await describeWines(people, packages);
    replaceRunRecord(path, { ...record, state: "complete", businessId, venueId });
    console.log(`demo:restaurant made ${DEMO_RESTAURANT.businessName} (business ${businessId}, venue ${venueId})`);
    console.log(`demo:restaurant sign-ins for ${DEMO_PEOPLE.join(", ")} are in ${path} (mode 0600)`);
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}. The demo is unfinished; clear it with: pnpm demo:restaurant retire`, { cause: error });
  }
}

/** Blocks every sign-in this record made and takes the staff access away. Stock history stays. */
export async function retireDemo(path: string): Promise<void> {
  const record = readDemoRecord(path) as { systemIdentifier: string; people: Login[] };
  const runtime = loadFreshRuntimeEnv();
  const admin = newClient(runtime, runtime.serviceRoleKey).auth.admin;
  if (record.systemIdentifier !== runtime.verification.systemIdentifier) {
    // The stack was rebuilt since: neither the accounts nor the restaurant exist any more.
    rmSync(path, { force: true });
    console.log("demo:restaurant belonged to an earlier local database; its record was removed");
    return;
  }
  const emails = new Set(record.people.map((login) => login.email));
  const accounts: { id: string; banned: boolean }[] = [];
  for (let page = 1; ; page += 1) {
    const { data, error } = await admin.listUsers({ page, perPage: 500 });
    if (error) throw new Error("the demo accounts could not be read; nothing was changed");
    accounts.push(...data.users.filter((user) => user.email && emails.has(user.email))
      .map((user) => ({ id: user.id, banned: Boolean(user.banned_until && Date.parse(user.banned_until) > Date.now()) })));
    if (data.users.length === 0) break;
  }
  assertHttpStillVerified(runtime);
  const owner = await signIn(runtime, record.people[0]).catch(() => null);
  for (const { businessId } of owner ? (await readSetupStatus(owner.client)).owned : []) {
    for (const member of (await readTeam(owner!.client, businessId)).members) {
      if (!member.self) await revokeTeamAccess(owner!.client, { businessId, grantId: member.grantId });
    }
  }
  for (const account of accounts) {
    if (account.banned) continue;
    assertHttpStillVerified(runtime);
    const { error } = await admin.updateUserById(account.id, { ban_duration: "876000h" });
    if (error) throw new Error(`a demo account was not blocked; the record stays at ${path}, run retire again`);
  }
  rmSync(path, { force: true });
  console.log(`demo:restaurant retired: ${accounts.length} sign-in(s) blocked. Its stock history stays in the local database, because no role can delete it.`);
}
