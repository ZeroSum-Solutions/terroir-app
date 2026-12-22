// The two steps of `pnpm demo:restaurant` (see ./demo-restaurant.mjs). Every client here
// comes from the live fixture's guardedOps, so each write is checked like a live suite's.
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";

import type { SupabaseClient } from "@supabase/supabase-js";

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
import { guardedOps, type GuardedOps, type PilotFreshDeps } from "../../src/test/fixtures/pilot-fresh-guarded";
import { removePilotFreshWitnesses } from "../../src/test/fixtures/pilot-fresh-witnesses";

import { replaceRunRecord, writeExclusive } from "./agent-viewer-files.mjs";
import { DEMO_DELIVERIES, DEMO_PEOPLE, DEMO_RESTAURANT, DEMO_SERVICE, DEMO_STAFF, DEMO_WINES, type DemoPerson } from "./demo-restaurant-data";
import { DEMO_KIND, demoEmail, readDemoRecord, recordDemoWitness } from "./demo-restaurant-files.mjs";

type Login = { person: DemoPerson; email: string; password: string };
type Person = { client: SupabaseClient; userId: string; scope: { actorId: string; tenantId: string; venueId: string } };
type People = Record<DemoPerson, Person>;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Each witness token is in the record before its witness is written. */
const demoOps = (path: string, deps: PilotFreshDeps) => guardedOps({ ...deps, onWitness: (token) => recordDemoWitness(path, token) });

async function signIn(ops: GuardedOps, login: Login): Promise<{ client: SupabaseClient; userId: string }> {
  const client = ops.anon();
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

async function build(path: string, run: string, logins: Login[], ops: GuardedOps): Promise<void> {
  const sessions = await ops.withWitness(async () => {
    for (const login of logins) {
      const { error } = await ops.admin().createUser({ email: login.email, password: login.password, email_confirm: true });
      if (error) throw new Error(`the demo ${login.person} account was not made`);
    }
    const opened: Awaited<ReturnType<typeof signIn>>[] = [];
    for (const login of logins) opened.push(await signIn(ops, login));
    return opened;
  });
  const signedIn = (person: DemoPerson) => sessions[DEMO_PEOPLE.indexOf(person)];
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
  replaceRunRecord(path, { ...readDemoRecord(path), state: "complete", businessId, venueId });
  console.log(`demo:restaurant made ${DEMO_RESTAURANT.businessName} (business ${businessId}, venue ${venueId})`);
  console.log(`demo:restaurant sign-ins for ${DEMO_PEOPLE.join(", ")} are in ${path} (mode 0600)`);
}

/** A run that fails part way is retired at once; its record stays only if that fails too. */
export async function provisionDemo(path: string, deps: PilotFreshDeps = {}): Promise<void> {
  const ops = demoOps(path, deps);
  const run = randomBytes(6).toString("hex");
  const logins: Login[] = DEMO_PEOPLE.map((person) => ({ person, email: demoEmail(person, run), password: randomBytes(18).toString("base64url") }));
  writeExclusive(path, { kind: DEMO_KIND, state: "pending", run, systemIdentifier: ops.runtime.verification.systemIdentifier, people: logins, witnesses: [] });
  try {
    await build(path, run, logins, ops);
  } catch (error) {
    const reason = message(ops.takeRefusal() ?? error);
    try {
      await retireDemo(path, deps);
    } catch (retire) {
      throw new Error(`${reason}. The unfinished demo could not be cleared (${message(retire)}); run: pnpm demo:restaurant retire`, { cause: error });
    }
    throw new Error(`${reason}. The unfinished demo was retired, so none of its sign-ins work`, { cause: error });
  }
}

/**
 * Takes the staff access away, then blocks every sign-in this record made. Stock history
 * stays. The owner is blocked last and only after the access is gone, so a retire that
 * stops anywhere can be run again from the same record.
 */
export async function retireDemo(path: string, deps: PilotFreshDeps = {}): Promise<void> {
  const record = readDemoRecord(path) as { systemIdentifier: string; people: Login[] };
  const ops = demoOps(path, deps);
  if (record.systemIdentifier !== ops.runtime.verification.systemIdentifier) {
    // The stack was rebuilt since: neither the accounts nor the restaurant exist any more.
    rmSync(path, { force: true });
    console.log("demo:restaurant belonged to an earlier local database; its record was removed");
    return;
  }
  // Read under a witness: an Auth server on another database would return no accounts, and
  // the record of the ones still open here would be removed.
  const accounts = await ops.withWitness(() => demoAccounts(ops, record.people));
  const ownerLogin = record.people[0];
  if (accounts.some((account) => account.email === ownerLogin.email && !account.banned)) {
    const { client } = await signIn(ops, ownerLogin).catch((error) => {
      throw new Error(`${message(ops.takeRefusal() ?? error)}, so the staff access was not taken away; nothing was changed`);
    });
    for (const { businessId } of (await readSetupStatus(client)).owned) {
      for (const member of (await readTeam(client, businessId)).members) {
        if (!member.self) await revokeTeamAccess(client, { businessId, grantId: member.grantId });
      }
    }
  }
  const open = accounts.filter((account) => !account.banned).sort((a, b) => Number(a.email === ownerLogin.email) - Number(b.email === ownerLogin.email));
  if (open.length > 0) await ops.withWitness(async () => {
    for (const account of open) {
      const { error } = await ops.admin().updateUserById(account.id, { ban_duration: "876000h" });
      if (error) throw new Error(`${message(ops.takeRefusal() ?? new Error("a demo account was not blocked"))}; the record stays at ${path}, run retire again`);
    }
  });
  await removePilotFreshWitnesses((readDemoRecord(path) as { witnesses: string[] }).witnesses, deps);
  rmSync(path, { force: true });
  console.log(`demo:restaurant retired: ${accounts.length} sign-in(s) blocked. Its stock history stays in the local database, because no role can delete it.`);
}

/** The accounts of this record that Auth holds, and whether each is blocked already. */
async function demoAccounts(ops: GuardedOps, people: Login[]): Promise<{ id: string; email: string; banned: boolean }[]> {
  const emails = new Set(people.map((login) => login.email));
  const accounts: { id: string; email: string; banned: boolean }[] = [];
  for (let page = 1; ; page += 1) {
    const { data, error } = await ops.admin().listUsers({ page, perPage: 500 });
    if (error) throw new Error("the demo accounts could not be read; nothing was changed");
    for (const user of data.users) {
      if (user.email && emails.has(user.email)) accounts.push({ id: user.id, email: user.email, banned: Boolean(user.banned_until && Date.parse(user.banned_until) > Date.now()) });
    }
    if (data.users.length === 0) return accounts;
  }
}
