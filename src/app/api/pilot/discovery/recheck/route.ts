import { wineAdviceContext } from "@/adapters/pilot/wine-advice-context";
import { readAdviceCandidates } from "@/adapters/pilot/wine-advice-read";
import { adviceBody,adviceFailure } from "@/adapters/pilot/wine-advice-http";
import { recheckRequestSchema, recheckResultSchema,sameAdviceScope,adviceQuery } from "@/domains/pilot/advice/contract";
import { DISCOVER_CHANGED_MESSAGE } from "@/domains/pilot/advice/limits";
import { NO_STORE,pilotJson } from "@/lib/pilot/scope-context";
export async function POST(request: Request) { try { const c = await wineAdviceContext(request); if(c.kind === "response") return c.response;
  const p = recheckRequestSchema.safeParse(await adviceBody(request)); if(!p.success) return pilotJson("Select a valid wine.",400);
  if(!sameAdviceScope(p.data.scope,c.scope)) return pilotJson(DISCOVER_CHANGED_MESSAGE,403);
  const stock = await readAdviceCandidates(c.client,c.scope,p.data.packageId,{withFacts:false}); const selected = stock.find(s => s.packageId === p.data.packageId);
  const available = !!selected && (selected.sealedPackages > 0 || selected.openBottles > 0);
  return Response.json(recheckResultSchema.parse({scope:c.scope,packageId:p.data.packageId,checkedAt:new Date().toISOString(),available,sealedPackages:selected?.sealedPackages ?? 0,openBottles:selected?.openBottles ?? 0,destination:available ? `/pilot/${c.scope.venueId === null ? "collection" : "service"}${adviceQuery(c.scope)}` : null,seller:"unavailable"}),{headers:NO_STORE});
} catch(error) { return adviceFailure(error); } }
