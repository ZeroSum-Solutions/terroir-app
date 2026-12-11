let sessionSenderId: string | undefined;
function sessionSender(): string { return sessionSenderId ??= crypto.randomUUID(); }

/** Route owners may refuse a transition if their recovery store cannot retain it. */
export function requestWorkspaceNavigation(destination: string): boolean {
  return window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", {
    cancelable: true, detail: { destination },
  }));
}

export function announcePilotSessionChange(): void {
  window.dispatchEvent(new Event("terroir:session-changed"));
  try {
    const channel = new BroadcastChannel("terroir-session");
    channel.postMessage({ type: "session-changed", sender: sessionSender() });
    channel.close();
  } catch { /* Revalidation on returning to the tab also covers unavailable channels. */ }
}

/** Install once in the pilot layout; route owners share the local session event. */
export function installPilotSessionBridge(): () => void {
  let channel: BroadcastChannel | undefined;
  const notify = () => window.dispatchEvent(new Event("terroir:session-changed"));
  const visible = () => { if (document.visibilityState === "visible") window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); };
  try {
    channel = new BroadcastChannel("terroir-session");
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (event.data && typeof event.data === "object" && "type" in event.data && event.data.type === "session-changed"
        && "sender" in event.data && typeof event.data.sender === "string" && event.data.sender !== sessionSender()) notify();
    };
  } catch { /* Visibility revalidation remains available. */ }
  document.addEventListener("visibilitychange", visible);
  return () => { channel?.close(); document.removeEventListener("visibilitychange", visible); };
}

/** Only this exact local bridge reason permits hidden-memory revalidation. */
export function isPilotVisibilityCheck(event: Event): boolean {
  return event instanceof CustomEvent && event.detail?.reason === "visibility";
}
