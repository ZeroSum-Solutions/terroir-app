// @vitest-environment node
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import GlobalError from "./global-error";

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

const render = (digest?: string) => renderToStaticMarkup(createElement(GlobalError, { error: Object.assign(new Error("secret text"), { digest }) }));

describe("global error screen", () => {
  it("does not claim that anyone was notified", () => {
    const html = render();
    expect(html).not.toMatch(/notified|Reference:|secret text/);
    expect(html).toContain("tell whoever looks after Terroir");
  });

  it("shows only a hash digest as the reference", () => {
    expect(render("2338461731")).toContain("2338461731");
    expect(render("guest@example.test")).not.toMatch(/guest@example|Reference:/);
  });
});
