import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { cleanup, mount } from "@/test/render";

import { entry } from "../bottles/entry";
import { BottleRow } from "./collection-view";
import { GoneLink } from "./history-link";

vi.mock("../bottles/entry", () => ({ entry: { path: "/pilot/collection", label: "Bottles", ready: true, also: ["/pilot/bottles"] } }));
vi.mock("../market/entry", () => ({ entry: { path: "/pilot/market", label: "Market", ready: false } }));

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const bottle: CollectionWorkspace["bottles"][number] = {
  id: id(5), lotId: id(6), stateVersion: 0, locationId: id(4), status: "sealed", remainingMl: 750,
  identity: { package_id: id(7), wine_id: id(8), producer_name: "Casa Verde", wine_name: "Tinto", vintage_kind: "year", vintage_year: 2016, volume_ml: 750 },
};
const data: CollectionWorkspace = { actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, tenantName: "Private", bottles: [bottle], locations: [], identities: [], photos: [] };
const page = `/pilot/bottles?id=${bottle.id}&tenantId=${data.scope.tenantId}`;
const show = (locked = false, selected = false) =>
  mount(<BottleRow bottle={bottle} data={data} place="Hall" tail="05" locked={locked} selected={selected} onChoose={() => {}} />);
const links = () => [...document.querySelectorAll("a")];

beforeEach(() => { entry.ready = true; });
afterEach(cleanup);

describe("the way from the collection to where its bottles have been", () => {
  it("isn't there before the history works", async () => {
    entry.ready = false;
    await show();
    await mount(<GoneLink tenantId={data.scope.tenantId} />);
    expect(links()).toEqual([]);
  });

  it.each([[false, false], [true, false], [false, true]])("is on every bottle, also while a change waits or the bottle is chosen (%s, %s)", async (locked, selected) => {
    await show(locked, selected);
    expect(links().map((one) => [one.getAttribute("href"), one.textContent, one.getAttribute("aria-label")])).toEqual([
      [page, "Where it has been", "Where it has been, Casa Verde, Tinto, 2016, 750 ml, Hall, 05"],
    ]);
  });

  it("asks before it leaves, because the page can hold a photo or a change that isn't saved", async () => {
    await mount(<><BottleRow bottle={bottle} data={data} place="Hall" tail="05" locked={false} selected={false} onChoose={() => {}} /><GoneLink tenantId={data.scope.tenantId} /></>);
    expect(links().at(-1)?.textContent).toBe("Bottles that left");
    let [asked, stayed]: [string[], boolean[]] = [[], []];
    const hold = (event: Event) => { event.preventDefault(); asked = [...asked, (event as CustomEvent<{ destination: string }>).detail.destination]; };
    window.addEventListener("terroir:workspace-navigation", hold);
    for (const link of links()) {
      await act(async () => { stayed = [...stayed, !link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))]; });
    }
    window.removeEventListener("terroir:workspace-navigation", hold);
    expect([asked, stayed]).toEqual([[page, `/pilot/bottles?tenantId=${data.scope.tenantId}`], [true, true]]);
  });
});
