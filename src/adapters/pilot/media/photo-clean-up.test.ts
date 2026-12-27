// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { removeDeletedFiles, reportFailure } = vi.hoisted(() => ({ removeDeletedFiles: vi.fn<() => Promise<number>>(), reportFailure: vi.fn() }));
vi.mock("./media-store", () => ({ removeDeletedFiles, REMOVALS_AT_ONCE: 10 }));
vi.mock("@/lib/observability/failure-report", () => ({ reportFailure }));

import { CLEAN_UP_EVERY_MS, keepCleaningUpPhotos } from "./photo-clean-up";

beforeEach(() => { vi.useFakeTimers(); removeDeletedFiles.mockReset().mockResolvedValue(0); reportFailure.mockReset(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); });

const wait = (times = 1) => vi.advanceTimersByTimeAsync(CLEAN_UP_EVERY_MS * times);

it("removes files again and again without anybody uploading, and all that are due", async () => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service");
  keepCleaningUpPhotos();
  expect(removeDeletedFiles).not.toHaveBeenCalled();
  removeDeletedFiles.mockResolvedValueOnce(10).mockResolvedValueOnce(10).mockResolvedValueOnce(3);
  await wait();
  expect(removeDeletedFiles).toHaveBeenCalledTimes(3);
  await wait(2);
  expect(removeDeletedFiles).toHaveBeenCalledTimes(5);
});

it("stops at a bound, records a failure and tries again the next time", async () => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service");
  keepCleaningUpPhotos();
  removeDeletedFiles.mockResolvedValue(10);
  await wait();
  expect(removeDeletedFiles).toHaveBeenCalledTimes(20);
  const down = new Error("down");
  removeDeletedFiles.mockReset().mockRejectedValueOnce(down).mockResolvedValue(0);
  await wait();
  expect(reportFailure).toHaveBeenCalledWith(expect.objectContaining({ route: "/api/pilot/media", error: down }));
  await wait();
  expect(removeDeletedFiles).toHaveBeenCalledTimes(2);
});

it("does nothing on a server without a database key of its own", async () => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
  keepCleaningUpPhotos();
  await wait(2);
  expect(removeDeletedFiles).not.toHaveBeenCalled();
});
