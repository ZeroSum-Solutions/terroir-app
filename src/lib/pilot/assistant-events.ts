export type ProposalChangedScope = {
  businessId: string;
  venueId: string;
};

export const PROPOSAL_CHANGED_EVENT = "terroir:proposal-changed";
export const OPEN_ASSISTANT_EVENT = "terroir:open-assistant";

/** Notify open pilot screens that an agent proposal changed state in this venue. */
export function emitProposalChanged(scope: ProposalChangedScope): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<ProposalChangedScope>(PROPOSAL_CHANGED_EVENT, {
      detail: { businessId: scope.businessId, venueId: scope.venueId },
    }),
  );
}

/** Subscribe to venue proposal state changes emitted by Ask Terroir or Today. */
export function onProposalChanged(
  listener: (scope: ProposalChangedScope) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<ProposalChangedScope | undefined>).detail;
    if (
      detail
      && typeof detail.businessId === "string"
      && detail.businessId.length > 0
      && typeof detail.venueId === "string"
      && detail.venueId.length > 0
    ) {
      listener({ businessId: detail.businessId, venueId: detail.venueId });
    }
  };
  window.addEventListener(PROPOSAL_CHANGED_EVENT, handler);
  return () => window.removeEventListener(PROPOSAL_CHANGED_EVENT, handler);
}

/** Request the shared pilot Ask Terroir drawer to open. */
export function requestOpenAssistant(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_ASSISTANT_EVENT));
}

/** Subscribe to requests to open the shared pilot Ask Terroir drawer. */
export function onOpenAssistant(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => {
    listener();
  };
  window.addEventListener(OPEN_ASSISTANT_EVENT, handler);
  return () => window.removeEventListener(OPEN_ASSISTANT_EVENT, handler);
}
