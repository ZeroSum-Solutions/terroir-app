import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS, producerViewAnswerSchema, type ProducerView } from "@/domains/pilot/producers/port";
import { GET, POST } from "./route";

const { fakesOn, openConsumerReader } = vi.hoisted(() => ({ fakesOn: vi.fn(), openConsumerReader: vi.fn() }));
vi.mock("@/lib/pilot/fakes", () => ({ pilotFakesOn: fakesOn }));
vi.mock("@/lib/pilot/public-read", () => ({ openConsumerReader }));

const me = "11111111-1111-4111-8111-111111111111";
const reader = (accountId: string | null, joined = accountId !== null) => {
  const account = accountId === null ? null : { accountId, read: vi.fn() };
  return { account, member: joined ? account : null, readPublic: vi.fn() };
};
const ask = (query: string) => GET(new Request(`http://localhost/api/pilot/producers?${query}`));
async function read<V extends ProducerView>(view: V, query = "") {
  const response = await ask(`view=${view}${query}`);
  expect([response.status, response.headers.get("cache-control")]).toEqual([200, "no-store"]);
  return producerViewAnswerSchema(view).parse(await response.json());
}

beforeEach(() => { fakesOn.mockReturnValue(true); openConsumerReader.mockResolvedValue(reader(null)); });
afterEach(() => { vi.resetAllMocks(); });

describe("the producers route", () => {
  it("is not ready anywhere but on a development server that serves fakes, and takes no command there either", async () => {
    expect((await POST()).status).toBe(503);
    fakesOn.mockReturnValue(false);
    const answer = await ask("view=directory");
    expect([answer.status, await answer.json()]).toEqual([503, expect.objectContaining({ code: "not_ready" })]);
    expect(openConsumerReader).not.toHaveBeenCalled();
  });

  it("answers the four views that are for everyone, and none of a person's own", async () => {
    const { accountId, body } = await read("directory", "&name=bodega");
    expect([accountId, body.rows.map(({ name, claimed }) => [name, claimed])]).toEqual([null, [["Bodega Ejemplo", true]]]);
    const { pageId } = body.rows[0];
    expect((await read("page", `&id=${pageId}`)).body).toMatchObject({ page: { region: "Valle de Muestra" }, me: null });
    const wines = (await read("wines", `&id=${pageId}`)).body.rows;
    expect(wines.map(({ name }) => name)).toEqual(["Blanco de Prueba", "Tinto de Prueba"]);
    expect((await read("of_wine", `&id=${wines[0].wineId}`)).body.pages).toMatchObject([{ pageId }]);
    openConsumerReader.mockClear();
    for (const query of ["view=mine", "view=my_claims", `view=team&id=${pageId}`, `view=history&id=${pageId}`, "view=claims&state=waiting", "view=toString", ""]) expect((await ask(query)).status, query).toBe(503);
    expect(openConsumerReader).not.toHaveBeenCalled();
  });

  it("tells a member what the page is to them, and an account that hasn't joined only whose answer it is", async () => {
    const { pageId } = (await read("directory")).body.rows[0];
    openConsumerReader.mockResolvedValue(reader(me));
    for (let i = 0; i < 2; i += 1) expect(await read("page", `&id=${pageId}`)).toMatchObject({ accountId: me, body: { me: { role: null, hiddenFor: null } } });
    expect((await read("directory")).accountId).toBeNull();
    openConsumerReader.mockResolvedValue(reader(me, false));
    expect(await read("page", `&id=${pageId}`)).toMatchObject({ accountId: me, body: { me: null } });
  });

  it("hands on what stops a reader, and refuses a query that doesn't fit", async () => {
    openConsumerReader.mockResolvedValueOnce(Response.json({ code: "age_needed", message: "Confirm." }, { status: 403 }));
    expect((await ask("view=directory")).status).toBe(403);
    const missing = await ask(`view=page&id=${me}`);
    expect([missing.status, await missing.json()]).toEqual([404, { code: "PRODUCER_NOT_FOUND", message: PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message }]);
    for (const query of ["view=page", "view=page&id=x", `view=directory&id=${me}`, "view=directory&name=a&name=b", "view=directory&after=x"]) {
      expect((await ask(query)).status, query).toBe(400);
    }
  });
});
