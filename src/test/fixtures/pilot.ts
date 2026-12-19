import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import {
  CANDIDATE,
  assertCandidateApiUrl,
  assertCandidateConfig,
  assertCandidateDbUrl,
  assertNoRuntimeDotenv,
} from "../../../scripts/local/candidate-target.mjs";
import type { Database } from "@/types/database";
import { assertLiveDbTargetIsLocal } from "../live-db-target";

const MANIFEST = resolve(process.cwd(),
  "docs/plans/2026-09-06-overnight-session/runs/20260906T074933Z/resource-manifest.json");
const NETWORK = "terroir-rebuild-local-loopback";

export type PilotActorName =
  | "a1" | "a1Cost" | "a2" | "b1" | "revoked" | "legacyOnly" | "noCatalog";

type Actor = { id: string; email: string; password: string };
type RuntimeKey = "API_URL" | "DB_URL" | "PUBLISHABLE_KEY" | "SERVICE_ROLE_KEY";
type RuntimeStatus = Partial<Record<RuntimeKey, unknown>>;
type Inspect = {
  Id?: string;
  Name?: string;
  Config?: { Labels?: Record<string, string> };
  State?: { Running?: boolean };
  NetworkSettings?: {
    Networks?: Record<string, { NetworkID?: string }>;
    Ports?: Record<string, Array<{ HostIp: string; HostPort: string }> | null>;
  };
};
type Manifest = {
  branch: string;
  candidate: { project: string;
    network: { id: string; name: string; host_binding_ipv4: string };
    published_ports: Record<string, string>;
    containers: Array<{ id: string; name: string }> };
};
export type PilotFixture = {
  runId: string;
  actors: Record<PilotActorName, Actor>;
  ids: { businesses: { a: string; b: string };
    venues: { a1: string; a2: string; b1: string };
    unapprovedPackage: string; withdrawnApproval: string };
  retainedCounts: { users: number; legacyMemberships: number;
    legacyRestaurants: number; legacyReasonCodes: number };
  createAnonymousClient(): SupabaseClient<Database>;
  createJwtClient(actor: PilotActorName):
    Promise<{ client: SupabaseClient<Database>; accessToken: string }>;
  revoke(actor: "revoked"): Promise<void>;
};
function commandJson<T>(command: string, args: string[]): T {
  try {
    const output = execFileSync(command, args, {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 120_000, killSignal: "SIGKILL",
    });
    return JSON.parse(output) as T;
  } catch {
    throw new Error(`Candidate ${command} inspection failed; output redacted.`);
  }
}
function assertBindings(
  inspected: Inspect,
  containerId: string,
  manifest: Manifest,
): void {
  if (
    inspected.Id !== containerId ||
    inspected.Config?.Labels?.["com.supabase.cli.project"] !==
      CANDIDATE.project ||
    !inspected.State?.Running ||
    inspected.NetworkSettings?.Networks?.[NETWORK]?.NetworkID !==
      manifest.candidate.network.id
  ) {
    throw new Error("Candidate container identity or network is unverified.");
  }
  for (const bindings of Object.values(
    inspected.NetworkSettings?.Ports ?? {},
  )) {
    if (
      bindings?.some(
        ({ HostIp }) => HostIp !== "127.0.0.1" && HostIp !== "::1",
      )
    ) {
      throw new Error("Candidate container has a non-loopback binding.");
    }
  }
}
function loadRuntime(): { publishableKey: string; serviceRoleKey: string } {
  assertLiveDbTargetIsLocal(CANDIDATE.api);
  assertCandidateConfig();
  assertNoRuntimeDotenv();
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest;
  if (
    manifest.branch !== "rebuild/overnight-receiving-20260906T074933Z" ||
    manifest.candidate.project !== CANDIDATE.project ||
    manifest.candidate.network.name !== NETWORK ||
    manifest.candidate.network.host_binding_ipv4 !== "127.0.0.1" ||
    manifest.candidate.published_ports.api !== "127.0.0.1:58321" ||
    manifest.candidate.published_ports.sql !== "127.0.0.1:58322"
  ) {
    throw new Error("Candidate resource manifest does not match Q/O3.");
  }
  const network = commandJson<Array<{ Id?: string; Driver?: string;
    Options?: Record<string, string> }>>(
    "docker", ["network", "inspect", NETWORK],
  )[0];
  if (
    network?.Id !== manifest.candidate.network.id ||
    network.Driver !== "bridge" ||
    network.Options?.["com.docker.network.bridge.host_binding_ipv4"] !==
      "127.0.0.1"
  ) {
    throw new Error("Candidate Docker network is unverified.");
  }
  for (const container of manifest.candidate.containers) {
    const inspected = commandJson<Inspect[]>("docker", [
      "inspect",
      container.id,
    ])[0];
    if (inspected?.Name !== `/${container.name}`) {
      throw new Error("Candidate manifest container name is unverified.");
    }
    assertBindings(inspected, container.id, manifest);
  }
  const db = commandJson<Inspect[]>("docker", [
    "inspect",
    `supabase_db_${CANDIDATE.project}`,
  ])[0];
  const kong = commandJson<Inspect[]>("docker", [
    "inspect",
    CANDIDATE.kong,
  ])[0];
  const dbBindings = db?.NetworkSettings?.Ports?.["5432/tcp"];
  const apiBindings = kong?.NetworkSettings?.Ports?.["8000/tcp"];
  if (
    !dbBindings?.length ||
    !apiBindings?.length ||
    dbBindings.some(
      ({ HostIp, HostPort }) =>
        !["127.0.0.1", "::1"].includes(HostIp) || HostPort !== "58322",
    ) ||
    apiBindings.some(
      ({ HostIp, HostPort }) =>
        !["127.0.0.1", "::1"].includes(HostIp) || HostPort !== "58321",
    )
  ) {
    throw new Error("Candidate API or SQL binding is unverified.");
  }
  const status = commandJson<RuntimeStatus>("supabase", [
    "status",
    "-o",
    "json",
  ]);
  if (
    typeof status.API_URL !== "string" ||
    typeof status.DB_URL !== "string" ||
    typeof status.PUBLISHABLE_KEY !== "string" ||
    !status.PUBLISHABLE_KEY ||
    typeof status.SERVICE_ROLE_KEY !== "string" ||
    !status.SERVICE_ROLE_KEY
  ) {
    throw new Error("Candidate runtime status is incomplete; output redacted.");
  }
  assertCandidateApiUrl(status.API_URL);
  assertCandidateDbUrl(status.DB_URL);
  return {
    publishableKey: status.PUBLISHABLE_KEY,
    serviceRoleKey: status.SERVICE_ROLE_KEY,
  };
}

async function insertOrThrow<T>(
  promise: PromiseLike<{ data: T | null; error: { code?: string } | null }>,
  label: string,
): Promise<T> {
  const { data, error } = await promise;
  if (error || !data) {
    throw new Error(`Pilot fixture ${label} failed (${error?.code ?? "no-data"}).`);
  }
  return data;
}
export async function createPilotFixture(): Promise<PilotFixture> {
  const runtime = loadRuntime();
  const admin = createClient<Database>(
    CANDIDATE.api,
    runtime.serviceRoleKey,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const publishableKey = runtime.publishableKey;
  const runId = `${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`;
  const names: PilotActorName[] = [
    "a1",
    "a1Cost",
    "a2",
    "b1",
    "revoked",
    "legacyOnly",
    "noCatalog",
  ];
  const actors = {} as Record<PilotActorName, Actor>;
  for (const name of names) {
    const email = `pilot-${runId}-${name.toLowerCase()}@example.test`;
    const password = `Terroir1-${randomBytes(24).toString("base64url")}!`;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { restaurant_name: `Pilot ${runId} ${name}` },
    });
    if (error || !data.user) {
      throw new Error("Pilot fixture Auth creation failed; details redacted.");
    }
    actors[name] = { id: data.user.id, email, password };
  }
  const groupId = randomUUID();
  const businesses = { a: randomUUID(), b: randomUUID() };
  const venues = { a1: randomUUID(), a2: randomUUID(), b1: randomUUID() };
  const producerId = randomUUID();
  const wineId = randomUUID();
  const releases = {
    unknown: randomUUID(),
    nv: randomUUID(),
    year: randomUUID(),
  };
  const packages = {
    unknown750: randomUUID(),
    nv750: randomUUID(),
    year375: randomUUID(),
    year750: randomUUID(),
    year1500: randomUUID(),
    unapproved: randomUUID(),
    withdrawn: randomUUID(),
  };
  const prefix = `q-${runId}`;
  const id = () => randomUUID();

  await insertOrThrow(
    admin.from("pilot_groups").insert({ id: groupId, name: `Q Group ${runId}` }).select(),
    "group",
  );
  await insertOrThrow(
    admin.from("pilot_businesses").insert([
      { id: businesses.a, group_id: groupId, name: `Q Business A ${runId}` },
      { id: businesses.b, group_id: groupId, name: `Q Business B ${runId}` },
    ]).select(),
    "businesses",
  );
  await insertOrThrow(
    admin.from("pilot_venues").insert([
      { id: venues.a1, business_id: businesses.a, name: `Q Venue A1 ${runId}` },
      { id: venues.a2, business_id: businesses.a, name: `Q Venue A2 ${runId}` },
      { id: venues.b1, business_id: businesses.b, name: `Q Venue B1 ${runId}` },
    ]).select(),
    "venues",
  );
  await insertOrThrow(
    admin.from("pilot_actor_grants").insert([
      { id: id(), user_id: actors.a1.id, business_id: businesses.a, venue_id: venues.a1, role: "staff", can_view_catalog: true, view_cost: false, granted_by: actors.a1Cost.id },
      { id: id(), user_id: actors.a1Cost.id, business_id: businesses.a, venue_id: venues.a1, role: "owner", can_view_catalog: true, view_cost: true, granted_by: actors.a1Cost.id },
      { id: id(), user_id: actors.a2.id, business_id: businesses.a, venue_id: venues.a2, role: "staff", can_view_catalog: true, view_cost: false, granted_by: actors.a1Cost.id },
      { id: id(), user_id: actors.b1.id, business_id: businesses.b, venue_id: venues.b1, role: "owner", can_view_catalog: true, view_cost: true, granted_by: actors.b1.id },
      { id: id(), user_id: actors.revoked.id, business_id: businesses.a, venue_id: venues.a1, role: "owner", can_view_catalog: true, view_cost: true, granted_by: actors.a1Cost.id },
      { id: id(), user_id: actors.noCatalog.id, business_id: businesses.a, venue_id: venues.a1, role: "staff", can_view_catalog: false, view_cost: true, granted_by: actors.a1Cost.id },
    ]).select(),
    "grants",
  );
  await insertOrThrow(
    admin.from("pilot_producers").insert({ id: producerId, canonical_key: `${prefix}/producer`, source_system: "q-synthetic", source_id: `${prefix}/producer`, name: `Q Producer ${runId}`, country_code: "FR" }).select(),
    "producer",
  );
  await insertOrThrow(
    admin.from("pilot_wines").insert({ id: wineId, producer_id: producerId, canonical_key: `${prefix}/wine`, source_system: "q-synthetic", source_id: `${prefix}/wine`, name: `Q Wine ${runId}` }).select(),
    "wine",
  );
  await insertOrThrow(
    admin.from("pilot_releases").insert([
      { id: releases.unknown, wine_id: wineId, canonical_key: `${prefix}/unknown`, source_system: "q-synthetic", source_id: `${prefix}/unknown`, vintage_kind: "unknown" },
      { id: releases.nv, wine_id: wineId, canonical_key: `${prefix}/nv`, source_system: "q-synthetic", source_id: `${prefix}/nv`, vintage_kind: "non_vintage" },
      { id: releases.year, wine_id: wineId, canonical_key: `${prefix}/2019`, source_system: "q-synthetic", source_id: `${prefix}/2019`, vintage_kind: "year", vintage_year: 2019 },
    ]).select(),
    "releases",
  );
  await insertOrThrow(
    admin.from("pilot_packages").insert([
      [packages.unknown750, releases.unknown, "unknown-750", 750],
      [packages.nv750, releases.nv, "nv-750", 750],
      [packages.year375, releases.year, "2019-375", 375],
      [packages.year750, releases.year, "2019-750", 750],
      [packages.year1500, releases.year, "2019-1500", 1500],
      [packages.unapproved, releases.year, "2019-500-unapproved", 500],
      [packages.withdrawn, releases.year, "2019-620-withdrawn", 620],
    ].map(([packageId, releaseId, suffix, volume]) => ({
      id: packageId as string,
      release_id: releaseId as string,
      canonical_key: `${prefix}/${suffix}`,
      source_system: "q-synthetic",
      source_id: `${prefix}/${suffix}`,
      package_kind: "bottle",
      volume_ml: volume as number,
    }))).select(),
    "packages",
  );

  const a1Packages = [packages.unknown750, packages.nv750, packages.year375, packages.year750, packages.year1500];
  const approvedAt = new Date().toISOString();
  const withdrawnAt = new Date(Date.parse(approvedAt) + 1_000).toISOString();
  const a1Approvals = a1Packages.map((packageId) => ({
    id: id(), package_id: packageId, business_id: businesses.a, venue_id: venues.a1,
    source_system: "q-synthetic", source_ref: `${prefix}/a1/${packageId}`,
    approved_by: actors.a1Cost.id, approved_at: approvedAt,
  }));
  const costApprovalId = a1Approvals[3].id;
  const withdrawnApproval = id();
  await insertOrThrow(
    admin.from("pilot_catalog_approvals").insert([
      ...a1Approvals,
      { id: id(), package_id: packages.nv750, business_id: businesses.a, venue_id: venues.a2, source_system: "q-synthetic", source_ref: `${prefix}/a2`, approved_by: actors.a1Cost.id, approved_at: approvedAt },
      { id: id(), package_id: packages.year750, business_id: businesses.b, venue_id: venues.b1, source_system: "q-synthetic", source_ref: `${prefix}/b1`, approved_by: actors.b1.id, approved_at: approvedAt },
      { id: withdrawnApproval, package_id: packages.withdrawn, business_id: businesses.a, venue_id: venues.a1, source_system: "q-synthetic", source_ref: `${prefix}/withdrawn`, approved_by: actors.a1Cost.id, approved_at: approvedAt, withdrawn_at: withdrawnAt, withdrawn_by: actors.a1Cost.id },
    ]).select(),
    "approvals",
  );
  await insertOrThrow(
    admin.from("pilot_approval_costs").insert({ approval_id: costApprovalId, cost_minor: 4250, currency: "USD", recorded_by: actors.a1Cost.id }).select(),
    "cost",
  );

  const memberships = await insertOrThrow(
    admin.from("memberships").select("restaurant_id").in("user_id", names.map((name) => actors[name].id)),
    "legacy memberships",
  );
  const restaurantIds = [...new Set(memberships.map((row) => row.restaurant_id))];
  const reasonCodes = await insertOrThrow(
    admin.from("reason_codes").select("id").in("restaurant_id", restaurantIds),
    "legacy reason codes",
  );

  return {
    runId,
    actors,
    ids: { businesses, venues, unapprovedPackage: packages.unapproved, withdrawnApproval },
    retainedCounts: {
      users: names.length,
      legacyMemberships: memberships.length,
      legacyRestaurants: restaurantIds.length,
      legacyReasonCodes: reasonCodes.length,
    },
    createAnonymousClient() {
      return createClient<Database>(CANDIDATE.api, publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    },
    async createJwtClient(actorName) {
      const actor = actors[actorName];
      const loginClient = createClient<Database>(CANDIDATE.api, publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await loginClient.auth.signInWithPassword({
        email: actor.email,
        password: actor.password,
      });
      if (error || !data.session?.access_token || data.user.id !== actor.id) {
        throw new Error("Pilot fixture password sign-in failed.");
      }
      const accessToken = data.session.access_token;
      const verified = await loginClient.auth.getUser(accessToken);
      if (verified.error || verified.data.user.id !== actor.id) {
        throw new Error("Pilot fixture Auth actor verification failed.");
      }
      return {
        accessToken,
        client: createClient<Database>(CANDIDATE.api, publishableKey, {
          auth: { persistSession: false, autoRefreshToken: false },
          global: { headers: { Authorization: `Bearer ${accessToken}` } },
        }),
      };
    },
    async revoke(actorName) {
      const actor = actors[actorName];
      const { error } = await admin
        .from("pilot_actor_grants")
        .update({
          revoked_at: new Date().toISOString(),
          revoked_by: actors.a1Cost.id,
        })
        .eq("user_id", actor.id)
        .is("revoked_at", null);
      if (error) throw new Error("Pilot fixture revocation failed.");
    },
  };
}
