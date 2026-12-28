let sessionSenderId: string | undefined;
function sessionSender(): string { return sessionSenderId ??= crypto.randomUUID(); }

/** Route owners may refuse a transition if their recovery store cannot retain it. `asked`: Ask has already said what it would lose, and the person goes anyway. */
export function requestWorkspaceNavigation(destination: string, { asked = false } = {}): boolean {
  return window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", {
    cancelable: true, detail: asked ? { destination, asked } : { destination },
  }));
}

export function announcePilotSessionChange(): void {
  window.dispatchEvent(new Event("terroir:session-changed"));
  tellOtherTabs("session-changed");
}

/** Has every other tab ask the server who is signed in. One that still shows the right person keeps what it holds. */
export function askOtherTabsToRecheck(): void {
  tellOtherTabs("account-recheck");
}

function tellOtherTabs(type: "session-changed" | "account-recheck"): void {
  try {
    const channel = new BroadcastChannel("terroir-session");
    channel.postMessage({ type, sender: sessionSender() });
    channel.close();
  } catch { /* Revalidation on returning to the tab also covers unavailable channels. */ }
}

/** Has this page revalidate without forgetting who it is about, as a return to the tab does. */
export function requestPilotVisibilityCheck(): void {
  window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } }));
}

/** A read has just been answered with 401: nobody is signed in. Every screen's reads say so, whatever the screen does with it. */
export const SIGNED_OUT_EVENT = "terroir:signed-out";

/** Install once in the pilot layout; route owners share the local session event. */
export function installPilotSessionBridge(): () => void {
  let channel: BroadcastChannel | undefined;
  const notify = () => window.dispatchEvent(new Event("terroir:session-changed"));
  const visible = () => { if (document.visibilityState === "visible") requestPilotVisibilityCheck(); };
  try {
    channel = new BroadcastChannel("terroir-session");
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (!event.data || typeof event.data !== "object" || !("type" in event.data) || !("sender" in event.data)
        || typeof event.data.sender !== "string" || event.data.sender === sessionSender()) return;
      if (event.data.type === "session-changed") notify();
      else if (event.data.type === "account-recheck") requestPilotVisibilityCheck();
    };
  } catch { /* Visibility revalidation remains available. */ }
  document.addEventListener("visibilitychange", visible);
  return () => { channel?.close(); document.removeEventListener("visibilitychange", visible); };
}

/** Only this exact local bridge reason permits hidden-memory revalidation. */
export function isPilotVisibilityCheck(event: Event): boolean {
  return event instanceof CustomEvent && event.detail?.reason === "visibility";
}
