/**
 * True only on a development server that a person started with TERROIR_PILOT_FAKES=on. While its tables don't exist, a
 * lane's handler starts with `if (!pilotFakesOn()) return notReady();`. Then it opens its reader, as it will with real
 * data, and answers from its `fake.ts`, loaded with `await import()`.
 */
export function pilotFakesOn(): boolean {
  // Written out in full: a production build replaces exactly this with "production", so no setting can turn it on there.
  if (process.env.NODE_ENV !== "development") return false;
  return process.env.TERROIR_PILOT_FAKES === "on" && !process.env.CI;
}
