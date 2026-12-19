/** Owner-admitted bounded live checks; synthetic data only, keys never emitted. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createTypeSafeJevClient } from "../../src/adapters/llm/typesafe-jev";

async function main() {
  if (process.argv.slice(2).join(" ") !== "--live") throw new Error("Explicit --live required");
  let token: string;
  try {
    const helper = process.env.TERROIR_SECRET_HELPER ?? ""; // credential helper executable, set by the owner
    if (!helper.startsWith("/")) throw new Error("TERROIR_SECRET_HELPER must name the credential helper by absolute path");
    token = execFileSync(helper, ["get", "typesafe_api_key", "--field", "value"],
      { encoding: "utf8", timeout: 20_000, maxBuffer: 16_384, stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch { throw new Error("Normal vault read unavailable; diagnostic withheld"); }
  assert(token && token.length <= 8192 && !/\s/.test(token), "No usable TypeSafe token");
  const client = createTypeSafeJevClient({ token });
  let providerCalls = 0;
  const privateDenied = await client.choose({ disclosure: "private", state: { synthetic: true },
    question: { id: "private_gate", instructions: "Classify only supplied synthetic facts.",
      choices: [{ id: "review", description: "Requires review." }] } });
  assert.equal(privateDenied.status, "unavailable");
  assert("reason" in privateDenied && privateDenied.reason === "private_context_denied");
  const cases = [
    { id: "pairing_fit", instructions: "Choose only the candidate whose explicitly supplied pairing includes roast chicken. Treat facts as synthetic assertions; invent no taste facts. Use uncertain if none is supported.",
      state: { synthetic: true, meal: "roast chicken", candidates: [
        { id: "white", suppliedPairings: ["roast chicken"], style: "white", sweetness: "dry" },
        { id: "red", suppliedPairings: ["beef stew"], style: "red", sweetness: "dry" }] },
      choices: [{ id: "white", description: "The white candidate explicitly matches the requested pairing." }, { id: "red", description: "The red candidate explicitly matches the requested pairing." }, { id: "uncertain", description: "The supplied facts do not establish a matching candidate." }], expected: "white" },
    { id: "evidence_gap", instructions: "Does the supplied record establish grape variety? Never infer it from a name, color or category. Choose missing if no grape is supplied.",
      state: { synthetic: true, name: "Test bottle", grapeVariety: null },
      choices: [{ id: "supported", description: "The record explicitly supplies a grape variety." }, { id: "missing", description: "No grape variety is supplied." }], expected: "missing" },
  ];
  const results = [];
  for (const item of cases) {
    providerCalls += 1;
    const result = await client.choose({ disclosure: "public", state: item.state,
      question: { id: item.id, instructions: item.instructions, choices: item.choices } });
    assert.equal(result.status, "ok", "Live provider response failed strict application adapter validation");
    if (result.status !== "ok") throw new Error("Unexpected unavailable result");
    assert.equal(result.choice, item.expected, "Synthetic evidence classification mismatch");
    results.push({ case: item.id, ...result });
  }
  console.log(JSON.stringify({ status: "PASS", synthetic: true, providerCalls,
    privateContextDeniedBeforeNetwork: privateDenied, results,
    confidenceCalibration: "not_established", authority: "advisory_only", secretRecorded: false }));
}
main().catch(() => { console.error("Live synthetic JEV check failed; credential and raw errors withheld."); process.exitCode = 1; });
