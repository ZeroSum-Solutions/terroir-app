import { describe, expect, it } from "vitest";
import { parseRequest } from "../parse-request";
import { parseWineQuestion } from "./parse-wine-question";

describe("which questions are about finding a wine", () => {
  it.each([
    "What goes with lamb?", "what goes well with the lamb tonight", "What goes with tacos?", "Which wines pair with oysters?", "wine for fish", "a red for steak",
    "Merlot with steak?", "Can you recommend a wine for steak that isn't sweet?", "Which dry whites do we have?", "Do we have any Syrah?", "Any sparkling wines?",
    "suggest a full bodied red", "how about something dry", "What’s a good 2018 red for steak?", "Which wines are made from Merlot", "and what goes with duck?",
    "something for a guest who likes light reds", "The table ordered lamb, what goes with it?", "What goes with lamb when it's rare?", "Is there a Syrah that isn't sweet?",
  ])("%s", (text) => {
    expect(parseRequest(text)).toMatchObject({ kind: "find_wines" });
  });

  it.each([
    "How many bottles of wine do we have?", "How much Syrah is left?", "What’s in stock here?", "Which bottles are open?", "Which reds are in the cellar?",
    "Do we have Red Hill?", "What does the Syrah cost?", "Which reds arrived this week?", "What food goes with Syrah?", "What goes with this wine?",
    "Where is the dry Riesling?", "Where is the red for the lamb?", "Which reds should we order?", "I counted 4 bottles of Syrah", "Receive 6 bottles of Syrah",
  ])("leaves %s to the others", (text) => {
    expect(parseRequest(text).kind).not.toBe("find_wines");
  });

  it.each(["the Syrah", "the dry one", "dry white", "a red", "Syrah", "The Syrah?", "2018"])("leaves the short answer %s alone", (text) => {
    expect(parseWineQuestion(text)).toBeNull();
  });

  it("keeps what is ruled out, and drops the words around the question", () => {
    expect(parseWineQuestion("Which wines go with lamb but not Syrah?")).toEqual({ kind: "find_wines", query: "wines with lamb but not Syrah?" });
  });
});
