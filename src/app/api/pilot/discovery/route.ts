import { wineAdviceProviderConfigured } from "@/adapters/pilot/wine-advice-provider";
import { wineAdviceContext } from "@/adapters/pilot/wine-advice-context";
import { readAdviceCandidates } from "@/adapters/pilot/wine-advice-read";
import { adviceFailure } from "@/adapters/pilot/wine-advice-http";
import { adviceWorkspaceSchema } from "@/domains/pilot/advice/contract";
import { NO_STORE } from "@/lib/pilot/scope-context";
export async function GET(request: Request) { try { const c = await wineAdviceContext(request); if (c.kind === "response") return c.response;
  const candidates = await readAdviceCandidates(c.client,c.scope);
  return Response.json(adviceWorkspaceSchema.parse({scope:c.scope,title:c.title,observedAt:new Date().toISOString(),canAssertFacts:c.canAssertFacts,providerStatus:wineAdviceProviderConfigured()?"configured":"not_configured",candidates}),{headers:NO_STORE});
} catch(error) { return adviceFailure(error); } }
