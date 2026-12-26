import { describe, expect, it, vi } from "vitest";
import { ageReturnPath, askForAge } from "./age-visit";

const NEXT = "/pilot/wines?id=example#notes";

describe("the way there and back", () => {
  it.each([undefined, ["/pilot/wines", "/pilot/feed"], "", "/login", "//evil.example", "https://evil.example/pilot", "/pilot/../login", "/pilot/%2e%2e/login", "/api/pilot/age", "/pilot/age", "/pilot/./age?next=/pilot/wines", "/pilot/nowhere", "/pilots", "/pilot@evil.example", "/pilot\\..\\login", "/pilot/\n../login"])("refuses %s", (next) => {
    expect(ageReturnPath(next)).toBe("/pilot");
  });
  it.each([NEXT, "/pilot", "/pilot/feed/post?id=1", "/pilot/clubs?q=caf%C3%A9+noir", "/pilot/wines?q=100%", "/pilot/wines?q=Barolo%0ACannubi", "/pilot/wines?q=a%5Cb#50%", "/pilot/wines?q=//evil.example"])("returns to %s", (next) => expect(ageReturnPath(next)).toBe(next));
  it("opens the age page for the age refusal only, with this exact address", () => {
    window.history.replaceState(null, "", NEXT);
    const replace = vi.fn<(href: string) => void>();
    expect(askForAge("PEOPLE_AGE_NEEDED", { replace })).toBe(false); expect(askForAge(undefined, { replace })).toBe(false);
    expect(replace).not.toHaveBeenCalled();
    expect(askForAge("age_needed", { replace })).toBe(true);
    expect(ageReturnPath(new URL(replace.mock.calls[0][0], "https://x.invalid").searchParams.get("next"))).toBe(NEXT);
  });
  it("stays when the screen holds unsaved work", () => {
    const replace = vi.fn();
    const hold = (event: Event) => event.preventDefault();
    window.addEventListener("terroir:workspace-navigation", hold);
    try { expect(askForAge("age_needed", { replace })).toBe(false); expect(replace).not.toHaveBeenCalled(); }
    finally { window.removeEventListener("terroir:workspace-navigation", hold); }
  });
});
