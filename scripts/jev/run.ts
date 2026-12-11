import { execFileSync } from "node:child_process";
import { openSync, readSync, closeSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { createTypeSafeJevClient, TYPESAFE_JEV_MODEL } from "../../src/adapters/llm/typesafe-jev";
import { evaluateWineDecision } from "../../src/domains/wine-decisions/decision";
import { assessEngineeringEvidence, type EngineeringEvidence } from "../../src/domains/wine-decisions/engineering";

function resolveToken(): string | undefined {
  const environmentToken = process.env.TYPESAFE_API_KEY?.trim();
  if (environmentToken) return environmentToken;
  const entry = process.env.JEV_VAULT_ENTRY ?? "typesafe_api_key";
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(entry)) return undefined;
  try {
    return execFileSync("zsvault", ["get", entry], {
      encoding: "utf8", timeout: 15_000, maxBuffer: 16_384, stdio: ["ignore", "pipe", "pipe"],
    }).trim() || undefined;
  } catch { return undefined; }
}

function readEvidence(path: string): EngineeringEvidence {
  const file = openSync(path, "r");
  try {
    const bytes = Buffer.alloc(16_385);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(file, bytes, length, bytes.length - length, null);
      if (read === 0) break;
      length += read;
    }
    if (length > 16_384) throw new Error("input_too_large");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length))) as EngineeringEvidence;
  } finally { closeSync(file); }
}

async function main() {
  const args = process.argv.slice(2);
  if (!(args.length === 1 && args[0] === "--smoke") &&
      !(args[0] === "--engineering" && args.length >= 2 && args.length <= 3 && (args.length === 2 || args[2] === "--allow-private-context"))) {
    console.error("usage: tsx scripts/jev/run.ts --smoke | --engineering evidence.json [--allow-private-context]");
    process.exitCode = 2; return;
  }
  const token = resolveToken();
  const client = createTypeSafeJevClient({ token });
  const startedAt = performance.now();
  if (args[0] === "--smoke") {
    // Public synthetic evidence only; no project/user/catalog data or code is uploaded.
    const result = await evaluateWineDecision(client, {
      task: "wine_classification", disclosure: "public", query: "Choose the explicit wine style.",
      evidence: [{ key: "style", value: "This synthetic wine is a dry red wine.", sourceId: "public_synthetic_smoke_v1" }],
      candidates: [{ id: "red", description: "Dry red wine." }, { id: "white", description: "White wine." }],
    });
    console.log(JSON.stringify({ mode: "public_synthetic_smoke", model: TYPESAFE_JEV_MODEL, elapsedMs: Math.round(performance.now() - startedAt), result }, null, 2));
    if (result.status !== "recommendation" || result.candidateId !== "red") process.exitCode = 1;
    return;
  }
  let evidence: EngineeringEvidence;
  try { evidence = readEvidence(args[1]); }
  catch { console.error(JSON.stringify({ status: "invalid", reason: "unreadable_or_invalid_evidence" })); process.exitCode = 2; return; }
  const assessment = await assessEngineeringEvidence(client, evidence, { allowPrivateContext: args[2] === "--allow-private-context" });
  console.log(JSON.stringify(assessment, null, 2));
  // Advisory uncertainty/contradiction also stops this convenience harness; it never approves shipping.
  if (assessment.status !== "checks_passed" || assessment.advisory?.status !== "recommendation" || assessment.advisory.candidateId !== "consistent") process.exitCode = 1;
}

void main().catch(() => {
  console.error(JSON.stringify({ status: "unavailable", reason: "execution_failed" }));
  process.exitCode = 1;
});
