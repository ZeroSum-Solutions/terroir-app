/**
 * Every consumer page, by its exact address; ids go in the query. The proxy keeps its own copy
 * in `route-policy.ts`, which imports nothing, and a test holds the two and the page files together.
 */
export const CONSUMER_PAGES = [
  "/pilot/age",
  "/pilot/bottles",
  "/pilot/clubs", "/pilot/clubs/club", "/pilot/clubs/event",
  "/pilot/feed", "/pilot/feed/post",
  "/pilot/inbox", "/pilot/inbox/chat",
  "/pilot/label",
  "/pilot/learn", "/pilot/learn/lesson",
  "/pilot/market", "/pilot/market/listing",
  "/pilot/people", "/pilot/people/join", "/pilot/people/me",
  "/pilot/producers", "/pilot/producers/manage",
  "/pilot/safety", "/pilot/safety/desk",
  "/pilot/storage", "/pilot/storage/unit",
  "/pilot/story",
  "/pilot/wines",
] as const;

export type ConsumerPage = (typeof CONSUMER_PAGES)[number];
