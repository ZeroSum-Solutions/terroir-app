import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import path from "node:path";
import { z } from "zod";
import { MATRIX, type Criterion, type Matrix } from "./contract";

// Account home, not the caller's $HOME: the pinned launch must not follow the environment.
const homedir = (): string => userInfo().homedir;

export const DRIVER_ROOT = path.resolve(__dirname, "../..");
const DRIVER = DRIVER_ROOT + "/scripts/acceptance/next-ten/browser-driver.py";
const MANIFEST = path.join(homedir(), ".claude/goal-state/terroir-next-ten-20261014/runtime-manifest.json");
const PYTHON = "/opt/homebrew/Cellar/python@3.14/3.14.6/Frameworks/Python.framework/Versions/3.14/Resources/Python.app/Contents/MacOS/Python";
const actionSchema = z.enum(["bind", "readback", "attest"]);
export type DriverAction = z.infer<typeof actionSchema>;
const invocation = z.strictObject({ action: actionSchema, criterion: z.enum(["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9", "C10"]), matrix: z.enum(MATRIX), challenge: z.uuid(), entryChallenge: z.string().regex(/^[0-9a-f]{32}$/) });
function fixedArgv(version: 1 | 2, action: DriverAction, criterion: Criterion, matrix: Matrix, challenge: string, entryChallenge?: string) {
  return [version === 2 ? PYTHON : "/usr/bin/python3", ...(version === 2 ? ["-I"] : []), "-B", DRIVER, action, criterion, "--matrix", matrix, "--challenge", challenge, "--manifest", MANIFEST, ...(version === 2 ? ["--v2", "--entry-challenge", entryChallenge!] : [])];
}
export function driverArgv(version: 1 | 2, action: DriverAction, criterion: Criterion, matrix: Matrix, challenge: string, entryChallenge?: string) {
  if (version === 2) invocation.parse({ action, criterion, matrix, challenge, entryChallenge });
  return fixedArgv(version, action, criterion, matrix, challenge, entryChallenge);
}
export const driverObservationSchema = invocation.extend({ version: z.literal(2), kind: z.literal("next-ten-node-driver-wait"), argv: z.array(z.string()).max(20), startedAt: z.string().datetime(), completedAt: z.string().datetime(), exitCode: z.literal(0) }).superRefine((v, ctx) => {
  const elapsed = Date.parse(v.completedAt) - Date.parse(v.startedAt);
  const expected = fixedArgv(2, v.action, v.criterion, v.matrix, v.challenge, v.entryChallenge);
  if (elapsed < 0 || elapsed > 130_000 || v.argv.length !== expected.length || v.argv.some((arg, i) => arg !== expected[i])) ctx.addIssue({ code: "custom", message: "Fixed driver invocation and actual wait required" });
});
export type DriverObservation = z.infer<typeof driverObservationSchema>;
export type DriverInvocation = { value: unknown; observation: DriverObservation | null };

export async function invokeDriver(version: 1 | 2, action: DriverAction, criterion: Criterion, matrix: Matrix, challenge: string): Promise<DriverInvocation> {
  try {
    if (process.cwd() !== DRIVER_ROOT) throw new Error("Foreign browser worktree");
    const entryChallenge = version === 2 ? randomBytes(16).toString("hex") : undefined;
    const argv = driverArgv(version, action, criterion, matrix, challenge, entryChallenge);
    const startedAt = new Date().toISOString();
    // The successful callback is the actual Node child wait. No PGID or group
    // absence is inferred; whole-command containment belongs to the Root parent.
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(argv[0], argv.slice(1), {
        cwd: DRIVER_ROOT, timeout: 130_000, maxBuffer: 2 * 1024 * 1024, encoding: "utf8",
        env: { HOME: homedir(), PATH: homedir() + "/.nvm/versions/node/v24.18.0/bin:/opt/homebrew/bin:/usr/bin:/bin", LANG: "en_US.UTF-8", ...(version === 2 ? { LC_ALL: "en_US.UTF-8", __CF_USER_TEXT_ENCODING: "0x1F5:0x0:0x0", DO_NOT_TRACK: "1", NEXT_TELEMETRY_DISABLED: "1" } : {}) } as unknown as NodeJS.ProcessEnv,
      }, (error, output, stderr) => {
        if (error || (version === 2 && stderr.length)) reject(new Error("Driver wait refused"));
        else resolve(output);
      });
    });
    const completedAt = new Date().toISOString();
    const observation = version === 2 ? driverObservationSchema.parse({ version: 2, kind: "next-ten-node-driver-wait", action, criterion, matrix, challenge, entryChallenge, argv, startedAt, completedAt, exitCode: 0 }) : null;
    return { value: JSON.parse(stdout) as unknown, observation };
  } catch { throw new Error("Owned browser driver refused; private inputs and raw output are withheld"); }
}
