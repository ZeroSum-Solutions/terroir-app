import { expect, it } from "vitest";

import { dropDraftUnlessOf, keepDraft, lastDraft } from "./last-draft";

const draft = new Map([["name", "Cuvée Neuve"]]);

it.each([["ada", draft], ["ben", null], [null, null]])("when the server says that %s is here, ada's draft is %s", (here, kept) => {
  keepDraft("ada", draft);
  dropDraftUnlessOf(here);
  expect(lastDraft("ada")).toBe(kept);
});
