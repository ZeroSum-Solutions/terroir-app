import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { entityWords, useAssistantEntity, usePublishAssistantEntity, type PublishedEntity, type ScreenEntity } from "./assistant-entity";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const BUSINESS = "10000000-0000-4000-8000-00000000000a";
const VENUE = "20000000-0000-4000-8000-000000000001";
const VENUE_B = "20000000-0000-4000-8000-000000000002";
const BOTTLE = "30000000-0000-4000-8000-000000000001";
const bottle: ScreenEntity = { businessId: BUSINESS, venueId: VENUE, kind: "bottle", id: BOTTLE, label: "Reserve, 2021, Bin A5" };

let root: Root;
let seen: (PublishedEntity | null)[];
function Screen({ entity }: { entity: ScreenEntity | null }) { usePublishAssistantEntity(entity); return null; }
function Reader({ venueId = VENUE, businessId = BUSINESS }: { venueId?: string; businessId?: string }) {
  seen.push(useAssistantEntity({ businessId, venueId }));
  return null;
}
const latest = () => seen.at(-1) ?? null;
const show = (page: React.ReactNode, reader = <Reader />) => act(async () => root.render(<>{reader}{page}</>));
const sessionEvent = (event: Event) => act(async () => { window.dispatchEvent(event); });

beforeEach(() => { seen = []; root = createRoot(document.createElement("div")); });
afterEach(async () => { await act(async () => root.unmount()); });

describe("what the screen has chosen", () => {
  it("is published once however often the screen redraws, and follows the choice", async () => {
    await show(<Screen entity={{ ...bottle }} />);
    expect(latest()).toMatchObject(bottle);
    const first = latest();
    await show(<Screen entity={{ ...bottle }} />);
    expect(latest()).toBe(first);
    await show(<Screen entity={{ ...bottle, id: "30000000-0000-4000-8000-000000000002" }} />);
    expect(latest()?.id).toBe("30000000-0000-4000-8000-000000000002");
    expect(latest()?.choice).not.toBe(first?.choice);
  });

  it("is cleared on deselect and when the screen goes away", async () => {
    await show(<Screen entity={bottle} />);
    await show(<Screen entity={null} />);
    expect(latest()).toBeNull();
    await show(<Screen entity={bottle} />);
    expect(latest()).not.toBeNull();
    await show(null);
    expect(latest()).toBeNull();
  });

  it("is left alone when an earlier screen goes away after a later one published", async () => {
    const count = { ...bottle, kind: "count" as const, id: "40000000-0000-4000-8000-000000000001" };
    await show([<Screen key="a" entity={bottle} />, <Screen key="b" entity={count} />]);
    await show([<Screen key="b" entity={count} />]);
    expect(latest()).toMatchObject(count);
  });

  it("is read only in its own business and venue, whatever case the ids are in", async () => {
    await show(<Screen entity={bottle} />, <Reader venueId={VENUE_B} />);
    expect(latest()).toBeNull();
    await show(<Screen entity={bottle} />, <Reader businessId={VENUE_B} />);
    expect(latest()).toBeNull();
    await show(<Screen entity={bottle} />, <Reader businessId={BUSINESS.toUpperCase()} />);
    expect(latest()).toMatchObject(bottle);
  });

  it("is dropped when the session changes, stays dropped on redraw, and returns with the next choice", async () => {
    await show(<Screen entity={bottle} />);
    await sessionEvent(new Event("terroir:session-changed"));
    expect(latest()).toBeNull();
    await show(<Screen entity={{ ...bottle }} />);
    expect(latest()).toBeNull();
    await show(<Screen key="again" entity={bottle} />);
    expect(latest()).toMatchObject(bottle);
  });

  it("is dropped by a session change even while nothing is reading it", async () => {
    await show(<Screen entity={bottle} />, <></>);
    await sessionEvent(new Event("terroir:session-changed"));
    await show(<Screen entity={bottle} />);
    expect(latest()).toBeNull();
  });

  it("stays when the person only comes back to the tab", async () => {
    await show(<Screen entity={bottle} />);
    await sessionEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } }));
    expect(latest()).toMatchObject(bottle);
  });

  it.each([["id", ""], ["id", "draft-7"], ["businessId", "x"], ["venueId", ""], ["kind", "toString"], ["kind", "person"]])("publishes nothing for an unusable %s %j", async (field, value) => {
    await show(<Screen entity={{ ...bottle, [field]: value } as ScreenEntity} />);
    expect(latest()).toBeNull();
  });

  it("works under StrictMode and renders on the server with nothing chosen", async () => {
    await show(<StrictMode><Screen entity={bottle} /></StrictMode>);
    expect(latest()).toMatchObject(bottle);
    renderToString(<Reader />);
    expect(latest()).toBeNull();
  });
});

describe("the words for what is chosen", () => {
  it("uses the label, and never shows an id", () => {
    expect(entityWords(bottle)).toBe("Reserve, 2021, Bin A5");
    expect(entityWords({ kind: "bottle" })).toBe("This bottle");
    expect(entityWords({ kind: "wine", label: "  " })).toBe("This wine");
    expect(entityWords({ kind: "delivery", label: `Delivery ${BOTTLE.toUpperCase()}` })).toBe("This delivery");
  });
});
