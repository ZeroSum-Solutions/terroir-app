import { expect, it } from "vitest";

import { inPhotoPlace } from "./photo-places";

const full = { ok: false, refusal: "MEDIA_BUSY" };
/** Work that goes on until the test ends it. */
function slow() {
  let end!: { resolve: (value: string) => void; reject: (reason: Error) => void };
  const done = new Promise<string>((resolve, reject) => { end = { resolve, reject }; });
  return { work: () => done, ...end };
}

it("gives a person two places over all routes, and starts nothing when both are taken", async () => {
  const [upload, label] = [slow(), slow()];
  const first = inPhotoPlace("alice", upload.work), second = inPhotoPlace("alice", label.work);
  let started = false;
  const more = () => inPhotoPlace("alice", async () => { started = true; });
  expect([await more(), started]).toEqual([full, false]);
  expect(await inPhotoPlace("bob", async () => "his")).toEqual({ ok: true, value: "his" });

  // Work that fails gives its place back too, and the fault goes on to the route.
  upload.reject(new Error("lost"));
  await expect(first).rejects.toThrow("lost");
  expect([(await more()).ok, started]).toEqual([true, true]);
  label.resolve("words");
  expect(await second).toEqual({ ok: true, value: "words" });
  const again = [slow(), slow()];
  const both = again.map(({ work }) => inPhotoPlace("alice", work));
  expect(await more()).toEqual(full);
  for (const { resolve } of again) resolve("done");
  expect(await Promise.all(both)).toEqual([{ ok: true, value: "done" }, { ok: true, value: "done" }]);
});
