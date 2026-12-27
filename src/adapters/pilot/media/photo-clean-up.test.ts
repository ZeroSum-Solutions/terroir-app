// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { removeDeletedFiles, reportFailure } = vi.hoisted(() => ({
  removeDeletedFiles: vi.fn<(limit?: number) => Promise<{ claimed: number; confirmed: number; failure: Error | null }>>(), reportFailure: vi.fn(),
}));
vi.mock("./media-store", () => ({ removeDeletedFiles }));
vi.mock("@/lib/observability/failure-report", () => ({ reportFailure }));

import { CLEAN_UP_EVERY_MS, keepCleaningUpPhotos } from "./photo-clean-up";

const round = (claimed: number, confirmed = claimed, failure: Error | null = null) => ({ claimed, confirmed, failure });
beforeEach(() => {
  vi.useFakeTimers(); removeDeletedFiles.mockReset().mockResolvedValue(round(0)); reportFailure.mockReset();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:58321");
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); });

const wait = (times = 1) => vi.advanceTimersByTimeAsync(CLEAN_UP_EVERY_MS * times);

it("removes files again and again without anybody uploading, and all that are due", async () => {
  keepCleaningUpPhotos();
  expect(removeDeletedFiles).not.toHaveBeenCalled();
  removeDeletedFiles.mockResolvedValueOnce(round(100)).mockResolvedValueOnce(round(100)).mockResolvedValueOnce(round(3));
  await wait();
  expect(removeDeletedFiles.mock.calls).toEqual([[100], [100], [100]]);
  await wait(2);
  expect(removeDeletedFiles).toHaveBeenCalledTimes(5);
  expect(reportFailure).not.toHaveBeenCalled();
});

it("stops at a bound, records a failure and tries again the next time", async () => {
  keepCleaningUpPhotos();
  removeDeletedFiles.mockResolvedValue(round(100));
  await wait();
  expect(removeDeletedFiles).toHaveBeenCalledTimes(20);
  const down = new Error("down");
  removeDeletedFiles.mockReset().mockRejectedValueOnce(down).mockResolvedValue(round(0));
  await wait();
  expect(reportFailure).toHaveBeenCalledWith(expect.objectContaining({ route: "/api/pilot/media", error: down }));
  await wait();
  expect(removeDeletedFiles).toHaveBeenCalledTimes(2);
});

it("goes on past a file that can't be removed, and records it", async () => {
  keepCleaningUpPhotos();
  const bad = new Error("bad");
  removeDeletedFiles.mockResolvedValueOnce(round(100, 99, bad)).mockResolvedValueOnce(round(40));
  await wait();
  expect(removeDeletedFiles).toHaveBeenCalledTimes(2);
  expect(reportFailure.mock.calls).toEqual([[expect.objectContaining({ error: bad })]]);
});

it("stops when a round gets nowhere, and records that too", async () => {
  keepCleaningUpPhotos();
  removeDeletedFiles.mockResolvedValue(round(100, 0));
  await wait();
  expect(removeDeletedFiles).toHaveBeenCalledTimes(1);
  expect(reportFailure.mock.calls).toEqual([[expect.objectContaining({ error: expect.objectContaining({ message: "MEDIA_REMOVAL_UNCONFIRMED" }) })]]);
});

it("records it when the bucket says yes and some files are still there, and goes on", async () => {
  keepCleaningUpPhotos();
  removeDeletedFiles.mockResolvedValueOnce(round(100, 99)).mockResolvedValueOnce(round(2));
  await wait();
  expect(removeDeletedFiles).toHaveBeenCalledTimes(2);
  expect(reportFailure.mock.calls).toEqual([[expect.objectContaining({ error: expect.objectContaining({ message: "MEDIA_REMOVAL_UNCONFIRMED" }) })]]);
});

it("runs once at a time, however often it is started and however long it takes", async () => {
  keepCleaningUpPhotos();
  keepCleaningUpPhotos();
  let end = () => {};
  removeDeletedFiles.mockImplementationOnce(() => new Promise((resolve) => { end = () => resolve(round(0)); }));
  await wait(3);
  expect(removeDeletedFiles).toHaveBeenCalledTimes(1);
  end();
  await wait();
  expect(removeDeletedFiles).toHaveBeenCalledTimes(2);
});

it.each(["SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_URL"])("does nothing on a server without %s", async (name) => {
  vi.stubEnv(name, "");
  keepCleaningUpPhotos();
  await wait(2);
  expect(removeDeletedFiles).not.toHaveBeenCalled();
});
