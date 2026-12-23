import { wineAdviceContext } from "@/adapters/pilot/wine-advice-context";
import { readAdviceCandidates } from "@/adapters/pilot/wine-advice-read";
import { createWineAdviceProvider } from "@/adapters/pilot/wine-advice-provider";
import { adviceBody, adviceFailure } from "@/adapters/pilot/wine-advice-http";
import { adviceRequestSchema, sameAdviceScope } from "@/domains/pilot/advice/contract";
import { ADVICE_BODY_BYTES, DISCOVER_CHANGED_MESSAGE } from "@/domains/pilot/advice/limits";
import { evaluateStockAdvice } from "@/domains/pilot/advice/evaluate";
import { NO_STORE,pilotJson } from "@/lib/pilot/scope-context";
export async function POST(request: Request) { try { const c = await wineAdviceContext(request); if(c.kind === "response") return c.response;
  const p = adviceRequestSchema.safeParse(await adviceBody(request,ADVICE_BODY_BYTES)); if(!p.success) return pilotJson("Review the request and explicitly consent to this private-context evaluation.",400);
  if(!sameAdviceScope(p.data.scope,c.scope)) return pilotJson(DISCOVER_CHANGED_MESSAGE,403);
  const stock = await readAdviceCandidates(c.client,c.scope);
  return Response.json(await evaluateStockAdvice(createWineAdviceProvider(),p.data,stock),{headers:NO_STORE});
} catch(error) { return adviceFailure(error); } }
