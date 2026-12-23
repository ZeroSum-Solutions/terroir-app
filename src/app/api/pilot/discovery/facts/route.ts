import { wineAdviceContext } from "@/adapters/pilot/wine-advice-context";
import { commitWineAssertion } from "@/adapters/pilot/wine-advice-assert";
import { adviceBody,adviceFailure } from "@/adapters/pilot/wine-advice-http";
import { assertionRequestSchema,sameAdviceScope } from "@/domains/pilot/advice/contract";
import { DISCOVER_CHANGED_MESSAGE } from "@/domains/pilot/advice/limits";
import { NO_STORE,pilotJson } from "@/lib/pilot/scope-context";
export async function POST(request: Request) { try { const c = await wineAdviceContext(request); if(c.kind === "response") return c.response;
  if(!c.canAssertFacts) return pilotJson("Wine-fact assertion access is not assigned.",403);
  const p = assertionRequestSchema.safeParse(await adviceBody(request)); if(!p.success || Date.parse(p.data.command.observedAt) > Date.now()) return Response.json({code:"assertion_invalid",message:"Review the source, observation date, rights and assertion consent."},{status:400,headers:NO_STORE});
  if(!sameAdviceScope(p.data.scope,c.scope)) return pilotJson(DISCOVER_CHANGED_MESSAGE,403);
  const receipt = await commitWineAssertion(c.client,p.data);
  return Response.json({scope:c.scope,canonicalRequest:JSON.stringify(p.data),receipt},{headers:NO_STORE});
} catch(error) { if(error instanceof Error && ["assertion_denied","assertion_rejected"].includes(error.message)) return Response.json({code:error.message},{status:error.message === "assertion_denied" ? 403 : 409,headers:NO_STORE}); return adviceFailure(error); } }
