import type { CustodyScope } from "@/domains/custody/contract";
import { countRequestMatchesForm } from "@/domains/custody/count-attempt";
import { countFormKey, readCountRecoverySnapshot, type CountForm } from "@/domains/custody/count-form";
import { matchingCountSlice, readCountPlan } from "@/domains/custody/count-plan-recovery";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import { operationStorage } from "../service/use-physical-operation";
import { countOutsideKey } from "./count-outside";
import { countLines, countProgress, countReviewKey, readCountReviews } from "./count-progress";

export function recoveryMessage(error: unknown): string {
  return error instanceof Error && error.message === "ambiguous_legacy_count_locations"
    ? "This older count saved one number for a wine kept in more than one place, so it can’t be recorded, and a new count can’t start on this device while it’s here. Nothing was changed. Count on another device for now."
    : "The count saved on this device couldn’t be read, so it can’t be recorded. Nothing was changed. Reload the page.";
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
      const saved = readCountRecoverySnapshot(storage, actorUserId, scope);
      if (request.action === "begin_count") {
        if (saved.form || saved.retired) return false;
        if (request.command.version === 1) return true;
        const plan = readCountPlan(storage, actorUserId, scope);
        const slice = plan.plan?.slices[plan.plan.currentIndex];
        return plan.raw === expectedPlanRaw && !!slice && slice.reviewed && slice.status === "planned"
          && slice.beginOperationKey === request.operationKey && JSON.stringify(slice.selector) === JSON.stringify(request.command);
      }
      if (request.action !== "count" || !form || !countRequestMatchesForm(form,request) || saved.retired || !currentFormRetained()
        || saved.form?.session.sessionId !== request.command.sessionId
        || storage.getItem(countReviewKey(form)) !== expectedReviews || storage.getItem(countOutsideKey(form)) !== expectedOutside
        || !countProgress(countLines(form, readCountReviews(storage, form))).complete) return false;
      if (form.session.version === 2) {
        const plan = readCountPlan(storage, actorUserId, scope);
        return plan.raw === expectedPlanRaw && !!plan.plan && matchingCountSlice(plan.plan, form.session).countOperationKey === request.operationKey;
      }
      return true;
    } catch { return false; }
  };
}
