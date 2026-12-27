import { NextResponse } from "next/server";

import { isSameOrigin } from "@/lib/auth/session-http";
import { noteFailure } from "@/lib/observability/note-failure";
import { AGE_RULE, visitorAgeSchema, type AgeStanding } from "@/lib/pilot/age-contract";
import { setAgeCookie } from "@/lib/pilot/age-cookie";
import { ageStanding } from "@/lib/pilot/public-read";
import { pilotBodyResponse, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";

/** Whose yes is there, and how this browser is signed in. It answers a person who has not confirmed their age, as POST does. */
export async function GET(request: Request): Promise<Response> {
  const standing = await ageStanding(request);
  if (standing instanceof Response) return standing;
  const { account, member, confirmedBy } = standing;
  return Response.json({ version: 1, confirmedBy, account: member ? "joined" : account ? "signed_in" : "none" } satisfies AgeStanding, { headers: NO_STORE });
}

/** Keeps a yes in this browser, signed. It asks no one who is signed in, writes no row and changes no account. */
export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return pilotJson("Request not allowed.", 403);
  let answer;
  try {
    answer = visitorAgeSchema.safeParse(await readPilotJson(request, 1024));
  } catch (error) {
    return pilotBodyResponse(error) ?? pilotJson("Check your answer and try again.", 400);
  }
  if (!answer.success) return pilotJson("Check your answer and try again.", 400);
  if (answer.data.ruleVersion !== AGE_RULE.version) return pilotJson("The age rule changed. Reload the page and answer again.", 409);
  const response = NextResponse.json({ version: 1 }, { headers: NO_STORE });
  if (setAgeCookie(response)) return response;
  noteFailure(null, "AGE_CHECK_NOT_CONFIGURED");
  return pilotJson("We can't take your answer right now. Try again in a moment.", 503);
}
