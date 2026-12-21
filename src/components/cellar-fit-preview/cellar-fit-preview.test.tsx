import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SYNTHETIC_KNOWN_DIAMOND_RACK } from "@/domains/cellar-fit-preview";
import { CellarFitPreview } from "./cellar-fit-preview";

const reactTestEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const previousActEnvironment = reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT;

beforeAll(() => {
  reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(() => {
  reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

describe("CellarFitPreview", () => {
  const mountedRoots: Root[] = [];

  afterEach(async () => {
    for (const root of mountedRoots.splice(0)) {
      await act(async () => root.unmount());
    }
    document.body.innerHTML = "";
  });

  it("renders the synthetic known diamond rack with read-only notice, LiDAR badge, and inspectable local bins", async () => {
    const { container } = await mount(<CellarFitPreview />);

    expect(container.textContent).toContain(
      "Read-only preview — does not create venue places or move stock",
    );
    expect(container.textContent).toContain("Rack known");
    expect(container.textContent).toContain("Scale: LiDAR");
    expect(container.textContent).toContain("Origin: wall_left_end");

    const binButtons = [
      ...container.querySelectorAll<HTMLButtonElement>("[data-preview-bin-id]"),
    ];
    expect(binButtons).toHaveLength(8);
    expect(binButtons[0]?.getAttribute("data-preview-bin-id")).toBe("preview-bin-1");
    expect(binButtons[0]?.className).toContain("min-h-11");

    // Inspecting a bin updates the read-only inspector with local preview ID & coordinates.
    await click(binButtons[2]!);
    const inspector = container.querySelector('[data-testid="selected-bin-inspector"]');
    expect(inspector?.textContent).toContain("preview-bin-3");
    expect(inspector?.textContent).toContain("D3");
    expect(inspector?.textContent).toContain("1.26m, 1.25m");
  });

  it("switches to the iOS unknown sample with zero selectable bins and honest explanation", async () => {
    const { container } = await mount(<CellarFitPreview />);

    const unknownTab = findButton(container, "iOS unknown sample");
    expect(unknownTab.className).toContain("min-h-11");
    await click(unknownTab);

    expect(container.querySelectorAll("[data-preview-bin-id]")).toHaveLength(0);
    expect(container.textContent).toContain("Rack unknown");
    expect(container.textContent).toContain("Scale: Unknown");
    expect(container.textContent).toContain("No selectable candidate bins");
    expect(container.textContent).toContain("Why this view cannot publish bins");
    expect(
      container.querySelector('[data-testid="fit-unknown-empty-state"]')?.textContent,
    ).toContain("No rack family");
  });

  it("fails closed cleanly with an error banner when pasted fit.json is invalid", async () => {
    const { container } = await mount(<CellarFitPreview />);

    await click(findButton(container, "Paste fit.json"));
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="fit.json snippet"]',
    )!;
    await setTextareaValue(textarea, "{ invalid json :::");
    await click(findButton(container, "Load fit.json"));

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Unable to load fit.json preview");
    expect(alert?.textContent).toContain("Invalid fit.json syntax");
    expect(container.querySelectorAll("[data-preview-bin-id]")).toHaveLength(0);
  });

  it("fails closed when pasted JSON violates the unknown-rack contract", async () => {
    const { container } = await mount(<CellarFitPreview />);

    await click(findButton(container, "Paste fit.json"));
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="fit.json snippet"]',
    )!;
    await setTextareaValue(
      textarea,
      JSON.stringify({
        version: 1,
        rack: { type: "unknown" },
        bins: [{ id: "D1", kind: "diamond", x: 0.4, z: 0.9 }],
      }),
    );
    await click(findButton(container, "Load fit.json"));

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain(
      "Unknown rack results must not publish candidate bins",
    );
    expect(container.querySelectorAll("[data-preview-bin-id]")).toHaveLength(0);
  });

  it("loads a pasted ambiguous fit.json snippet and renders ambiguity & scale banners", async () => {
    const { container } = await mount(<CellarFitPreview />);

    const ambiguousSnippet = {
      ...SYNTHETIC_KNOWN_DIAMOND_RACK,
      scale_source: "prior_camera_height",
      rack: {
        ...SYNTHETIC_KNOWN_DIAMOND_RACK.rack,
        params: {
          ...SYNTHETIC_KNOWN_DIAMOND_RACK.rack.params,
          withheld: ["diamond_columns"],
          not_observed: ["right_end"],
        },
        ambiguous: [
          {
            param: "peak_period",
            alternatives: [2, 3],
            rule: "shorter period kept as a prior",
          },
        ],
      },
      bins: SYNTHETIC_KNOWN_DIAMOND_RACK.bins.slice(0, 2),
    };

    await click(findButton(container, "Paste fit.json"));
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="fit.json snippet"]',
    )!;
    await setTextareaValue(textarea, JSON.stringify(ambiguousSnippet));
    await click(findButton(container, "Load fit.json"));

    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("Rack ambiguous");
    expect(container.textContent).toContain("Scale: Assumed prior");
    expect(container.textContent).toContain("Ambiguity & withheld geometry");
    expect(container.textContent).toContain("peak_period");
    expect(container.querySelectorAll("[data-preview-bin-id]")).toHaveLength(2);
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

function findButton(root: ParentNode, label: string): HTMLButtonElement {
  const match = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Button not found: ${label}`);
  return match;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

async function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!
      .set!.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
