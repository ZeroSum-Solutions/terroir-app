import type { PosLocks } from "./recovery-lock";

/** Browser locks as the tabs of one browser share them: turns run in order, one at a time. `hold` keeps the next turns waiting. */
export function queuedLocks() {
  const names: string[] = [];
  let last: Promise<unknown> = Promise.resolve();
  const request = (name: string, step: () => unknown) => {
    names.push(name);
    const mine = last.then(step);
    last = mine.catch(() => undefined);
    return mine;
  };
  const hold = () => {
    let release!: () => void;
    const wait = new Promise<void>((done) => { release = done; });
    last = last.then(() => wait);
    return release;
  };
  return { names, hold, request: request as unknown as PosLocks["request"] };
}
