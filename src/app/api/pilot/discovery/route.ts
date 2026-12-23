import { wineAdviceProviderConfigured } from "@/adapters/pilot/wine-advice-provider";
import { wineAdviceContext } from "@/adapters/pilot/wine-advice-context";
import { readAdviceCandidates } from "@/adapters/pilot/wine-advice-read";
import { adviceFailure } from "@/adapters/pilot/wine-advice-http";
import { adviceWorkspaceSchema } from "@/domains/pilot/advice/contract";
import { DISCOVER_TOO_LARGE_MESSAGE,DiscoverTooLargeError } from "@/domains/pilot/advice/limits";
import { NO_STORE } from "@/lib/pilot/scope-context";
export async function GET(request: Request) { try { const c = await wineAdviceContext(request); if (c.kind === "response") return c.response;
  let candidates; try { candidates = await readAdviceCandidates(c.client,c.scope); } catch(error) {
    // Access was checked, so this answer may say whose stock it is. Work held in a tab is shown to nobody else.
    if (error instanceof DiscoverTooLargeError) return Response.json({message:DISCOVER_TOO_LARGE_MESSAGE,scope:c.scope},{status:413,headers:NO_STORE});
    throw error;
  }
  return Response.json(adviceWorkspaceSchema.parse({scope:c.scope,title:c.title,observedAt:new Date().toISOString(),canAssertFacts:c.canAssertFacts,providerStatus:wineAdviceProviderConfigured()?"configured":"not_configured",candidates}),{headers:NO_STORE});
} catch(error) { return adviceFailure(error); } }
