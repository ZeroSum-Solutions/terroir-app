import type { CustodyScope } from "@/domains/custody/contract";
import { countRequestMatchesForm } from "@/domains/custody/count-attempt";
import { countFormKey, readCountRecoverySnapshot, readLegacyAmbiguousForm, type CountForm } from "@/domains/custody/count-form";
import { isDeviceFull } from "@/domains/custody/count-storage-room";
import { matchingCountSlice, readCountPlan } from "@/domains/custody/count-plan-recovery";
import { readPhysicalJournalSnapshot, type RecoveryStorage } from "@/domains/custody/physical-recovery";
import { canonicalPhysicalRequest, type PhysicalRequest } from "@/domains/custody/physical-request";
import { operationStorage } from "../service/use-physical-operation";
import { countOutsideKey } from "./count-outside";
import { countLines, countProgress, countReviewKey, readCountReviews } from "./count-progress";

/** An older count whose numbers can't be read without guessing. It can be set aside as it is. */
export const isOlderCount = (error: unknown) => error instanceof Error && error.message === "ambiguous_legacy_count_locations";
export function recoveryMessage(error: unknown): string {
  return isDeviceFull(error) ? "This browser has no room left to save the new count. Nothing was recorded. Reload the page to try again, or count on another device."
    : isOlderCount(error)
    ? "This older count saved one number for a wine kept in more than one place, so it can’t be recorded. Nothing was changed. Set it aside to start a new count: its numbers stay saved on this device, exactly as they are."
    : "The count saved on this device couldn’t be read, so it can’t be recorded. Nothing was changed. Reload the page.";
}

/** The card of the count says what can still be done with it: that depends on whether it was sent. */
export const CLOSED = "This count was closed. Its numbers are kept for reading only.";

/** This exact request is saved as sent and still unanswered. Sending it again only finds out what became of it. */
function awaitingAnswer(storage: RecoveryStorage, request: PhysicalRequest): boolean {
  const journal = readPhysicalJournalSnapshot(storage, request.actorUserId, request.scope, "count").journal;
  return (journal?.status === "uncertain" || journal?.status === "prepared") && journal.canonicalRequest === canonicalPhysicalRequest(request);
}
/**
 * Captures what this device had saved when a request was prepared. The returned check runs again just before
 * sending and refuses when the person, the edits, the saved numbers, the ticks or the plan changed since.
 */
export function createCountRequestGuard({ request, expectedPlanRaw, actorUserId, scope, form, currentFormRetained, current, editEpoch }: {
  request: PhysicalRequest; expectedPlanRaw: string | null; actorUserId: string; scope: CustodyScope; form: CountForm | null;
  currentFormRetained: () => boolean; current: () => boolean; editEpoch: () => number;
}) {
  if (!current()) return () => false;
  const storage = operationStorage();
  const expectedEditEpoch = editEpoch();
  let expectedRetiredRaw: string | null; let expectedReviews: string | null; let expectedOutside: string | null;
  try {
    expectedRetiredRaw = storage?.getItem(`${countFormKey(actorUserId, scope)}:retired`) ?? null;
    expectedReviews = form ? storage?.getItem(countReviewKey(form)) ?? null : null;
    expectedOutside = form ? storage?.getItem(countOutsideKey(form)) ?? null : null;
  } catch { return () => false; }
  return (outgoing:PhysicalRequest=request) => {
    const request=outgoing;
    try {
      if (!current()) return false;
      if (editEpoch() !== expectedEditEpoch || !storage || storage.getItem(`${countFormKey(actorUserId, scope)}:retired`) !== expectedRetiredRaw) return false;
      // Its numbers are gone from this device, or belong to an older count that can't be read: the sent ones are all there is to check.
      if (request.action === "count" && !form && awaitingAnswer(storage, request)) return storage.getItem(countFormKey(actorUserId, scope)) === null || readLegacyAmbiguousForm(storage, actorUserId, scope) !== null;
      const saved = readCountRecoverySnapshot(storage, actorUserId, scope);
      if (request.action === "begin_count") {
        if (saved.form || saved.retired) return false;
        if (request.command.version === 1) return true;
        const plan = readCountPlan(storage, actorUserId, scope);
        const slice = plan.plan?.slices[plan.plan.currentIndex];
        return plan.raw === expectedPlanRaw && !!slice && (slice.reviewed || awaitingAnswer(storage, request)) && slice.status === "planned"
          && slice.beginOperationKey === request.operationKey && JSON.stringify(slice.selector) === JSON.stringify(request.command);
      }
      if (request.action !== "count" || !form || !countRequestMatchesForm(form,request) || !currentFormRetained()
        || saved.form?.session.sessionId !== request.command.sessionId) return false;
      // Closed here while it was on its way: it still needs its answer, and there is no tick or plan part left to compare.
      if (saved.retired) return awaitingAnswer(storage, request);
      if (storage.getItem(countReviewKey(form)) !== expectedReviews || storage.getItem(countOutsideKey(form)) !== expectedOutside
        || !countProgress(countLines(form, readCountReviews(storage, form))).complete) return false;
      if (form.session.version === 2) {
        const plan = readCountPlan(storage, actorUserId, scope);
        return plan.raw === expectedPlanRaw && !!plan.plan && matchingCountSlice(plan.plan, form.session).countOperationKey === request.operationKey;
      }
      return true;
    } catch { return false; }
  };
}
