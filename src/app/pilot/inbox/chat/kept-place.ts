"use client";

import { Component, type RefObject } from "react";

import styles from "./chat.module.css";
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

/** What a button under a message has opened below it: a question or a report. */
const openOn = (row: Element) => document.getElementById(row.querySelector('[aria-expanded="true"]')?.getAttribute("aria-controls") ?? "");
/** The lower end of what can be seen: above the place to write, and above the tabs where that is not on the screen. */
const floorOf = (list: HTMLElement, dock: HTMLElement | null) => Math.min(window.innerHeight - (parseFloat(getComputedStyle(list).scrollPaddingBottom) || 0), dock?.getBoundingClientRect().top ?? Infinity);
const photosOf = (message?: Messages[number]) => (message?.state === "shown" ? message.photos.map(({ mediaId }) => mediaId) : []);
/** What became of a message that makes it higher or lower. Its photos stand above its words, and its wine below them. */
function changeOf(was: Messages[number] | undefined, now: Messages[number]): "none" | "wine" | "photos" | "removed" {
  if (now.state === "removed") return was?.state === "removed" ? "none" : "removed";
  if (was?.state !== "shown" || was.photos.length !== now.photos.length) return "photos";
  return (was.wine === null) === (now.wine === null) ? "none" : "wine";
}

/** What the reader goes on at. Null where the browser's own way is right. */
function placeOf({ list: { current: list }, dock, isOlder, messages }: Props, rows: HTMLElement[], before: Messages): Held | null {
  if (list === null || rows.length === 0) return null;
  const was = new Map(before.map((message) => [message.messageId, message])), now = new Map(messages.map((message) => [message.messageId, message]));
  const all = list.getBoundingClientRect(), floor = floorOf(list, dock.current);
  const isRead = ({ top, bottom }: Pick<DOMRect, "top" | "bottom">) => Math.min(bottom, floor) - Math.max(top, 0) >= Math.min(bottom - top, LINE);
  /** The messages that have a place, and what holds it. */
  const stay = rows.flatMap((row): { row: HTMLElement; box: DOMRect; held: Held }[] => {
    const box = row.getBoundingClientRect(), id = row.dataset.message ?? "", had = was.get(id), has = now.get(id);
    const by = (edge: Held["edge"], part: Element = row) => [{ row, box, held: { part, edge, at: part.getBoundingClientRect()[edge] } }];
    if (has === undefined) return [];
    const became = changeOf(had, has);
    // By where it ends, because the reader goes on after it.
    if (became === "none" || box.bottom < LINE) return by("bottom");
    const open = became === "removed" ? null : openOn(row);
    // What is open stands below all that can change.
    if (open && isRead(open.getBoundingClientRect())) return by("bottom");
    if (box.top >= 0) return by("top");
    if (became === "removed") return [];
    // It begins above the screen. What is read of it stays: a wine that goes or comes moves only what is below it, and a photo what is around it.
    const words = row.querySelector("p[dir]"), photos = row.querySelector(`.${styles.photos}`), its = (words ?? photos)?.getBoundingClientRect();
    if (became === "wine" && its && isRead({ top: box.top, bottom: its.bottom })) return by("top");
    // The photos that stay, in the order in which they stand there, and then the words.
    const kept = [...(photos?.children ?? [])].filter((_, at) => photosOf(has).includes(photosOf(had)[at]));
    const part = [...kept, ...(words ? [words] : [])].find((one) => isRead(one.getBoundingClientRect()));
    if (part) return by("top", part);
    return isRead({ top: its?.bottom ?? box.top, bottom: box.bottom }) ? by("bottom") : [];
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
 * they withdraw consent, and comes back with it, and in a room also after a block. What is on the screen stays where it is, which not
 * every browser sees to by itself. When the message that has the focus goes, the next one gets it. A class, because only that can
 * look at the page just before it changes.
 */
export class KeptPlace extends Component<Props, { held: Held | null }> {
  state: { held: Held | null } = { held: null };

  getSnapshotBeforeUpdate(before: Props, was: { held: Held | null }): { held: Held | null; next: HTMLElement | null } | null {
    const { list, messages } = this.props, { held } = this.state;
    if (before.messages === messages) return held && held !== was.held ? { held: { ...held, at: held.part.getBoundingClientRect()[held.edge] }, next: null } : null;
    const rows = [...list.current?.querySelectorAll<HTMLElement>("[data-message]") ?? []];
    const isHere = ({ dataset }: HTMLElement) => messages.some(({ messageId }) => messageId === dataset.message);
    const at = rows.findIndex((one) => one.contains(document.activeElement));
    // With none below it the page itself goes to the newest one.
    const next = at < 0 || isHere(rows[at]) ? null : rows.slice(at).find(isHere) ?? null;
    return { held: placeOf(this.props, rows, before.messages), next };
  }

  componentDidUpdate(before: Props, _state: unknown, place: ReturnType<KeptPlace["getSnapshotBeforeUpdate"]>): void {
    if (place === null) return;
    const { held, next } = place, moved = held ? held.part.getBoundingClientRect()[held.edge] - held.at : 0;
    if (moved !== 0) window.scrollBy({ top: moved, behavior: "instant" });
    next?.focus({ preventScroll: true });
    // A long message finds out only now that it needs a button, and gets it in the same step as this, before anything is drawn.
    if (before.messages !== this.props.messages) this.setState({ held });
  }

  render() { return null; }
}
