import { act, createElement, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PilotError from "../error";
import PilotLoading from "../loading";
import PilotNotFound from "../not-found";

vi.mock("next/link", () => ({
  default: ({
    children,
    ...props
  }: Record<string, unknown>) =>
    createElement("a", props, children as ReactNode),
}));

const roots: Root[] = [];

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.innerHTML = "";
});

async function mount(element: ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  return container;
}

describe("Pilot App Router boundaries", () => {
  it("renders an accessible loading skeleton with Terroir surface and ink tokens", async () => {
    const container = await mount(<PilotLoading />);
    const main = container.querySelector("main");
    const status = container.querySelector('[role="status"]');

    expect(main?.className).toContain("bg-surface");
    expect(main?.className).toContain("text-ink");
    expect(status).not.toBeNull();
    expect(status?.getAttribute("aria-busy")).toBe("true");
    expect(status?.textContent).toContain("Loading your wine workspace");
  });

  it("renders plain-language recovery guidance, reassures draft safety, invokes reset, and links to /pilot", async () => {
    const reset = vi.fn();
    const error = Object.assign(
      new Error("SENSITIVE_DB_URL=postgres://user:pass@secret.internal/db"),
      {
        stack:
          "Error: boom\n    at secretHandler (/srv/app/src/internal/db.ts:91:14)",
        digest: "sk-live-digest-secret-999",
      },
    );

    const container = await mount(<PilotError error={error} reset={reset} />);
    const text = container.textContent ?? "";
    const html = container.innerHTML;

    // Plain-language recovery + browser-retained draft reassurance
    expect(text).toContain("Any delivery, pour or count you had started is still saved");
    expect(text).toContain("Nothing was sent without you");

    // 44px Try again button invokes reset()
    const retryButton = container.querySelector("button");
    expect(retryButton?.textContent).toBe("Try again");
    expect(retryButton?.className).toContain("min-h-11");
    await act(async () => {
      retryButton?.click();
    });
    expect(reset).toHaveBeenCalledTimes(1);

    // Link back to /pilot
    const backLink = container.querySelector('a[href="/pilot"]');
    expect(backLink).not.toBeNull();
    expect(backLink?.className).toContain("min-h-11");

    // Zero raw stack trace, message, or secret leakage
    expect(html).not.toContain("SENSITIVE_DB_URL");
    expect(html).not.toContain("postgres://");
    expect(html).not.toContain("secretHandler");
    expect(html).not.toContain("/srv/app/src/internal/db.ts");
    expect(html).not.toContain("sk-live-digest-secret-999");
    expect(text).not.toContain("give this reference");
  });

  it("shows Next's hash digest as a reference to quote", async () => {
    const error = Object.assign(new Error("private cause"), { digest: "2338461731" });
    const container = await mount(<PilotError error={error} reset={() => {}} />);
    expect(container.textContent).toContain("give this reference to whoever looks after Terroir for you: 2338461731");
    expect(container.innerHTML).not.toContain("private cause");
  });

  it("renders a clean 404 screen with links back to /pilot and /pilot/today", async () => {
    const container = await mount(<PilotNotFound />);
    const main = container.querySelector("main");

    expect(main?.className).toContain("bg-surface");
    expect(main?.className).toContain("text-ink");
    expect(container.textContent).toContain("404");
    expect(container.textContent).toContain("not found");

    const pilotLink = container.querySelector('a[href="/pilot"]');
    const todayLink = container.querySelector('a[href="/pilot/today"]');
    expect(pilotLink).not.toBeNull();
    expect(todayLink).not.toBeNull();
    expect(pilotLink?.className).toContain("min-h-11");
    expect(todayLink?.className).toContain("min-h-11");
  });
});
