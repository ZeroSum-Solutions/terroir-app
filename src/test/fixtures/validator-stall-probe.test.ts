// Throwaway diagnostic. Never merge: it always fails so its report is printed.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runGenerator, TSX, VALIDATOR_CLI } from "./validate-bulk-import.helpers";

const read = (p: string) => { try { return readFileSync(p, "utf8").trim(); } catch (e) { return `(${(e as Error).message.slice(0, 40)})`; } };
function threads(pid: number): string {
  if (!existsSync(`/proc/${pid}/task`)) return "no /proc";
  return readdirSync(`/proc/${pid}/task`).map((t) => {
    const b = `/proc/${pid}/task/${t}`;
    return `${t} ${read(`${b}/comm`)} | ${/State:\s*(.*)/.exec(read(`${b}/status`))?.[1]} | ${read(`${b}/wchan`)} | ${read(`${b}/syscall`)} | cpu ${read(`${b}/stat`).split(" ").slice(13, 15).join("+")}`;
  }).join("\n  ");
}
it("probe", async () => {
  const d = mkdtempSync(join(tmpdir(), "stall-"));
  runGenerator(["--out-dir", d]);
  const end = Date.now() + 240_000; const report: string[] = []; const counts: Record<string, number> = {};
  let slowest = 0;
  const modes: Record<string, [string, string[]]> = { tsx: [TSX, []], nodeImport: [process.execPath, ["--import", "tsx"]] };
  await Promise.all([0, 1, 2, 3].map(async (w) => {
    const dir = join(d, `w${w}`); cpSync(join(d, "partner-cellar-20k.csv"), join(dir, "partner-cellar-20k.csv"), { recursive: true });
    const mode = w % 2 ? "nodeImport" : "tsx"; const [cmd, pre] = modes[mode];
    while (Date.now() < end && report.length < 6) {
      counts[mode] = (counts[mode] ?? 0) + 1; const t0 = Date.now(); let out = "";
      await new Promise<void>((done) => {
        const c = spawn(cmd, [...pre, VALIDATOR_CLI, join(dir, "partner-cellar-20k.csv")]);
        c.stdout.on("data", (x) => { out += x; }); c.stderr.on("data", (x) => { out += x; });
        const timer = setTimeout(() => {
          const kids = read(`/proc/${c.pid}/task/${c.pid}/children`).split(" ").filter((x) => /^\d+$/.test(x)).map(Number);
          const all = [c.pid!, ...kids];
          report.push(`STALL ${mode}, out ends: ${JSON.stringify(out.slice(-160))}\n` + all.map((p) => `pid ${p} ${read(`/proc/${p}/cmdline`).replaceAll("\0", " ").slice(0, 160)}\n  ${threads(p)}`).join("\n"));
          for (const p of all.reverse()) { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } }
        }, 20_000);
        c.on("close", () => { clearTimeout(timer); slowest = Math.max(slowest, Date.now() - t0); done(); });
      });
    }
  }));
  expect(`runs ${JSON.stringify(counts)} slowest ${slowest} ms, stalls ${report.length}\n${report.join("\n\n")}`).toBe("");
}, 280_000);
