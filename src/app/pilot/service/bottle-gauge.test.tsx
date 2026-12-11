import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BottleGauge } from "./bottle-gauge";

describe("recorded bottle volume presentation", () => {
  it("announces the real volume and fills the captured bottle proportion", () => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(<BottleGauge remainingMl={375} capacityMl={750} />);
    const gauge = container.querySelector('[role="meter"]')!;
    expect(gauge.getAttribute("aria-valuenow")).toBe("375");
    expect(gauge.getAttribute("aria-valuemax")).toBe("750");
    expect(gauge.getAttribute("aria-valuetext")).toBe("375 of 750 ml remaining");
    expect(container.querySelector<HTMLElement>("[style]")!.style.transform).toBe("scaleY(0.5)");
  });
  it("shows an empty bottle with zero remaining, without an invented wine classification", () => {
    const html = renderToStaticMarkup(<BottleGauge remainingMl={0} capacityMl={375} />);
    expect(html).toContain('aria-valuetext="0 of 375 ml remaining"');
    expect(html).toContain("scaleY(0)");
    expect(html).not.toMatch(/red wine|white wine|sparkling wine/);
  });
});
