"use client";

import { Component, type RefObject } from "react";

import type { HeldChat } from "./held-chat";

type Messages = HeldChat["messages"];
type Props = {
  list: RefObject<HTMLElement | null>; /** What lies over the lower end of the screen. */ dock: RefObject<HTMLElement | null>;
  /** Earlier messages were asked for, so the first one stays where it is. */ isOlder: RefObject<boolean>; messages: Messages;
};
/** What stays where it is, by one of its edges. */
type Held = { part: Element; edge: "top" | "bottom"; at: number };

/** Less of a message than this, about a line with its margins, is nothing that somebody reads at an edge of the screen. */
const LINE = 44;

/** The button under a message that has opened something below it. */
const openOn = (row: Element) => row.querySelector('[aria-expanded="true"]');
/** What became of a message that makes it higher or lower. Its photos stand above its words, and its wine below them. */
function changeOf(was: Messages[number] | undefined, now: Messages[number]): "none" | "wine" | "photos" | "removed" {
  if (now.state === "removed") return was?.state === "removed" ? "none" : "removed";
  if (was?.state !== "shown" || was.photos.length !== now.photos.length) return "photos";
  return (was.wine === null) === (now.wine === null) ? "none" : "wine";
}

/** What the reader goes on at. Null where the browser's own way is right. */
function placeOf({ list: { current: list }, dock, isOlder, messages }: Props, rows: HTMLElement[], before: Messages): Held | null {
  if (list === null || rows.length === 0) return null;
  const was = new Map(before.map((message) => [message.messageId, message]));
  /** What became of each message that is left. */
  const left = new Map(messages.map((message) => [message.messageId, changeOf(was.get(message.messageId), message)]));
  const all = list.getBoundingClientRect(), floor = Math.min(window.innerHeight, dock.current?.getBoundingClientRect().top ?? Infinity);
  const isRead = ({ top, bottom, height }: DOMRect) => Math.min(bottom, floor) - Math.max(top, 0) >= Math.min(height, LINE);
  /** The messages that have a place, and what holds it. */
  const stay = rows.flatMap((row): { row: HTMLElement; box: DOMRect; held: Held }[] => {
    const box = row.getBoundingClientRect(), became = left.get(row.dataset.message ?? "");
    if (became === undefined) return [];
    const open = became === "removed" ? null : openOn(row);
    // By where it ends: the reader may go on after it, and what is open on one that changed stands there, unless that is below the screen.
    if (became === "none" || (open && open.getBoundingClientRect().top < floor)) return [{ row, box, held: { part: row, edge: "bottom", at: box.bottom } }];
    // One that changed has a place only by where it begins, and above the screen by what is looked at in it and doesn't change.
    if (box.top >= 0) return [{ row, box, held: { part: row, edge: "top", at: box.top } }];
    const part = became === "removed" ? undefined : [...row.querySelectorAll(became === "wine" ? "img, p[dir]" : "p[dir]")].find((one) => isRead(one.getBoundingClientRect()));
    return part ? [{ row, box, held: { part, edge: "top", at: part.getBoundingClientRect().top } }] : [];
  });
  const read = stay.filter(({ box }) => isRead(box));

  if (isOlder.current && stay[0]) return stay[0].held;
  const open = read.find(({ row }) => openOn(row));
  if (open) return open.held;
  // What stands above the messages is on the screen too, and may be what the reader is at. They come and go below it.
  if (all.top >= LINE) return null;
  // The first one that begins on the screen, unless one that began before fills half of it.
  const first = read.at(0), here = first && first.box.bottom * 2 >= floor ? first : read.find(({ box }) => box.top >= 0) ?? first;
  if (here) return here.held;
  // The reader is below all of them, where they write for example.
  if (all.bottom < LINE) return { part: list, edge: "bottom", at: all.bottom };
  // All that they read goes. They go on at what comes after it, or at the first one that is left.
  const last = stay.findLast(({ box }) => box.bottom < LINE);
  return last ? { ...last.held, at: 0 } : { part: list, edge: "top", at: 0 };
}

/**
 * Keeps the reader's place while messages come in above what they read, or leave from around it: all that somebody wrote goes when
 * they withdraw consent, and comes back with it. What is on the screen stays where it is, which not every browser sees to by itself.
 * When the message that has the focus goes, the next one gets it. A class, because only that can look at the page just before it
 * changes.
 */
export class KeptPlace extends Component<Props> {
  getSnapshotBeforeUpdate(before: Props): { held: Held | null; next: HTMLElement | null } | null {
    const { list, messages } = this.props;
    if (before.messages === messages) return null;
    const rows = [...list.current?.querySelectorAll<HTMLElement>("[data-message]") ?? []];
    const isHere = ({ dataset }: HTMLElement) => messages.some(({ messageId }) => messageId === dataset.message);
    const at = rows.findIndex((one) => one.contains(document.activeElement));
    // With none below it the page itself goes to the newest one.
    const next = at < 0 || isHere(rows[at]) ? null : rows.slice(at).find(isHere) ?? null;
    return { held: placeOf(this.props, rows, before.messages), next };
  }

  componentDidUpdate(_before: Props, _state: unknown, place: ReturnType<KeptPlace["getSnapshotBeforeUpdate"]>): void {
    if (place === null) return;
    const { held, next } = place, moved = held ? held.part.getBoundingClientRect()[held.edge] - held.at : 0;
    if (moved !== 0) window.scrollBy({ top: moved, behavior: "instant" });
    next?.focus({ preventScroll: true });
  }

  render() { return null; }
}
