import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
const { load } = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("./recovery-api", () => ({ loadRecoveryOverview: load }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const { RecoveryOverview } = await import("./recovery-overview");
const context: WorkspaceContext = { kind: "personal", tenantId: "00000000-0000-4000-8000-000000000001", tenantName: "Owner", venueId: null, capabilities: { collection: true, service: false, count: false, receive: false, correct: false } };
const roots: Root[] = [];
beforeEach(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; load.mockReset(); });
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; });
describe("recovery panel rejection boundary", () => {
  it("shows unavailable after unexpected rejection and retains an explicit recheck", async () => {
    load.mockRejectedValueOnce(new Error("private error payload")).mockResolvedValueOnce([{ label: "Collection", href: `/pilot/collection?tenantId=${context.tenantId}`, status: "unknown", message: "Recovery needs review." }]);
    const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(<RecoveryOverview context={context} />));
    expect(load).not.toHaveBeenCalled(); await act(async () => container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click());
    expect(container.textContent).toContain("Recovery overview is unavailable"); expect(container.textContent).not.toContain("private error payload");
    const persistentStatus = container.querySelector('[aria-live="polite"]');
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "Recheck recovery overview")!.click());
    expect(container.textContent).toContain("Recovery needs review."); expect(container.querySelector('[aria-live="polite"]')).toBe(persistentStatus); expect(container.querySelector('a[href^="/pilot/collection"]')).not.toBeNull();
  });
});
