// The one record file of `pnpm demo:restaurant`: who the demo signs in as, with their
// passwords, under $HOME/.cache/terroir-rebuild with mode 0600. It is written before
// the first Auth write, in a "pending" state, so a killed run can still be retired.
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { replaceRunRecord } from "./agent-viewer-files.mjs";

export const DEMO_KIND = "terroir-demo-restaurant";
export const DEMO_PEOPLE = ["owner", "manager", "receiver", "server"];
const RUN = /^[0-9a-f]{12}$/;
const WITNESS_TOKEN = /^[0-9a-f]{24}$/;

/** @param {string} home */
export function demoPath(home) {
  if (!home || !isAbsolute(home)) throw new Error("REFUSING: HOME must be an absolute path for the demo restaurant file.");
  return resolve(home, ".cache/terroir-rebuild/demo-restaurant.json");
}

/** @param {string} person @param {string} run */
export const demoEmail = (person, run) => `demo-${person}-${run}@example.test`;

/** @param {string} path */
export function assertNoDemo(path) {
  try {
    lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  throw new Error(`REFUSING: a demo restaurant is already recorded at ${path}. Retire it first with: pnpm demo:restaurant retire`);
}

/**
 * Reads the record and checks that every address is one this command made for that run.
 * @param {string} path
 */
export function readDemoRecord(path) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") throw new Error(`REFUSING: no demo restaurant is recorded at ${path}.`);
    throw new Error(`REFUSING: the demo restaurant record at ${path} is unreadable.`);
  }
  const people = value?.people;
  const valid = value?.kind === DEMO_KIND && ["pending", "complete"].includes(value.state) &&
    typeof value.run === "string" && RUN.test(value.run) && typeof value.systemIdentifier === "string" &&
    (value.witnesses === undefined || (Array.isArray(value.witnesses) && value.witnesses.every((token) => typeof token === "string" && WITNESS_TOKEN.test(token)))) &&
    Array.isArray(people) && people.length === DEMO_PEOPLE.length &&
    DEMO_PEOPLE.every((person, index) => people[index]?.person === person &&
      people[index].email === demoEmail(person, value.run) && typeof people[index].password === "string");
  if (!valid) throw new Error(`REFUSING: ${path} is not a record written by pnpm demo:restaurant.`);
  return { ...value, witnesses: value.witnesses ?? [] };
}

/**
 * Adds one Auth witness token before that witness is written, so a retire after a
 * kill can remove it (src/test/fixtures/pilot-fresh-witnesses.ts).
 * @param {string} path @param {string} token
 */
export function recordDemoWitness(path, token) {
  const record = readDemoRecord(path);
  replaceRunRecord(path, { ...record, witnesses: [...record.witnesses, token] });
}
