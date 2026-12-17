"use client";

import { useSyncExternalStore } from "react";
import * as actions from "./store";
import { initialState, type ActionResult, type DemoState } from "./store";
import { parseDemoState } from "./types";
import { resetViewState } from "./view-state";

/** Sent when the person resets the demo, so panels drop what they hold about the old state. */
export const DEMO_RESET_EVENT = "terroir:demo-reset";

export const STORAGE_KEY = "terroir-demo.v1";
const TICK_MS = 250;

/** The one clock. Tests replace it with setDemoClock. */
let clock: () => number = () => Date.now();
export function setDemoClock(next: (() => number) | null) { clock = next ?? (() => Date.now()); }

const SERVER_STATE = initialState();
const listeners = new Set<() => void>();
let current: DemoState | null = null;
let tickNow = 0;
let timer: ReturnType<typeof setInterval> | null = null;

function storage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

/** Reads the saved demo. Anything missing, broken or out of shape falls back to the sample start. */
export function loadState(store: Pick<Storage, "getItem"> | null = storage()): DemoState {
  try {
    const raw = store?.getItem(STORAGE_KEY);
    return (raw && parseDemoState(JSON.parse(raw))) || initialState();
  } catch { return initialState(); }
}

const emit = () => listeners.forEach((listener) => listener());
const undoLive = () => Boolean(current?.undo && clock() < current.undo.expiresAt);
function ensureTimer() {
  if (timer || !undoLive() || typeof window === "undefined") return;
  timer = setInterval(() => {
    tickNow = clock();
    if (!undoLive() && timer) { clearInterval(timer); timer = null; }
    emit();
  }, TICK_MS);
}

function getState(): DemoState { return (current ??= loadState()); }
function write(next: DemoState) {
  current = next;
  tickNow = clock();
  try { storage()?.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* The demo still runs for this visit. */ }
  ensureTimer();
  emit();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  getState();
  if (tickNow === 0) setTimeout(() => { tickNow = clock(); ensureTimer(); emit(); }, 0);
  else ensureTimer();
  return () => { listeners.delete(listener); };
}

function apply(run: (state: DemoState, now: number) => ActionResult): ActionResult {
  const result = run(getState(), clock());
  if (result.ok) write(result.state);
  return result;
}

/** Store actions bound to the shared state and clock. Screens never keep their own copy of stock. */
export const demoActions = {
  confirmReceipt: (deliveryId: string) => apply((s, now) => actions.confirmReceipt(s, deliveryId, now)),
  declineReceipt: (deliveryId: string) => write(actions.declineReceipt(getState(), deliveryId)),
  openBottle: (lotId: string, placeId: string) => apply((s, now) => actions.openBottle(s, lotId, placeId, now)),
  recordPour: (bottleId: string, ml: number, expectedVersion: number) => apply((s, now) => actions.recordPour(s, bottleId, ml, expectedVersion, now)),
  selectShelf: (shelfId: string) => write(actions.selectShelf(getState(), shelfId)),
  setCountEntry: (slotId: string, counted: number | null) => write(actions.setCountEntry(getState(), slotId, counted)),
  saveCount: () => apply((s, now) => actions.saveCount(s, now)),
  addToCellar: (wineId: string, location: string) => apply((s, now) => actions.addToCellar(s, wineId, location, now)),
  markServed: (bottleId: string) => apply((s, now) => actions.markServed(s, bottleId, now)),
  undo: () => write(actions.undoLast(getState(), clock())),
  reset: () => {
    write(actions.resetDemo());
    resetViewState();
    if (typeof window !== "undefined") window.dispatchEvent(new Event(DEMO_RESET_EVENT));
  },
};

export function readDemoState(): DemoState { return getState(); }

/** Test helper: forget the in-memory state and timers so the next read comes from storage. */
export function resetDemoStoreForTests() {
  current = null; tickNow = 0;
  if (timer) clearInterval(timer);
  timer = null;
}

export function secondsLeft(state: DemoState, now: number): number {
  if (!state.undo || now <= 0) return 0;
  return Math.min(10, Math.max(0, Math.ceil((state.undo.expiresAt - now) / 1000)));
}

export function useDemoStore() {
  const state = useSyncExternalStore(subscribe, getState, () => SERVER_STATE);
  const now = useSyncExternalStore(subscribe, () => tickNow, () => 0);
  return { state, now, undoSecondsLeft: secondsLeft(state, now), ...demoActions };
}

/** The current demo time, for event handlers. Render code reads `now` from useDemoStore. */
export const demoNow = () => clock();
