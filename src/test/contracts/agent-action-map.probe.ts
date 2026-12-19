import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ActionRow } from "./agent-action-map.data";

/** The file every probe root holds besides the ones a test passes. */
export const PROBE_DEFAULT_FILES: Readonly<Record<string, string>> = { "src/app/api/pilot/zz-probe-ok/route.ts": "export async function GET() {}\n" };

/** Probe roots for the action map tests: a temporary directory with the repo layout, never a file inside the real src/. */
export function probeRoots() {
  const roots: string[] = [];
  const make = (files: Record<string, string> = {}): string => {
    const root = mkdtempSync(path.join(tmpdir(), "zz-probe-"));
    roots.push(root);
    mkdirSync(path.join(root, "src/app/api"), { recursive: true });
    for (const [file, text] of Object.entries({ ...PROBE_DEFAULT_FILES, ...files })) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    return root;
  };
  const cleanup = () => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  };
  return { make, cleanup };
}

/** A minimal row for one handler file and method. */
export const rowFor = (file: string, method: ActionRow["method"]): ActionRow => ({
  action: "a", handler: file, method, changes: ["other"], domainFunction: "", pages: "", note: "", assistantCanPropose: false, kinds: [],
});
