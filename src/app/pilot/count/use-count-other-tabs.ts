import { useEffect, type RefObject } from "react";
import { countFormKey, isCountSessionRetired, readCountForm, type CountForm } from "@/domains/custody/count-form";
import { operationStorage } from "../service/use-physical-operation";
import { countOutsideKey, readOutsideSeen, type OutsideSeen } from "./count-outside";
import { countReviewKey, readCountReviewSnapshot, type CountReviewSnapshot } from "./count-progress";

/** Another tab saved something about this count. Ticks are taken over; other numbers stop this tab until it is reloaded. */
export function useCountOtherTabs({ form, generation, identityCurrent, setStorageBlocked, setReviewsReady, setRetired, setReviews, setOutsideSeen, say }: {
  form: CountForm | null; generation: RefObject<number>; identityCurrent: (epoch: number) => boolean; setStorageBlocked: (blocked: boolean) => void;
  setReviewsReady: (binding: null) => void; setRetired: (retired: boolean) => void; setReviews: (reviews: CountReviewSnapshot) => void;
  setOutsideSeen: (seen: OutsideSeen) => void; say: (notice: { message: string; tone: "risk" }) => void;
}) {
  useEffect(() => {
    if (!form) return;
    const epoch = generation.current, { actorUserId, session: { scope, sessionId } } = form;
    if (!identityCurrent(epoch)) return;
    const formKey = countFormKey(actorUserId, scope), watched = [formKey, `${formKey}:retired`, countReviewKey(form), countOutsideKey(form)];
    const stop = (message: string) => { setStorageBlocked(true); setReviewsReady(null); say({ message, tone: "risk" }); };
    const changed = (event: StorageEvent) => {
      if (!identityCurrent(epoch) || event.key !== null && !watched.includes(event.key)) return;
      try {
        const storage = operationStorage();
        if (JSON.stringify(readCountForm(storage, actorUserId, scope)) !== JSON.stringify(form)) { stop("This count changed in another tab. Reload the page and check it before recording."); return; }
        setRetired(isCountSessionRetired(storage, actorUserId, scope, sessionId));
        setReviews(readCountReviewSnapshot(storage, form)); setOutsideSeen(readOutsideSeen(storage, form));
      } catch { stop("The saved count changed or can’t be read, so it can’t be recorded. Reload the page."); }
    };
    window.addEventListener("storage", changed); return () => window.removeEventListener("storage", changed);
  }, [form, generation, identityCurrent, setStorageBlocked, setReviewsReady, setRetired, setReviews, setOutsideSeen, say]);
}
