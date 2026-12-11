import { beforeEach, describe, expect, it, vi } from "vitest";
type MockExec = (file: string, args: string[], options: { env: Record<string, string> }, callback: (error: Error | null, stdout: string, stderr: string) => void) => void;
const mocked = vi.hoisted(() => ({ exec: vi.fn<MockExec>() }));
vi.mock("node:child_process", () => ({ execFile: mocked.exec }));
import { driverArgv, driverObservationSchema, invokeDriver } from "./driver-invocation";
const challenge = "00000000-0000-4000-8000-000000000001";
beforeEach(() => {
  mocked.exec.mockReset();
  mocked.exec.mockImplementation((_file, _args, _options, callback) => queueMicrotask(() => callback(null, JSON.stringify({ user: { password: "synthetic-memory-only" } }), "")));
});
describe("Node parent driver observations", () => {
  it("waits for successful completion, minting distinct invocation nonces for the same case", async () => {
    const a = await invokeDriver(2, "attest", "C1", "320-daylight", challenge);
    const b = await invokeDriver(2, "attest", "C1", "320-daylight", challenge);
    expect(a.observation?.challenge).toBe(challenge);
    expect(b.observation?.challenge).toBe(challenge);
    expect(a.observation?.entryChallenge).not.toBe(b.observation?.entryChallenge);
    expect(a.observation?.argv).toEqual(driverArgv(2, "attest", "C1", "320-daylight", challenge, a.observation?.entryChallenge));
    const retained = JSON.stringify(a.observation);
    for (const text of ["synthetic-memory-only", "password", "PGPASSWORD", "pgid", "group_absent"]) expect(retained).not.toContain(text);
  });
  it("cannot return a successful observation before the real callback", async () => {
    let finish!: Parameters<MockExec>[3];
    mocked.exec.mockImplementation((_file, _args, _options, callback) => { finish = callback; });
    let returned = false;
    const pending = invokeDriver(2, "readback", "C2", "390-nocturne", challenge).then(value => { returned = true; return value; });
    await Promise.resolve(); expect(returned).toBe(false);
    finish(null, "{}", ""); expect((await pending).observation?.exitCode).toBe(0);
  });
  it("does not turn failed, stderr or malformed replies into accepted waits", async () => {
    for (const [error, stdout, stderr] of [[new Error("private-error"), "{}", ""], [null, "{}", "private-stderr"], [null, "private-not-json", ""]] as const) {
      mocked.exec.mockImplementation((_file, _args, _options, callback) => callback(error, stdout, stderr));
      await expect(invokeDriver(2, "bind", "C1", "320-daylight", challenge)).rejects.toThrow("Owned browser driver refused; private inputs and raw output are withheld");
    }
  });
  it("rejects changed arguments, extra observations and invalid wait intervals", async () => {
    const { observation } = await invokeDriver(2, "bind", "C1", "320-daylight", challenge);
    expect(observation).not.toBeNull();
    for (const patch of [{ argv: [...observation!.argv, "--foreign"] }, { entryChallenge: "bad" }, { exitCode: 1 }, { pgid: 10 }, { completedAt: "1970-01-01T00:00:00.000Z" }, { completedAt: "9999-01-01T00:00:00.000Z" }]) expect(driverObservationSchema.safeParse({ ...observation, ...patch }).success).toBe(false);
  });
  it("keeps the v1 argv and unwrapped reply route unchanged", async () => {
    const result = await invokeDriver(1, "attest", "C1", "320-daylight", challenge);
    expect(result.observation).toBeNull();
    expect(mocked.exec.mock.calls[0][0]).toBe("/usr/bin/python3");
    expect(mocked.exec.mock.calls[0][1]).not.toContain("--entry-challenge");
    expect(mocked.exec.mock.calls[0][1]).not.toContain("-I");
  });
});
