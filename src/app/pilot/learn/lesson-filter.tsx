"use client";

import { Search, X } from "lucide-react";
import type { RefObject } from "react";

import { progressOf, type LessonRow } from "@/domains/pilot/learn/port";
import { cn } from "@/lib/utils";

import { INPUT } from "../setup/setup-api";
import { Own } from "./learn-parts";

export type LessonFilterStatus = "all" | "unread" | "finished";

function matchesStatus(row: LessonRow, status: LessonFilterStatus): boolean {
  if (status === "all") return true;
  const progress = progressOf(row.version, row.finished);
  return status === "finished" ? progress === "finished" : progress !== "finished";
}

function authorText(row: LessonRow): string {
  return row.author.kind === "terroir" ? "Terroir" : row.author.name;
}

/** Filters loaded lessons by search query and optional member reading status. */
export function filterLessons(rows: readonly LessonRow[], query: string, status: LessonFilterStatus): LessonRow[] {
  const needle = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (!matchesStatus(row, status)) return false;
    if (!needle) return true;
    return (
      row.title.toLowerCase().includes(needle)
      || row.summary.toLowerCase().includes(needle)
      || authorText(row).toLowerCase().includes(needle)
    );
  });
}

export function statusCounts(rows: readonly LessonRow[]): Record<LessonFilterStatus, number> {
  let finished = 0;
  for (const row of rows) {
    if (progressOf(row.version, row.finished) === "finished") finished += 1;
  }
  return { all: rows.length, unread: rows.length - finished, finished };
}

type Props = {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQuery: (value: string) => void;
  status: LessonFilterStatus;
  onStatus: (value: LessonFilterStatus) => void;
  isMember: boolean;
  showStatus: boolean;
  statusFailed: boolean;
  counts: Record<LessonFilterStatus, number>;
  shown: number;
  total: number;
  hasMore: boolean;
};

const STATUS_OPTIONS: readonly { key: LessonFilterStatus; label: string }[] = [
  { key: "all", label: "All" },
  { key: "unread", label: "To read" },
  { key: "finished", label: "Finished" },
];

/** Search input and reading-status filter chips for the lessons list. */
export function LessonFilterBar({
  inputRef, query, onQuery, status, onStatus, isMember, showStatus, statusFailed, counts, shown, total, hasMore,
}: Props) {
  const effectiveStatus = showStatus ? status : "all";
  const hasFilter = query.trim() !== "" || effectiveStatus !== "all";
  const statusText = hasFilter ? `Showing ${shown} of ${total} ${hasMore ? "loaded " : ""}${total === 1 ? "lesson" : "lessons"}.` : "";

  return (
    <div role="search" aria-label="Filter lessons" className="grid gap-sm">
      <div className="relative">
        <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-sm top-1/2 -translate-y-1/2 text-ink-soft" />
        <input
          ref={inputRef}
          type="text"
          aria-label="Filter lessons"
          placeholder="Search lessons by title, summary or author"
          autoComplete="off"
          enterKeyHint="search"
          maxLength={120}
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          className={cn(INPUT, "mt-0 pl-10", query ? "pr-12" : "")}
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear lesson search"
            onClick={() => { onQuery(""); inputRef.current?.focus(); }}
            className="absolute right-1 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
          >
            <X size={20} strokeWidth={2} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {isMember ? (
        <Own shown={showStatus} failed={statusFailed}>
          <div role="group" aria-label="Reading status" className="flex flex-wrap gap-xs">
            {STATUS_OPTIONS.map(({ key, label }) => {
              const active = effectiveStatus === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onStatus(key)}
                  className={cn(
                    "inline-flex min-h-11 items-center rounded-pill border px-md text-body-sm font-medium transition-colors focus-ring",
                    active
                      ? "border-ink bg-ink text-on-inverse"
                      : "border-edge bg-surface text-ink hover:border-ink",
                  )}
                >
                  {label} ({counts[key]})
                </button>
              );
            })}
          </div>
        </Own>
      ) : null}
      <p role="status" aria-live="polite" className="text-body-sm text-ink-soft empty:hidden">
        {statusText}
      </p>
    </div>
  );
}
