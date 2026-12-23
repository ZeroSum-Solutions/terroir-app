import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WeightPourReviewCard, type WeightPourReviewCardProps } from "./index";

// The calculator hashes with crypto.subtle, which finishes on its own thread, so a fixed number of ticks is a guess.
const running = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock("@/domains/custody/weight/proposal", async (original) => {
  const real = await original<typeof import("@/domains/custody/weight/proposal")>();
  return { ...real, proposeWeightPour: (...args: Parameters<typeof real.proposeWeightPour>) => {
    const result = real.proposeWeightPour(...args);
    running.push(result);
    return result;
  } };
});

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotion(props: Record<string, unknown>) {
    const { children, whileTap: _w, transition: _t, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button") } };
});

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const scope = { actorId: id(1), tenantId: id(2), venueId: id(3) };
const bottleId = id(10);
const bottle = {
  tenantId: scope.tenantId,
  venueId: scope.venueId,
  bottleId,
  lotId: id(4),
  wineId: id(5),
  capturedCapacityMl: 750,
  remainingMl: 750,
  stateVersion: 3,
  status: "open" as const,
};
const sealedBaseline = {
  kind: "sealed" as const,
  bottleId,
  recordedSealed: true,
  statedMl: 750,
  sealedDg: 12_525,
  corkAndCapsuleDg: 100,
};
const priorReading = { readingId: id(11), bottleId, grams: "1252.5", closureDg: 100 };

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: false, media: "", onchange: null, addEventListener: vi.fn(),
    removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function renderCard(overrides: Partial<WeightPourReviewCardProps> = {}) {
  const onApplyManualMl = vi.fn();
  const props: WeightPourReviewCardProps = {
    scope,
    bottle,
    bottleLabel: "Domaine Alpha · Reserve Barolo · 2020",
    wineType: "dry",
    baseline: sealedBaseline,
    previous: priorReading,
    onApplyManualMl,
    ...overrides,
  };
  await act(async () => {
    root.render(<WeightPourReviewCard {...props} />);
  });
  return { onApplyManualMl };
}

async function typeGrams(value: string) {
  const input = container.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { await Promise.allSettled(running.splice(0)); });
}

const findButton = (match: RegExp) => [...container.querySelectorAll("button")].find((btn) => match.test(btn.textContent ?? ""));

describe("WeightPourReviewCard", () => {
  it("computes live pour ml, discloses nominal density honestly, confirms via onApplyManualMl, and resets cleanly", async () => {
    const { onApplyManualMl } = await renderCard();
    const applyBefore = findButton(/^Apply/)!;
    expect(applyBefore.disabled).toBe(true);

    await typeGrams("1094");

    const text = container.textContent ?? "";
    expect(text).toContain("Proposed pour: 150 ml");
    expect(text).toContain("Remaining: 600 ml");
    expect(text).toContain("Nominal dry density (0.99 g/ml, 990 mg/ml");
    expect(text).toContain("uncalibrated estimate");

    const applyButton = findButton(/^Apply 150 ml pour$/)!;
    expect(applyButton.disabled).toBe(false);
    await act(async () => applyButton.click());
    expect(onApplyManualMl).toHaveBeenCalledTimes(1);
    expect(onApplyManualMl).toHaveBeenCalledWith(150);

    await act(async () => findButton(/^Reset$/)!.click());
    expect(container.querySelector("input")!.value).toBe("");
    expect(container.textContent).not.toContain("Proposed pour:");
    expect(findButton(/^Apply/)!.disabled).toBe(true);
  });

  it("shows explicit change-only and manual-ml fallback notices for unknown density and missing baseline", async () => {
    const { onApplyManualMl } = await renderCard({ wineType: "unknown" });
    expect(container.textContent).toContain("Wine density is unknown");

    await typeGrams("1094");
    const status = container.querySelector("[role=status]")?.textContent ?? "";
    expect(status).toContain("158.5 g");
    expect(status).toContain("change-only");
    expect(status).toContain("manual ml pour");
    expect(findButton(/^Apply/)!.disabled).toBe(true);
    expect(onApplyManualMl).not.toHaveBeenCalled();

    await renderCard({ wineType: "dry", baseline: null });
    await typeGrams("1094");
    const missingStatus = container.querySelector("[role=status]")?.textContent ?? "";
    expect(missingStatus).toContain("No tare or sealed baseline");
    expect(missingStatus).toContain("manual ml pour");
    expect(findButton(/^Apply/)!.disabled).toBe(true);
  });

  it("rejects heavier-than-prior and invalid readings and keeps Apply disabled", async () => {
    const { onApplyManualMl } = await renderCard();

    await typeGrams("1260");
    expect(container.querySelector("[role=alert]")?.textContent).toContain("heavier than the prior reading");
    expect(findButton(/^Apply/)!.disabled).toBe(true);

    await typeGrams("1094.25");
    expect(container.querySelector("[role=alert]")?.textContent).toContain("at most one decimal place");
    expect(findButton(/^Apply/)!.disabled).toBe(true);

    await typeGrams("-50");
    expect(container.querySelector("[role=alert]")?.textContent).toContain("valid positive weight");
    expect(findButton(/^Apply/)!.disabled).toBe(true);
    expect(onApplyManualMl).not.toHaveBeenCalled();
  });
});
