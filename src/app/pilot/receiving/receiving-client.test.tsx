import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Receiving is granted unless a test ends it; the access gate has its own tests.
const grant = vi.hoisted(() => ({ canReceive: true }));
vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: grant.canReceive, canCorrect: true }) }));
// Legacy no-cost interactions: the new separately tested cost capability is absent.
vi.mock("./cost-api", async (original) => ({ ...await original<typeof import("./cost-api")>(), loadCostPermission: async () => false }));

const { ReceivingClient } = await import("./receiving-client");

const reactTestEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const previousActEnvironment = reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT;
const roots: Root[] = [];

const KEYS = [
  "60000000-0000-0000-0000-00000000000a",
  "60000000-0000-0000-0000-00000000000b",
  "60000000-0000-0000-0000-00000000000c",
];
let mintedKeys: string[] = [];

beforeAll(() => {
  reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(() => {
  reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

beforeEach(() => {
  grant.canReceive = true;
  sessionStorage.clear(); localStorage.clear();
  const storage = localStorage;
  const target: Storage = {
    getItem: storage.getItem.bind(storage), setItem: storage.setItem.bind(storage), removeItem: storage.removeItem.bind(storage),
    clear: storage.clear.bind(storage), key: storage.key.bind(storage), get length() { return storage.length; },
  };
  vi.stubGlobal("localStorage", target);
  mintedKeys = [...KEYS];
  vi.stubGlobal("crypto", { randomUUID: () => mintedKeys.shift() ?? KEYS[0] });
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SCOPE = {
  actorUserId: "10000000-0000-4000-8000-000000000001",
  businessId: "10000000-0000-0000-0000-000000000002",
  businessName: "Business A",
  venueId: "20000000-0000-0000-0000-000000000001",
  venueName: "Venue A1",
  role: "staff",
};

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    approvalId: "30000000-0000-0000-0000-000000000001",
    packageId: "40000000-0000-0000-0000-000000000001",
    producerName: "Foucault",
    wineName: "Clos Rougeard",
    vintageKind: "year",
    vintageYear: 2019,
    packageKind: "bottle",
    volumeMl: 750,
    countryCode: "FR",
    canonicalIdentity: "foucault clos rougeard 2019 750 ml",
    ...overrides,
  };
}

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const CONTEXT_OK = () => jsonResponse({ scope: SCOPE, catalog: [] }, 200);
const EXACT = () => jsonResponse({
  scope: SCOPE,
  query: "foucault",
  result: { kind: "exact", confirmable: true, candidate: candidate() },
}, 200);
const RECORDED = (operationKey = KEYS[0], packageCount = 1) => jsonResponse({
  scope: SCOPE,
  status: "committed",
  canonicalSubmission: JSON.stringify({ operationKey, approvalId: candidate().approvalId, packageId: candidate().packageId, packageCount, packageVolumeMl: 750, sourceRef: "INV-42", expectedActorUserId: SCOPE.actorUserId }),
  receipt: { operationKey, receiptId: "b1000000-0000-0000-0000-000000000001", committedAt: "2026-09-09T00:00:00Z" },
  balance: {
    lotId: "e1000000-0000-0000-0000-000000000001", packageCount: 6, packageVolumeMl: 750, receivedAt: "2026-09-09T00:00:00Z",
  },
}, 200);
const CONFLICT = () => jsonResponse({
  code: "stock_operation_conflict",
  message: "This request was already submitted with different details.",
}, 409);

async function mount(element: ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  return container;
}

function setValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis.HTMLInputElement.prototype, "value",
  );
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function search(container: HTMLElement, text: string) {
  const input = container.querySelector<HTMLInputElement>("#receiving-query");
  await act(async () => setValue(input as HTMLInputElement, text));
  const button = container.querySelector<HTMLButtonElement>("[data-pilot-receiving-search]");
  await act(async () => button?.click());
}

async function reviewDelivery(container: HTMLElement) {
  const planned = container.querySelector<HTMLInputElement>("#delivery-planned"), arrived = container.querySelector<HTMLInputElement>("#delivery-arrived"), excluded = container.querySelector<HTMLInputElement>("#delivery-excluded");
  if (!planned || planned.closest("fieldset")?.disabled) return;
  const accepted = container.querySelector<HTMLInputElement>("#receiving-count")?.value ?? "1";
  for (const [input, value] of [[planned, accepted], [arrived, accepted], [excluded, "0"]] as const) if (input && !input.value) await act(async () => setValue(input, value));
  const review = [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "These numbers are right");
  await act(async () => review?.click());
}
async function confirmReceipt(container: HTMLElement) {
  const reference = container.querySelector<HTMLInputElement>("#receiving-source");
  if (reference && !reference.value && !reference.disabled) await act(async () => setValue(reference, "INV-42"));
  await reviewDelivery(container);
  const button = container.querySelector<HTMLButtonElement>("[data-pilot-receiving-confirm]");
  await act(async () => button?.click());
}

function failStorage(method: "getItem" | "setItem" | "removeItem") {
  vi.spyOn(localStorage, method).mockImplementation(() => { throw new Error("storage unavailable"); });
}

function pendingCount() { return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).filter((key) => key?.startsWith("terroir:pending-receipt:")).length; }
function bodyOf(call: unknown[]): Record<string, unknown> {
  const init = call[1] as RequestInit;
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

describe("ReceivingClient", () => {
  it("leads with the wine search, keeps the delivery list second and records one package with singular copy", async () => {
    const one = await RECORDED(KEYS[0], 1).json(); one.balance.packageCount = 1;
    const transport = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT()).mockResolvedValueOnce(jsonResponse(one, 200)); vi.stubGlobal("fetch", transport);
    const container = await mount(<ReceivingClient />);
    const query = container.querySelector("#receiving-query")!, list = [...container.querySelectorAll("button")].find(b => b.textContent?.includes("Paste a delivery list"))!;
    expect(query.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.closest("[class*=csvReview]")).not.toBeNull();
    expect(container.textContent).toContain("Photos of invoices can’t be read yet.");
    expect(container.textContent).not.toMatch(/OCR|Reload receiving access|Go to service/);
    await search(container, "foucault");
    await act(async () => setValue(container.querySelector<HTMLInputElement>("#receiving-source")!, "INV-42"));
    await confirmReceipt(container);
    expect(container.querySelector("[data-pilot-receiving-recorded]")?.textContent).toContain("1 × 750 ml added to stock at Venue A1.");
    expect(bodyOf(transport.mock.calls[2])).toMatchObject({ packageCount: 1, operationKey: KEYS[0] });
  });
  it("fills an ordinary delivery in one tap, keeps the check explicit and stops offering it once a number is typed", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT()));
    const container = await mount(<ReceivingClient />); await search(container, "foucault");
    const find = (text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === text);
    const box = container.querySelector("fieldset")!, list = () => box.querySelector('[aria-label="Still to do"]');
    expect(box.textContent).not.toMatch(/row 1|unknown|than ordered/); expect(list()!.parentElement!.className).toContain("text-grey");
    await act(async () => setValue(container.querySelector<HTMLInputElement>("#receiving-count")!, "6"));
    await act(async () => setValue(container.querySelector<HTMLInputElement>("#receiving-source")!, "INV-42"));
    await act(async () => find("All 6 arrived as ordered")!.click());
    expect(["planned", "arrived", "excluded"].map(name => container.querySelector<HTMLInputElement>(`#delivery-${name}`)!.value)).toEqual(["6", "6", "0"]);
    expect(find("All 6 arrived as ordered")).toBeUndefined(); expect(list()).toBeNull();
    expect(container.querySelector<HTMLButtonElement>("[data-pilot-receiving-confirm]")!.disabled).toBe(true);
    await act(async () => find("These numbers are right")!.click());
    expect(container.querySelector<HTMLButtonElement>("[data-pilot-receiving-confirm]")!.disabled).toBe(false);
    await act(async () => setValue(container.querySelector<HTMLInputElement>("#delivery-arrived")!, "4"));
    expect(box.textContent).toContain("Arrived: 2 fewer than ordered. Accepted: as ordered."); expect(list()!.parentElement!.className).toContain("text-risk-ink");
  });
  it("loads the venue carried by the receiving page link", async () => {
    const { default: ReceivingPage } = await import("./page");
    const fetchMock = vi.fn().mockResolvedValue(CONTEXT_OK());
    vi.stubGlobal("fetch", fetchMock);
    await mount(await ReceivingPage({ searchParams: Promise.resolve({
      businessId: SCOPE.businessId, venueId: SCOPE.venueId,
    }) }));
    const request = new URL(String(fetchMock.mock.calls[0][0]), "http://localhost");
    expect(request.searchParams.get("businessId")).toBe(SCOPE.businessId);
    expect(request.searchParams.get("venueId")).toBe(SCOPE.venueId);
  });

  it("describes one nonexact match accurately and still requires explicit package review", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(jsonResponse({
      scope: SCOPE, query: "foucault", result: { kind: "ambiguous", confirmable: false,
        reason: "no_exact_identity", candidates: [candidate()] },
    }, 200)); vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<ReceivingClient />); await search(container, "foucault");
    const heading = container.querySelector("#receiving-ambiguous-heading");
    expect(heading?.textContent).toContain("Is this the wine?");
    expect(document.activeElement).toBe(heading);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("1 wine matches this search.");
    expect(heading?.textContent).not.toContain("Which wine arrived?");
    expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull(); expect(mintedKeys).toEqual(KEYS);
    const review = container.querySelector<HTMLButtonElement>(`[data-pilot-receiving-choose="${candidate().packageId}"]`)!;
    await act(async () => review.click());
    expect(container.querySelector("#receiving-confirm-heading")?.textContent).toContain("Check and save");
    expect(mintedKeys).toEqual(KEYS.slice(1));
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "POST")).toBe(false);
  });

  it.each([["one copy", 1], ["both copies", 2]])("offers no button for a wine the catalog lists twice when a short search shows %s", async (_name, shown) => {
    const copies = [2, 3].map((end) => candidate({ approvalId: `30000000-0000-0000-0000-00000000000${end}`, packageId: `40000000-0000-0000-0000-00000000000${end}`, wineName: "Hill Red", canonicalIdentity: "foucault hill red 2019 750 ml" })).slice(0, shown);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(jsonResponse({ scope: SCOPE, query: "foucault",
      result: { kind: "ambiguous", confirmable: false, reason: "no_exact_identity", candidates: [candidate(), ...copies], duplicates: copies.map((copy) => copy.approvalId) } }, 200)));
    const container = await mount(<ReceivingClient />); await search(container, "foucault");
    expect([...container.querySelectorAll("[data-pilot-receiving-choose]")].map((button) => button.getAttribute("data-pilot-receiving-choose"))).toEqual([candidate().packageId]);
    expect(container.textContent).toContain("The catalog lists this wine more than once, so it can’t be chosen here.");
  });

  it("tells the operator to refine when the server truncated the match list", async () => {
    const many = Array.from({ length: 25 }, (_, i) => candidate({
      approvalId: `30000000-0000-0000-0000-${String(i + 1).padStart(12, "0")}`,
    }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(jsonResponse({
      scope: SCOPE, query: "750", result: { kind: "ambiguous", confirmable: false,
        reason: "no_exact_identity", candidates: many, truncated: true, totalCandidates: 1200 },
    }, 200)));
    const container = await mount(<ReceivingClient />); await search(container, "750");
    const alert = container.querySelector('[role="alert"]')?.textContent ?? "";
    expect(alert).toContain("1200 wines match");
    expect(alert).toContain("the first 25 are shown");
    expect(alert).toContain("narrow the search");
    expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull();
    expect(container.querySelectorAll("[data-pilot-receiving-candidate]")).toHaveLength(25);
    expect(container.textContent).not.toContain("Choose this wine");
    expect([...container.querySelectorAll("button")].some(button => button.textContent?.startsWith("Choose this wine"))).toBe(false);
  });

  it("offers no package review when only totalCandidates reveals the cut", async () => {
    const shown = Array.from({ length: 3 }, (_, i) => candidate({
      approvalId: `30000000-0000-0000-0000-${String(i + 1).padStart(12, "0")}`,
    }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(jsonResponse({
      scope: SCOPE, query: "750", result: { kind: "ambiguous", confirmable: false,
        reason: "no_exact_identity", candidates: shown, totalCandidates: 40 },
    }, 200)));
    const container = await mount(<ReceivingClient />); await search(container, "750");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("narrow the search");
    expect(container.textContent).not.toContain("Choose this wine");
    expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull();
    expect(mintedKeys).toEqual(KEYS);
  });

  it("keeps duplicate canonical identities blocked without an explicit package choice", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(jsonResponse({
      scope: SCOPE, query: "foucault", result: { kind: "ambiguous", confirmable: false,
        reason: "duplicate_identity", candidates: [candidate(), candidate({ approvalId: "30000000-0000-0000-0000-000000000002" })] },
    }, 200)); vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<ReceivingClient />); await search(container, "foucault");
    expect(container.querySelector("#receiving-ambiguous-heading")?.textContent).toBe("Which wine arrived?");
    expect(container.textContent).toContain("are the same wine, so none can be chosen here.");
    expect(container.textContent).not.toContain("Choose this wine");
    expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull(); expect(mintedKeys).toEqual(KEYS);
  });

  it("blocks confirmation when the lookup is ambiguous", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(CONTEXT_OK())
      .mockResolvedValueOnce(jsonResponse({
        scope: SCOPE,
        query: "foucault",
        result: {
          kind: "ambiguous",
          confirmable: false,
          reason: "no_exact_identity",
          candidates: [candidate(), candidate({ approvalId: "30000000-0000-0000-0000-000000000002", volumeMl: 1500 })],
        },
      }, 200));
    vi.stubGlobal("fetch", fetchMock);

    const container = await mount(<ReceivingClient />);
    await search(container, "foucault");

    expect(container.querySelectorAll("[data-pilot-receiving-candidate]")).toHaveLength(2);
    expect(container.textContent).toContain("Which wine arrived?");
    expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull();
    // No attempt was opened, so no idempotency key was minted.
    expect(mintedKeys).toEqual(KEYS);
  });

  it("says so plainly when nothing matches", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(CONTEXT_OK())
      .mockResolvedValueOnce(jsonResponse({
        scope: SCOPE, query: "x", result: { kind: "not_found", confirmable: false },
      }, 200)));
    const container = await mount(<ReceivingClient />);
    await search(container, "nothing here");
    expect(container.textContent).toContain("No wine in this venue’s catalog matches that search");
    expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull();
  });

  it("renders the committed receipt and balance after a confirmation", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(CONTEXT_OK())
      .mockResolvedValueOnce(EXACT())
      .mockResolvedValueOnce(RECORDED(KEYS[0], 6));
    vi.stubGlobal("fetch", fetchMock);

    const container = await mount(<ReceivingClient />);
    await search(container, "foucault clos rougeard 2019 750 ml");
    const count = container.querySelector<HTMLInputElement>("#receiving-count");
    await act(async () => setValue(count as HTMLInputElement, "6"));
    const reference = container.querySelector<HTMLInputElement>("#receiving-source");
    await act(async () => setValue(reference as HTMLInputElement, "INV-42"));
    await confirmReceipt(container);

    const recorded = container.querySelector("[data-pilot-receiving-recorded]");
    expect(recorded).not.toBeNull();
    expect(recorded?.textContent).toContain("Saved to stock");
    expect(recorded?.textContent).toContain("6 × 750 ml added to stock at Venue A1.");
    expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull();

    const submitted = bodyOf(fetchMock.mock.calls[2]);
    expect(submitted).toMatchObject({
      operationKey: KEYS[0],
      approvalId: "30000000-0000-0000-0000-000000000001",
      packageId: "40000000-0000-0000-0000-000000000001",
      packageCount: 6,
      packageVolumeMl: 750,
      sourceRef: "INV-42",
    });
    expect(String(fetchMock.mock.calls[2][0])).toContain("/api/pilot/receiving?businessId=10000000-0000-0000-0000-000000000002");
  });

  it("shows the ledger's conflict message and keeps the attempt open", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(CONTEXT_OK())
      .mockResolvedValueOnce(EXACT())
      .mockResolvedValueOnce(CONFLICT());
    vi.stubGlobal("fetch", fetchMock);

    const container = await mount(<ReceivingClient />);
    await search(container, "foucault");
    await confirmReceipt(container);

    expect(container.textContent)
      .toContain("This request was already submitted with different details.");
    expect(container.querySelector("[data-pilot-receiving-recorded]")).toBeNull();
    expect(container.querySelector("[data-pilot-receiving-confirm]")).not.toBeNull();
  });

  it("reuses one idempotency key across retries and mints a new one per attempt", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(CONTEXT_OK())
      .mockResolvedValueOnce(EXACT())
      .mockResolvedValueOnce(jsonResponse({ message: "Pilot data is temporarily unavailable." }, 503))
      .mockResolvedValueOnce(RECORDED())
      .mockResolvedValueOnce(EXACT())
      .mockResolvedValueOnce(RECORDED());
    vi.stubGlobal("fetch", fetchMock);

    const container = await mount(<ReceivingClient />);
    await search(container, "foucault");
    await confirmReceipt(container);
    expect(container.textContent).toContain("Pilot data is temporarily unavailable.");

    // Same attempt, retried: the ledger must recognise it, so the key is the same.
    await confirmReceipt(container);
    expect(bodyOf(fetchMock.mock.calls[2]).operationKey).toBe(KEYS[0]);
    expect(bodyOf(fetchMock.mock.calls[3]).operationKey).toBe(KEYS[0]);

    // A new search is a new attempt, and must never reuse the committed key.
    await search(container, "foucault again");
    await confirmReceipt(container);
    expect(bodyOf(fetchMock.mock.calls[5]).operationKey).toBe(KEYS[1]);
  });

  it("offers the venue choice on a context-required response and re-requests with it", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        code: "pilot_context_required",
        message: "Select a business and venue.",
        contexts: [SCOPE, { ...SCOPE, businessId: "10000000-0000-0000-0000-000000000003", venueId: "20000000-0000-0000-0000-000000000002", venueName: "Venue B1" }],
      }, 409))
      .mockResolvedValueOnce(jsonResponse({
        scope: { ...SCOPE, businessId: "10000000-0000-0000-0000-000000000003", venueId: "20000000-0000-0000-0000-000000000002", venueName: "Venue B1" },
        catalog: [],
      }, 200));
    vi.stubGlobal("fetch", fetchMock);

    const container = await mount(<ReceivingClient />);
    const options = container.querySelectorAll<HTMLButtonElement>("[data-pilot-context-option]");
    expect(options).toHaveLength(2);
    for (const option of options) {
      expect(option.className.includes("min-h-11")).toBe(true);
    }

    await act(async () => options[1].click());
    expect(String(fetchMock.mock.calls[1][0])).toContain("businessId=10000000-0000-0000-0000-000000000003");
    expect(container.querySelector("#receiving-query")).not.toBeNull();
  });

  it("shows the denial panel when the submit itself is refused", async () => {
    // A grant can be revoked between the lookup and the confirm; a 403 on the
    // submit is the same loss of scope a 403 on the lookup is, and must not be
    // shown as an inline submit failure.
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(CONTEXT_OK())
      .mockResolvedValueOnce(EXACT())
      .mockResolvedValueOnce(jsonResponse({ message: "Pilot access is not assigned." }, 403));
    vi.stubGlobal("fetch", fetchMock);

    const container = await mount(<ReceivingClient />);
    await search(container, "foucault");
    await confirmReceipt(container);

    expect(container.textContent).toContain("You can’t receive stock here");
    expect(container.querySelector("[data-pilot-receiving-recorded]")).toBeNull();
  });

  it("sends the operator to the pilot page when the session is gone", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ message: "Sign in required." }, 401)));
    const container = await mount(<ReceivingClient />);
    expect(container.textContent).toContain("Sign in to receive stock");
    expect(container.querySelector<HTMLAnchorElement>("a")?.getAttribute("href")).toBe("/pilot");
  });

  it("keeps every control at a 44px or larger touch target", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(CONTEXT_OK())
      .mockResolvedValueOnce(EXACT()));
    const container = await mount(<ReceivingClient />);
    await search(container, "foucault");
    for (const control of container.querySelectorAll("button, input")) {
      expect(control.className).toMatch(/(?:^| )min-h-(?:11|12)(?: |$)/);
      if (control.tagName === "INPUT") expect(control.className).toContain("text-base");
    }
  });

  it("moves focus to the review-and-confirm heading after an exact match", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(CONTEXT_OK())
      .mockResolvedValueOnce(EXACT()));
    const container = await mount(<ReceivingClient />);
    await search(container, "foucault");
    const heading = container.querySelector("#receiving-confirm-heading");
    expect(heading).not.toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it("moves focus to the ambiguous heading and announces the match count", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(CONTEXT_OK())
      .mockResolvedValueOnce(jsonResponse({
        scope: SCOPE,
        query: "foucault",
        result: {
          kind: "ambiguous",
          confirmable: false,
          reason: "no_exact_identity",
          candidates: [candidate(), candidate({ approvalId: "30000000-0000-0000-0000-000000000002", volumeMl: 1500 })],
        },
      }, 200)));
    const container = await mount(<ReceivingClient />);
    await search(container, "foucault");
    const heading = container.querySelector("#receiving-ambiguous-heading");
    expect(document.activeElement).toBe(heading);
    const summary = container.querySelector('[role="alert"]');
    expect(summary?.textContent).toContain("2 wines match");
  });

  it("moves focus to the Recorded heading after confirmation", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(CONTEXT_OK())
      .mockResolvedValueOnce(EXACT())
      .mockResolvedValueOnce(RECORDED());
    vi.stubGlobal("fetch", fetchMock);

    const container = await mount(<ReceivingClient />);
    await search(container, "foucault");
    await confirmReceipt(container);

    const heading = container.querySelector("#receiving-recorded-heading");
    expect(heading).not.toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it("does not steal focus when the initial context resolution reveals a panel", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ message: "Sign in required." }, 401)));
    await mount(<ReceivingClient />);
    expect(document.activeElement).toBe(document.body);
  });

  it("moves focus to the sign-in heading when a search finds the session is gone", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(CONTEXT_OK())
      .mockResolvedValueOnce(jsonResponse({ message: "Sign in required." }, 401)));
    const container = await mount(<ReceivingClient />);
    await search(container, "foucault");

    const heading = [...container.querySelectorAll("h2")].find(
      (node) => node.textContent === "Sign in to receive stock",
    );
    expect(document.activeElement).toBe(heading);
  });

  it("marks the chosen venue as pressed and disables its siblings while loading", async () => {
    let resolveSecond: (value: Response) => void = () => {};
    const second = new Promise<Response>((resolve) => { resolveSecond = resolve; });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        code: "pilot_context_required",
        message: "Select a business and venue.",
        contexts: [SCOPE, { ...SCOPE, businessId: "10000000-0000-0000-0000-000000000003", venueId: "20000000-0000-0000-0000-000000000002", venueName: "Venue B1" }],
      }, 409))
      .mockImplementationOnce(() => second);
    vi.stubGlobal("fetch", fetchMock);

    const container = await mount(<ReceivingClient />);
    const options = container.querySelectorAll<HTMLButtonElement>("[data-pilot-context-option]");
    await act(async () => { options[1].click(); });

    expect(options[1].getAttribute("aria-pressed")).toBe("true");
    expect(options[0].getAttribute("aria-pressed")).toBe("false");
    expect(options[0].disabled).toBe(true);
    expect(options[1].disabled).toBe(true);

    await act(async () => { resolveSecond(CONTEXT_OK()); });
    expect(container.querySelector("[data-pilot-context-option]")).toBeNull();
  });

  it("re-enables every option after a choice resolves to another context-required list", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        code: "pilot_context_required",
        message: "Select a business and venue.",
        contexts: [SCOPE, { ...SCOPE, businessId: "10000000-0000-0000-0000-000000000003", venueId: "20000000-0000-0000-0000-000000000002", venueName: "Venue B1" }],
      }, 409))
      .mockResolvedValueOnce(jsonResponse({
        code: "pilot_context_required",
        message: "Select a business and venue.",
        contexts: [SCOPE, { ...SCOPE, businessId: "a0000000-0000-4000-8000-000000000004", venueId: "b0000000-0000-4000-8000-000000000003", venueName: "Venue C1" }],
      }, 409));
    vi.stubGlobal("fetch", fetchMock);

    const container = await mount(<ReceivingClient />);
    let options = container.querySelectorAll<HTMLButtonElement>("[data-pilot-context-option]");
    await act(async () => { options[1].click(); });

    options = container.querySelectorAll<HTMLButtonElement>("[data-pilot-context-option]");
    expect([...options].some((option) => option.textContent?.includes("Venue C1"))).toBe(true);
    for (const option of options) {
      expect(option.disabled).toBe(false);
      expect(option.getAttribute("aria-pressed")).toBe("false");
    }
  });

  it("ignores a second activation while a venue choice is in flight", async () => {
    let release: (() => void) | undefined;
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(jsonResponse({ scope: SCOPE, catalog: [] }, 200));
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        code: "pilot_context_required",
        message: "Select a business and venue.",
        contexts: [SCOPE, { ...SCOPE, businessId: "10000000-0000-0000-0000-000000000003", venueId: "20000000-0000-0000-0000-000000000002", venueName: "Venue B1" }],
      }, 409))
      .mockReturnValueOnce(pending);
    vi.stubGlobal("fetch", fetchMock);

    const container = await mount(<ReceivingClient />);
    const options = container.querySelectorAll<HTMLButtonElement>("[data-pilot-context-option]");
    await act(async () => {
      options[1].click();
      options[0].click();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => { release?.(); await pending; });
  });

  it("re-enables every option when the same context-required list comes back", async () => {
    const body = {
      code: "pilot_context_required",
      message: "Select a business and venue.",
      contexts: [SCOPE, { ...SCOPE, businessId: "10000000-0000-0000-0000-000000000003", venueId: "20000000-0000-0000-0000-000000000002", venueName: "Venue B1" }],
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(body, 409))
      .mockResolvedValueOnce(jsonResponse(body, 409));
    vi.stubGlobal("fetch", fetchMock);

    const container = await mount(<ReceivingClient />);
    let options = container.querySelectorAll<HTMLButtonElement>("[data-pilot-context-option]");
    await act(async () => { options[1].click(); });

    options = container.querySelectorAll<HTMLButtonElement>("[data-pilot-context-option]");
    expect(options).toHaveLength(2);
    for (const option of options) {
      expect(option.disabled).toBe(false);
      expect(option.getAttribute("aria-pressed")).toBe("false");
    }
  });
  it("restores a lost-response receipt after remount and resends the identical frozen body", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT())
      .mockRejectedValueOnce(new Error("response lost"));
    vi.stubGlobal("fetch", fetchMock);
    let container = await mount(<ReceivingClient />);
    await search(container, "foucault");
    await act(async () => setValue(container.querySelector("#receiving-count") as HTMLInputElement, "6"));
    await confirmReceipt(container);
    const submitted = bodyOf(fetchMock.mock.calls[2]);
    expect((container.querySelector("#receiving-count") as HTMLInputElement).disabled).toBe(true);
    expect((container.querySelector("#receiving-query") as HTMLInputElement).disabled).toBe(true);
    await act(async () => roots.pop()?.unmount()); container.remove();
    fetchMock.mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(RECORDED(KEYS[0], 6));
    container = await mount(<ReceivingClient />);
    expect((container.querySelector("#receiving-count") as HTMLInputElement).value).toBe("6");
    expect(container.textContent).toContain("Retry saved receipt");
    await confirmReceipt(container);
    expect(bodyOf(fetchMock.mock.calls[4])).toEqual(submitted);
    expect(container.querySelector("[data-pilot-receiving-recorded]")).not.toBeNull();
    expect(pendingCount()).toBe(0);
  });

  it("leaves nothing of a saved receipt to save twice when the person comes back", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT()).mockResolvedValueOnce(RECORDED(KEYS[0], 6)).mockResolvedValueOnce(CONTEXT_OK()));
    let container = await mount(<ReceivingClient />); await search(container, "foucault");
    expect(container.querySelector("[data-pilot-receiving-search]")!.className).not.toContain("merlot");
    await act(async () => setValue(container.querySelector("#receiving-count") as HTMLInputElement, "6")); await confirmReceipt(container);
    expect(container.querySelector("[data-pilot-receiving-recorded]")).not.toBeNull();
    expect(container.querySelector<HTMLInputElement>("#receiving-query")!.value).toBe("");
    await act(async () => roots.pop()?.unmount()); container.remove();
    container = await mount(<ReceivingClient />);
    expect(container.querySelector<HTMLInputElement>("#receiving-query")!.value).toBe("");
    expect(container.querySelector("[data-pilot-receiving-notice]")).toBeNull();
    expect(container.querySelector("[data-pilot-receiving-search]")!.className).toContain("merlot");
  });

  it("brings an unfinished receipt back as a note, not as a warning", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT()).mockResolvedValueOnce(CONTEXT_OK()));
    let container = await mount(<ReceivingClient />); await search(container, "foucault");
    await act(async () => roots.pop()?.unmount()); container.remove();
    container = await mount(<ReceivingClient />); const note = container.querySelector("[data-pilot-receiving-notice]")!;
    expect(note.textContent).toBe("Your unfinished receipt is back."); expect(note.getAttribute("role")).toBe("status"); expect(note.className).not.toContain("risk");
  });

  it("keeps an unanswered receipt reachable after receiving access ends, and offers no new one", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT())
      .mockRejectedValueOnce(new Error("response lost")).mockResolvedValueOnce(CONTEXT_OK()));
    let container = await mount(<ReceivingClient />);
    await search(container, "foucault"); await confirmReceipt(container);
    await act(async () => roots.pop()?.unmount()); container.remove();
    grant.canReceive = false;
    container = await mount(<ReceivingClient />);
    expect(container.textContent).toContain("Retry saved receipt");
    expect(container.textContent).toContain("Your receiving access at this venue has ended. The save below may already be in stock.");
    expect((container.querySelector("#receiving-query") as HTMLInputElement).disabled).toBe(true);
    expect(pendingCount()).toBe(1);
  });

  it("accepts an immutable replay acknowledgement even when its current balance is absent", async () => {
    const receipt = await RECORDED().json();
    const fetchMock = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT())
      .mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValueOnce(jsonResponse({ ...receipt, balance: null }, 200));
    vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<ReceivingClient />);
    await search(container, "foucault"); await confirmReceipt(container); await confirmReceipt(container);
    expect(bodyOf(fetchMock.mock.calls[2])).toEqual(bodyOf(fetchMock.mock.calls[3]));
    expect(container.querySelector("[data-pilot-receiving-recorded]")).not.toBeNull();
    expect(pendingCount()).toBe(0);
  });

  it("ignores a deferred lookup after initial venue changes and clears old busy state", async () => {
    let release: (response: Response) => void = () => {};
    const lookup = new Promise<Response>((resolve) => { release = resolve; });
    const otherScope = { ...SCOPE, venueId: "20000000-0000-0000-0000-000000000002", venueName: "Venue B" };
    const fetchMock = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockReturnValueOnce(lookup)
      .mockResolvedValueOnce(jsonResponse({ scope: otherScope }, 200));
    vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<ReceivingClient initialScope={SCOPE} />);
    const input = container.querySelector("#receiving-query") as HTMLInputElement;
    await act(async () => setValue(input, "foucault"));
    await act(async () => (container.querySelector("[data-pilot-receiving-search]") as HTMLButtonElement).click());
    await act(async () => roots.at(-1)?.render(<ReceivingClient initialScope={otherScope} />));
    await act(async () => release(EXACT()));
    expect(container.textContent).toContain("Venue B");
    expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull();
    expect((container.querySelector("[data-pilot-receiving-search]") as HTMLButtonElement).disabled).toBe(false);
    expect((container.querySelector("#receiving-query") as HTMLInputElement).value).toBe("");
  });

  it("keeps actor A's pending receipt when an in-flight submit completes after actor B loads", async () => {
    let release: (response: Response) => void = () => {};
    const receipt = new Promise<Response>((resolve) => { release = resolve; });
    const otherScope = { ...SCOPE, actorUserId: "10000000-0000-4000-8000-000000000002", venueId: "20000000-0000-0000-0000-000000000002", venueName: "Venue B" };
    const fetchMock = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT())
      .mockReturnValueOnce(receipt).mockResolvedValueOnce(jsonResponse({ scope: otherScope }, 200))
      .mockResolvedValueOnce(CONTEXT_OK());
    vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<ReceivingClient initialScope={SCOPE} />);
    await search(container, "foucault");
    await act(async () => setValue(container.querySelector("#receiving-source") as HTMLInputElement, "INV-42"));
    await reviewDelivery(container);
    await act(async () => (container.querySelector("[data-pilot-receiving-confirm]") as HTMLButtonElement).click());
    await act(async () => roots.at(-1)?.render(<ReceivingClient initialScope={otherScope} />));
    await act(async () => release(RECORDED()));
    expect(container.textContent).toContain("Venue B");
    expect(container.querySelector("[data-pilot-receiving-recorded]")).toBeNull();
    expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull();
    expect(pendingCount()).toBe(1);
    await act(async () => roots.at(-1)?.render(<ReceivingClient initialScope={SCOPE} />));
    expect(container.textContent).toContain("Retry saved receipt");
  });

  it("serializes two confirm activations before React rerenders", async () => {
    let release: (response: Response) => void = () => {};
    const receipt = new Promise<Response>((resolve) => { release = resolve; });
    const fetchMock = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT()).mockReturnValueOnce(receipt);
    vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<ReceivingClient />);
    await search(container, "foucault");
    await act(async () => setValue(container.querySelector("#receiving-source") as HTMLInputElement, "INV-42"));
    await reviewDelivery(container);
    const form = container.querySelector("#receiving-source")?.closest("form");
    await act(async () => { form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await act(async () => release(RECORDED()));
    expect(container.querySelector("[data-pilot-receiving-recorded]")).not.toBeNull();
  });

  it("rejects account drift in a successful lookup before creating a pending request", async () => {
    const exact = await EXACT().json();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(jsonResponse({
      ...exact, scope: { ...SCOPE, actorUserId: "10000000-0000-4000-8000-000000000002" },
    }, 200)));
    const container = await mount(<ReceivingClient />); await search(container, "foucault");
    expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull();
    expect(mintedKeys).toEqual(KEYS); expect(pendingCount()).toBe(0);
  });

  it("blocks unavailable storage before searching or posting", async () => {
    failStorage("getItem");
    const fetchMock = vi.fn().mockResolvedValue(CONTEXT_OK()); vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<ReceivingClient />);
    expect((container.querySelector("[data-pilot-receiving-search]") as HTMLButtonElement).disabled).toBe(true);
    expect(container.textContent).toContain("This browser couldn’t keep or check your receiving entries");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never posts when storage cannot durably prepare the receipt", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT());
    vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<ReceivingClient />); await search(container, "foucault");
    failStorage("setItem");
    await confirmReceipt(container);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("couldn’t keep that change");
    expect((container.querySelector("[data-pilot-receiving-search]") as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps an invalid unsent form editable until corrected", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT()).mockResolvedValueOnce(RECORDED());
    vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<ReceivingClient />); await search(container, "foucault");
    const reference = container.querySelector("#receiving-source") as HTMLInputElement;
    const form = reference.closest("form");
    await act(async () => form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(fetchMock).toHaveBeenCalledTimes(2); expect(reference.disabled).toBe(false);
    expect(container.textContent).toContain("Enter a whole number and the invoice or delivery note number.");
    await confirmReceipt(container); expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("retains the saved retry when a 200 response acknowledges another operation", async () => {
    const receipt = await RECORDED().json();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT())
      .mockResolvedValueOnce(jsonResponse({ ...receipt, receipt: { ...receipt.receipt, operationKey: KEYS[1] } }, 200)));
    const container = await mount(<ReceivingClient />); await search(container, "foucault"); await confirmReceipt(container);
    expect(container.querySelector("[data-pilot-receiving-recorded]")).toBeNull();
    expect(container.textContent).toContain("Retry saved receipt"); expect(pendingCount()).toBe(1);
  });

  it("blocks new work when removing a verified receipt fails, then restores the same retry", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT()).mockResolvedValueOnce(RECORDED());
    vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<ReceivingClient />); await search(container, "foucault");
    failStorage("removeItem");
    await confirmReceipt(container);
    expect(container.textContent).toContain("couldn’t clear its own copy");
    expect((container.querySelector("[data-pilot-receiving-search]") as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector("[data-pilot-receiving-confirm]") as HTMLButtonElement).disabled).toBe(true);
    expect(pendingCount()).toBe(1);
  });

  it("blocks corrupt retained storage without replacing or deleting it", async () => {
    const key = `terroir:pending-receipt:${SCOPE.actorUserId}:${SCOPE.businessId}:${SCOPE.venueId}`;
    sessionStorage.setItem(key, "not JSON");
    const fetchMock = vi.fn().mockResolvedValue(CONTEXT_OK()); vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<ReceivingClient />);
    expect(container.textContent).toContain("This browser couldn’t keep or check your receiving entries");
    expect((container.querySelector("[data-pilot-receiving-search]") as HTMLButtonElement).disabled).toBe(true);
    expect(sessionStorage.getItem(key)).toBe("not JSON"); expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("restores the same frozen receipt after access is denied and later restored", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(EXACT())
      .mockResolvedValueOnce(jsonResponse({ message: "Pilot access is not assigned." }, 403))
      .mockResolvedValueOnce(CONTEXT_OK()).mockResolvedValueOnce(RECORDED());
    vi.stubGlobal("fetch", fetchMock);
    let container = await mount(<ReceivingClient />); await search(container, "foucault"); await confirmReceipt(container);
    expect(container.textContent).toContain("You can’t receive stock here"); expect(pendingCount()).toBe(1);
    const body = bodyOf(fetchMock.mock.calls[2]);
    await act(async () => roots.pop()?.unmount()); container.remove();
    container = await mount(<ReceivingClient />); expect(container.textContent).toContain("Retry saved receipt");
    await confirmReceipt(container);
    expect(bodyOf(fetchMock.mock.calls[4])).toEqual(body); expect(pendingCount()).toBe(0);
  });

  it("does not start two searches before React rerenders", async () => {
    let release: (response: Response) => void = () => {};
    const lookup = new Promise<Response>((resolve) => { release = resolve; });
    const fetchMock = vi.fn().mockResolvedValueOnce(CONTEXT_OK()).mockReturnValueOnce(lookup); vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<ReceivingClient />);
    const form = container.querySelector("#receiving-query")?.closest("form");
    await act(async () => { form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => release(EXACT()));
    expect(mintedKeys).toEqual(KEYS.slice(1));
  });

});
