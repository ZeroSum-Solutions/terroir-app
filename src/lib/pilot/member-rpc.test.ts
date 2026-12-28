import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { callMember, MemberCallFailed, type MemberRpc } from "./member-rpc";

const refusing = (message: string, code = "42501"): MemberRpc => () => Promise.resolve({ data: null, error: { code, message } });
const isWine = (code: string) => code === "WINES_NOT_FOUND";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("answers with a refusal of People, of Safety or of the lane that asks", async () => {
  for (const code of ["PEOPLE_HANDLE_TAKEN", "SAFETY_NOT_OPEN", "WINES_NOT_FOUND"]) {
    expect(await callMember(refusing(code), "add_wine_page", {}, z.null(), isWine)).toEqual({ ok: false, code });
  }
});

it("throws for the code of a lane that didn't ask, because it may have been done", async () => {
  await expect(callMember(refusing("WINES_NOT_FOUND"), "follow_member", {}, z.null())).rejects.toMatchObject({ name: "MemberCallFailed", nothingDone: false });
});

it("throws for words that no lane names, also when a lane asks with its own codes", async () => {
  const fault = await callMember(refusing('relation "wine_pages" does not exist', "42P01"), "add_wine_page", {}, z.null(), isWine).catch((error: unknown) => error);
  expect(fault).toBeInstanceOf(MemberCallFailed);
  expect(fault).toMatchObject({ nothingDone: false, cause: { code: "42P01" } });
});

it("sends a call again that the database undid, and says that nothing was done when it gives up", async () => {
  const call = vi.fn<MemberRpc>(refusing("SCOPE_GRANTS_RETRY_TRANSACTION", "40001"));
  call.mockResolvedValueOnce({ data: null, error: { code: "40P01", message: "deadlock detected" } }).mockResolvedValueOnce({ data: "done", error: null });
  const second = callMember(call, "link_own_wine", {}, z.string(), isWine);
  await vi.runAllTimersAsync();
  expect(await second).toEqual({ ok: true, value: "done" });
  expect(call).toHaveBeenCalledTimes(2);

  const never = callMember(call, "link_own_wine", {}, z.string(), isWine).catch((error: unknown) => error);
  await vi.runAllTimersAsync();
  const error = await never;
  expect(error).toBeInstanceOf(MemberCallFailed);
  expect(error).toMatchObject({ nothingDone: true });
  expect(call).toHaveBeenCalledTimes(6);
});

it("takes an answer of the wrong shape for no answer", async () => {
  const fault = await callMember(() => Promise.resolve({ data: 1, error: null }), "link_own_wine", {}, z.string()).catch((error: unknown) => error);
  expect(fault).toBeInstanceOf(MemberCallFailed);
  expect(fault).toMatchObject({ nothingDone: false, cause: { name: "ZodError" } });
});
