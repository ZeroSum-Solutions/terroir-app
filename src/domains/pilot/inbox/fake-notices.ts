import type { Person } from "@/domains/pilot/people/port";

import { NOTICE_KINDS, type Notice, type NoticeKind } from "./port";

/** The notices half of `./fake`. Every person here is a member id. */
export type Given = { to: string; by: string | null; kind: NoticeKind; about: string | null; opens: string | null };
type Row = Given & { noticeId: string; at: string; takenBack: boolean };
type Key = Omit<Given, "opens">;
export type NoticeFacts = {
  /** UTC with six decimals, and later than every one before it. */
  moment: () => string;
  /** `can_see`, for any reader. */
  canSee: (id: string) => boolean;
  isOpen: (memberId: string) => boolean;
  /** Neither has blocked the other, and `to` has not muted `by`. */
  reaches: (by: string, to: string) => boolean;
  nameOf: (memberId: string) => Person;
};
const HOUR_MS = 3_600_000;

export function createNotices({ moment, canSee, isOpen, reaches, nameOf }: NoticeFacts) {
  let rows: Row[] = [];
  /** How far each reader has seen theirs. */
  const marks = new Map<string, string>();
  const markOf = (reader: string) => marks.get(reader) ?? "";
  const find = ({ to, by, kind, about }: Key) => rows.find((row) => row.to === to && row.by === by && row.kind === kind && row.about === about);
  function isNewAgain({ kind, at }: Row, now: string): boolean {
    const { again } = NOTICE_KINDS[kind];
    return again === "always" || (again === "hourly" && Date.parse(now) - Date.parse(at) >= HOUR_MS);
  }

  return {
    notify(given: Given): void {
      const rule = NOTICE_KINDS[given.kind];
      const fits = (given.by === null) === (rule.by === "nobody") && (given.about === null) === (rule.about === null) && (given.opens === null) === (rule.opens === null);
      if (!fits) throw new TypeError(`Not a ${given.kind} notice`);
      if (!isOpen(given.to) || given.by === given.to || (given.by !== null && !reaches(given.by, given.to))) return;
      const [row, now] = [find(given), moment()];
      if (row) Object.assign(row, { takenBack: false, at: isNewAgain(row, now) ? now : row.at });
      else rows = [...rows, { ...given, noticeId: crypto.randomUUID(), at: now, takenBack: false }];
    },
    forget(key: Key): void {
      const row = find(key);
      if (row && row.at > markOf(row.to)) rows = rows.filter((other) => other !== row);
      else if (row) row.takenBack = true;
    },
    listFor(reader: string): Notice[] {
      return rows.flatMap(({ noticeId, to, by, kind, about, opens, at, takenBack }) => {
        if (to !== reader || takenBack || (about !== null && !canSee(about)) || (by !== null && !isOpen(by))) return [];
        // A mute or a block after the fact would tell who it was, where the answer doesn't.
        const name = by !== null && NOTICE_KINDS[kind].by === "named" ? nameOf(by) : null;
        if (by !== null && name !== null && (name.state !== "member" || !reaches(by, to))) return [];
        return [{ noticeId, kind, by: name, aboutId: about, opensId: opens, at, isNew: at > markOf(reader) }];
      });
    },
    /** Whether the mark moved. */
    see(reader: string, until: string): boolean {
      const [mark] = [until, moment()].sort();
      if (mark <= markOf(reader)) return false;
      marks.set(reader, mark);
      return true;
    },
    close(memberId: string): void { rows = rows.filter((row) => row.to !== memberId); },
  };
}
