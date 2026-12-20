// The note write boundary's schema, with no database: what CreateNoteSchema
// accepts and strips before createNote writes anything. The write path
// itself is tested against a live database in note-service.test.ts.
import { describe, expect, it } from "vitest";
import { CreateNoteSchema } from "./note-service";

describe("CreateNoteSchema", () => {
  it("strips a client-supplied author rather than trusting it", () => {
    const parsed = CreateNoteSchema.parse({
      wineId: "00000000-0000-0000-0000-000000000000",
      body: "ok", score: null, tastedOn: null, confirmedSlugs: [],
      authorUserId: "someone-else",
    } as never);
    expect(parsed).not.toHaveProperty("authorUserId");
  });
});
