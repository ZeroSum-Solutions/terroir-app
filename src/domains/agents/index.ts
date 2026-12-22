export * from "./proposal";
export * from "./conversation/count-words";
export type { ProposalDesk, ProposalDraft, ProposalWriter, VenueScope } from "./ports";
export { RECEIVING_ROLE, proposeReceiving, receivingIntentSchema, type ReceivingIntent } from "./receiving-role";
