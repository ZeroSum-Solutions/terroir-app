// BatchStep reverted-batch handling and ImportClient drag/paste handling.
// Split out of import-client.test.tsx. Shared fixtures live in
// import-client.helpers.tsx.

import { act, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImportClient, BatchStep, type BatchDetail } from "./import-client";
import { findButton, setupReactActEnvironment } from "./import-client.helpers";

setupReactActEnvironment();

// Round-5 audit finding 2: even with the server-side hardening (2a/2b),
// there's a narrow residual — a batch reverting AFTER toAlreadyExistsResult's
// fresh read but BEFORE the client acts on it. Resuming it is DATA-safe
// (apply only ever selects apply_status='not_applied' rows, untouched by a
// revert of an unapplied batch) but UI-confusing: eligibleNotApplied stays
// nonzero even though the batch is dead and apply_import_batch_chunk_v2
// no-ops on it. batch.batch.status is a fresh server read
// (GET /api/import/batches/[id]), so this is cheaply, reliably detectable
// client-side.
describe("BatchStep — a resumed batch that reads as reverted is surfaced honestly (round-5 audit finding 2)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  function batchDetail(status: BatchDetail["batch"]["status"]): BatchDetail {
    return {
      batch: {
        id: "batch-1",
        filename: "cellar.csv",
        status,
        total_rows: 1,
        created_at: "2026-08-27T00:00:00.000Z",
        reverted_at: status === "reverted" ? "2026-08-27T00:00:01.000Z" : null,
      },
      rows: [
        {
          id: "row-1",
          row_number: 1,
          raw: { producer: "Domaine A", name: "Cuvee 1" },
          row_state: "valid",
          validation_errors: [],
          lwin_status: "matched",
          lwin_id: "lwin-1",
          lwin_score: 0.9,
          cost_status: "present",
          resolution: "auto",
          manual_unit_cost: null,
          apply_status: "not_applied",
        },
      ],
    };
  }

  // Round-6 audit finding 6: the banner used to assert a specific cause
  // ("superseded by a duplicate import") that this component has no way to
  // actually know — a batch reaches status='reverted' for ANY reason a
  // revert can happen, including the operator's own deliberate revert.
  // Reworded to a neutral, always-true statement of fact.
  it("hides the Apply button and shows a neutral reverted-batch banner when the batch reads as reverted with rows still not_applied", async () => {
    const { container } = await mount(
      <BatchStep batch={batchDetail("reverted")} setBatch={() => {}} onDone={() => {}} />,
    );

    expect(findButton(container, /Apply \d+ row/)).toBeFalsy();
    expect(container.textContent).toContain("This import batch was reverted. Its rows were not imported");
    expect(container.textContent).not.toContain("superseded by a duplicate import");
  });

  it("shows the Apply button normally, and no banner, for a live (non-reverted) batch with the same row shape", async () => {
    const { container } = await mount(
      <BatchStep batch={batchDetail("created")} setBatch={() => {}} onDone={() => {}} />,
    );

    expect(findButton(container, /Apply \d+ row/)).toBeTruthy();
    expect(container.textContent).not.toContain("This import batch was reverted");
  });

  async function mount(element: ReactElement) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.push(root);
    await act(async () => root.render(element));
    return { container, root };
  }
});

// Round-10 audit (BLOCK 3(b)): the revert RPC (revert_import_batch, 0109)
// accepts any status <> 'reverted' — 'created', 'applying', AND
// 'completed' — but this button used to only render for 'completed',
// leaving a multiple_live_batches conflict naming a 'created' or 'applying'
// batch with no actual way to act on the server's own guidance.
describe("BatchStep — Revert is reachable for every live status, not only completed (round-10 audit BLOCK 3(b))", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  function batchDetail(status: BatchDetail["batch"]["status"]): BatchDetail {
    return {
      batch: {
        id: "batch-1",
        filename: "cellar.csv",
        status,
        total_rows: 1,
        created_at: "2026-08-27T00:00:00.000Z",
        reverted_at: status === "reverted" ? "2026-08-27T00:00:01.000Z" : null,
      },
      rows: [
        {
          id: "row-1",
          row_number: 1,
          raw: { producer: "Domaine A", name: "Cuvee 1" },
          row_state: "valid",
          validation_errors: [],
          lwin_status: "matched",
          lwin_id: "lwin-1",
          lwin_score: 0.9,
          cost_status: "present",
          resolution: "auto",
          manual_unit_cost: null,
          apply_status: status === "created" ? "not_applied" : "applied",
        },
      ],
    };
  }

  it.each(["created", "applying", "completed"] as const)("shows Revert for a batch at status '%s'", async (status) => {
    const { container } = await mount(
      <BatchStep batch={batchDetail(status)} setBatch={() => {}} onDone={() => {}} />,
    );
    expect(findButton(container, /Revert this import/)).toBeTruthy();
  });

  it("hides Revert for an already-reverted batch", async () => {
    const { container } = await mount(
      <BatchStep batch={batchDetail("reverted")} setBatch={() => {}} onDone={() => {}} />,
    );
    expect(findButton(container, /Revert this import/)).toBeFalsy();
  });

  async function mount(element: ReactElement) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.push(root);
    await act(async () => root.render(element));
    return { container, root };
  }
});

// Round-8 audit finding 3: apply_import_batch_chunk_v2 (0108) already
// no-ops on a reverted batch, but the not-yet-applied rows it leaves alone
// keep eligibleNotApplied > 0 forever, so the old `done = body.done` (with
// `done` derived purely from that count) never flipped true — a batch
// reverted mid-apply left this loop retrying futilely up to its own
// 200-call guard. The apply route now also reports the batch's real
// status (batchStatus), and applyAll checks it directly.
describe("BatchStep — applyAll stops immediately on a reverted batchStatus (round-8 audit finding 3)", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  function detail(status: BatchDetail["batch"]["status"]): BatchDetail {
    return {
      batch: {
        id: "batch-1",
        filename: "cellar.csv",
        status,
        total_rows: 1,
        created_at: "2026-08-27T00:00:00.000Z",
        reverted_at: status === "reverted" ? "2026-08-27T00:00:01.000Z" : null,
      },
      rows: [
        {
          id: "row-1",
          row_number: 1,
          raw: { producer: "Domaine A", name: "Cuvee 1" },
          row_state: "valid",
          validation_errors: [],
          lwin_status: "matched",
          lwin_id: "lwin-1",
          lwin_score: 0.9,
          cost_status: "present",
          resolution: "auto",
          manual_unit_cost: null,
          apply_status: "not_applied",
        },
      ],
    };
  }

  function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }

  it("makes exactly ONE apply call, stops the loop, and surfaces the reverted banner via the next refresh — never a futile retry loop", async () => {
    const applyCalls: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/apply") && init?.method === "POST") {
          applyCalls.push(url);
          return jsonResponse(200, {
            processed: [],
            status: "created",
            // The batch was reverted (e.g. by a concurrent reconciliation
            // cleanup) before this apply chunk ever ran — eligibleNotApplied
            // is still 1, exactly the case that used to loop forever.
            batchStatus: "reverted",
            counts: { total: 1, applied: 0, excluded: 0, pending: 0, eligibleNotApplied: 1 },
            done: true,
          });
        }
        if (url === "/api/import/batches/batch-1") {
          return jsonResponse(200, detail("reverted"));
        }
        throw new Error(`unexpected fetch ${url}`);
      }),
    );

    function Harness() {
      const [batch, setBatch] = useState<BatchDetail>(detail("created"));
      return <BatchStep batch={batch} setBatch={setBatch} onDone={() => {}} />;
    }

    const { container } = await mount(<Harness />);
    const applyButton = findButton(container, /Apply \d+ row/);
    expect(applyButton).toBeTruthy();

    await click(applyButton!);

    // Exactly one apply call — the loop stopped the instant it saw
    // batchStatus "reverted", never retrying up to its own 200-call guard.
    expect(applyCalls).toHaveLength(1);
    // The refresh after the loop pulled the batch's real (reverted) state,
    // so the existing reverted-batch banner now renders and Apply is gone.
    expect(container.textContent).toContain("This import batch was reverted. Its rows were not imported");
    expect(findButton(container, /Apply \d+ row/)).toBeFalsy();
  });

  async function mount(element: ReactElement) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.push(root);
    await act(async () => root.render(element));
    return { container, root };
  }

  async function click(element: HTMLElement) {
    await act(async () => element.click());
  }
});

describe("ImportClient — dragging in and pasting reach the same handler as the picker", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  function fileEvent(type: string, files: File[], types: string[] = ["Files"]) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const transfer = {
      items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
      files,
      types,
      dropEffect: "none",
    };
    Object.defineProperty(event, type === "paste" ? "clipboardData" : "dataTransfer", { value: transfer });
    return event;
  }

  async function mountUpload(): Promise<HTMLElement> {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ batches: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.push(root);
    await act(async () => root.render(<ImportClient />));
    return container;
  }

  async function drop(files: File[], type = "drop"): Promise<Event> {
    const event = fileEvent(type, files);
    await act(async () => {
      window.dispatchEvent(event);
      // countPreviewUnits reads file.arrayBuffer() before settling.
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    return event;
  }

  const csv = (name = "cellar.csv") =>
    new File(["producer,wine\nA,B\n"], name, { type: "text/csv" });

  it("selects a dropped CSV, showing its name exactly as the picker would", async () => {
    const container = await mountUpload();

    await drop([csv()]);

    expect(container.textContent).toContain("cellar.csv");
  });

  it("selects a pasted CSV", async () => {
    const container = await mountUpload();

    await drop([csv("pasted-cellar.csv")], "paste");

    expect(container.textContent).toContain("pasted-cellar.csv");
  });

  it("takes the first of several dropped files and says which ones it ignored", async () => {
    const container = await mountUpload();

    await drop([csv("first.csv"), csv("second.csv"), csv("third.csv")]);

    expect(container.textContent).toContain("first.csv");
    // Silently importing one file of three is the kind of partial import
    // nobody notices until the counts come out wrong.
    expect(container.textContent).toContain("the other 2 were not read");
  });

  it("says nothing about ignored files when only one was dropped", async () => {
    const container = await mountUpload();

    await drop([csv()]);

    expect(container.textContent).not.toContain("were not read");
  });

  it("prevents the browser navigating away, which would abandon the import screen", async () => {
    await mountUpload();

    const event = await drop([csv()]);

    expect(event.defaultPrevented).toBe(true);
  });

  it("ignores a drop while a spreadsheet is still being read", async () => {
    const container = await mountUpload();
    // A conversion that never resolves holds the screen in its reading state.
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));

    await drop([new File(["PK"], "first.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })]);
    expect(container.textContent).toContain("Reading spreadsheet…");

    await drop([csv("late-arrival.csv")]);

    expect(container.textContent).not.toContain("late-arrival.csv");
    expect(container.textContent).toContain("Reading spreadsheet…");
  });

  it("ignores a drop while the file already chosen is being previewed", async () => {
    const container = await mountUpload();
    await drop([csv("chosen.csv")]);

    // A preview that never resolves holds the screen mid-request. A drop
    // landing here would swap the file out from under a preview in flight.
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const previewButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Preview import",
    );
    expect(previewButton).toBeTruthy();
    await act(async () => {
      previewButton!.click();
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(container.textContent).toContain("Reading file…");

    await drop([csv("late-arrival.csv")]);

    expect(container.textContent).not.toContain("late-arrival.csv");
    expect(container.textContent).toContain("chosen.csv");
  });

  it("hands an .xlsx to the same server conversion the picker uses", async () => {
    const container = await mountUpload();
    const convert = vi.fn(
      async (input: RequestInfo | URL) =>
        new Response(
          JSON.stringify({ csv: "producer,wine\nA,B\n", sheetName: "Sheet1", rowCount: 1, sheetCount: 1, requested: String(input) }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", convert);

    await drop([new File(["PK"], "cellar.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })]);

    expect(convert).toHaveBeenCalled();
    expect(String(convert.mock.calls[0][0])).toBe("/api/import/convert");
    expect(container.textContent).toContain("cellar.csv");
  });
});
