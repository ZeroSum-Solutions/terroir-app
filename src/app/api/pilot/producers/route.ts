import { PRODUCER_REFUSALS, producerQuerySchema, type ProducerRefusalCode, type ProducerView } from "@/domains/pilot/producers/port";
import { pilotFakesOn } from "@/lib/pilot/fakes";
import { notReady } from "@/lib/pilot/not-ready";
import { openConsumerReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";

/** What signed-out people may read too. */
const OPEN: readonly string[] = ["directory", "page", "wines", "of_wine"] satisfies ProducerView[];

function refusal(code: ProducerRefusalCode): Response {
  return Response.json({ code, message: PRODUCER_REFUSALS[code].message }, { status: PRODUCER_REFUSALS[code].status, headers: NO_STORE });
}

/** Producers: pages, claims and teams. Not connected yet: a development server that serves fakes answers the open views. */
export async function GET(request: Request): Promise<Response> {
  if (!pilotFakesOn()) return notReady();
  const asked = new URL(request.url).searchParams;
  if (!OPEN.includes(asked.get("view") ?? "")) return notReady();
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  const { data: query } = producerQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || new Set(asked.keys()).size !== [...asked.keys()].length) return refusal("PRODUCER_REQUEST_INVALID");
  const { producersDemo } = await import("@/domains/pilot/producers/fake-demo");
  const accountId = reader.member?.accountId ?? null;
  const answer = await (await producersDemo(accountId)).as(accountId).read(query);
  if (!answer.ok) return refusal(answer.refusal);
  // Only the page itself says something about its reader.
  return Response.json({ version: 1, accountId: query.view === "page" ? reader.account?.accountId ?? null : null, view: query.view, body: answer.value }, { headers: NO_STORE });
}

export async function POST(): Promise<Response> {
  return notReady();
}
