import { describe, expect, it } from "vitest";
import { parseRequest } from "../parse-request";
import { parseWineQuestion } from "./parse-wine-question";

describe("which questions are about finding a wine", () => {
  it.each([
    "What goes with lamb?", "what goes well with the lamb tonight", "What goes with tacos?", "Which wines pair with oysters?", "wine for fish", "a red for steak",
    "Merlot with steak?", "Can you recommend a wine for steak that isn't sweet?", "Which dry whites do we have?", "Do we have any Syrah?", "Any sparkling wines?",
    "suggest a full bodied red", "how about something dry", "What’s a good 2018 red for steak?", "Which wines are made from Merlot", "and what goes with duck?",
    "something for a guest who likes light reds", "The table ordered lamb, what goes with it?", "What goes with lamb when it's rare?", "Is there a Syrah that isn't sweet?",
    "Which dry whites do we have in stock?", "Do we have any Syrah in stock?", "Red wine for steak", "Tell me what wines go with lamb", "What wine complements lamb?",
    "Do we have any dry whites without oak?", "Which wines contain Montepulciano?", "What wine goes with short ribs?", "Any red for short ribs?", "Which open wines go with lamb?",
    "What goes with lamb in the cellar?", "best red for steak", "What's the best dry white?", "What cheap red goes with lamb?", "What goes with vegan curry?", "Any reds in magnum?",
    "Table 4 ordered steak, any red for it?", "What goes with Lamb Shank?", "What red would you serve with duck in a cherry sauce?",
    "Which dry whites do we have in oak?", "Which reds do we have in 2018?", "Any reds in 1.5 L?", "Any dry reds in bottle?", "What wines go with lamb for under $20?",
  ])("%s", (text) => {
    expect(parseRequest(text)).toMatchObject({ kind: "find_wines" });
  });

  it.each([
    "How many bottles of wine do we have?", "How much Syrah is left?", "What’s in stock here?", "Which bottles are open?", "Which reds are in the cellar?",
    "Do we have Red Hill?", "Which reds arrived this week?", "What food goes with Syrah?", "What goes with this wine?",
    "I counted 4 bottles of Syrah", "Receive 6 bottles of Syrah",
    "What Syrah do we have in the Wine Room?", "Which bottles of Syrah are in the Mezzanine?", "Show stock for Oyster Bay", "Which bottles of Nebbiolo are in the cooler?",
    "What red wines do we have in storage?", "Which lots of Chardonnay do we have?", "Which reds are at the Terrace?", "Do we have any for Oyster Bay?", "Do we have Red Hill in stock?",
    "What does red wine go for?", "Need 6 bottles of Syrah",
    "Which wines should we order for lamb?", "How many bottles of wine go with lamb?", "How many bottles go with lamb?", 
    "Need six bottles of red for steak", "What’s our stock health?", "How healthy is our stock?",
    "What Syrah do we have in Oak Room?", "What Syrah do we have in 2B?", "Which merlot do we have in Bottle Shop?",
    "Which red wines are low in stock?", "Which reds under $30 do we have?", "Which red do we have the most of?",
    "Which red do we have the least of?", 
  ])("leaves %s to the others", (text) => {
    expect(parseRequest(text).kind).not.toBe("find_wines");
  });

  // No other answer covers these, so the finder gets the whole question and says which part it can't check.
  it.each([
    "What does the Syrah cost?", "Where is the dry Riesling?", "Where is the red for the lamb?", "Which reds should we order?", "Which red is most expensive?", "Which red is cheapest?", "Which reds are running low?", "Which reds do we need to reorder?",
    "Which red is most popular?", "Which red is our best seller?", "Which reds are missing?", "Did we lose any Syrah?", "Do we need more Syrah?", "Which reds are over $50?", "What reds should we buy?", "What should we buy to go with lamb?", "Which reds are under 30 dollars?",
  ])("hands the whole of %s to the finder when nothing else answers it", (text) => {
    expect(parseRequest(text)).toEqual({ kind: "find_wines", query: text });
    expect(parseWineQuestion(text)).toBeNull();
  });

  it.each(["Why are we short 3 bottles?", "Why are we short on the red that goes with lamb?", "We're short 2 bottles of the Syrah"])("still reads %s as missing bottles", (text) => {
    expect(parseRequest(text)).toEqual({ kind: "variance" });
  });

  it.each(["the Syrah", "Best Syrah", "No, Best Syrah", "the dry one", "dry white", "a red", "Syrah", "The Syrah?", "2018"])("leaves the short answer %s alone", (text) => {
    expect(parseWineQuestion(text)).toBeNull();
  });

  it("hands over the whole question, less a “no” to the last reply", () => {
    for (const said of ["Which wines go with lamb but not Syrah?", "Tell me what wine complements lamb", "Which open wines go with lamb?"]) expect(parseWineQuestion(said)).toEqual({ kind: "find_wines", query: said });
    expect(parseWineQuestion("No, which wines go with lamb?")).toEqual({ kind: "find_wines", query: "which wines go with lamb?" });
    expect(parseWineQuestion("no red wine that goes with lamb is sweet, which is dry?")?.query).toMatch(/^no red/);
  });

  it.each([
    "Is the Syrah vegan?", "Do we have a vegan white?", "Which red wine is safe for someone allergic to sulphites?", "Which dry white can a pregnant guest have?", "which red is gluten free?",
    "What wine goes with shrimp for a guest with a shellfish allergy?", "What wine goes with short ribs for a guest with a nut allergy?", "How many of our wines are vegan?",
    "The guest is allergic to shellfish", "Does the Syrah contain sulphites?",
    "What wine goes with shrimp for a guest who can't have shellfish?", "What goes with lamb for a guest who can't have nuts?", "I'm looking for a vegan Syrah", "Is the Syrah suitable for a vegan diet?", "a red for my vegan sister",
    "What can someone who is expecting drink?", "Is the Syrah OK with warfarin?", "A guest gets hives from red wine", "Which reds have no added SO2?", "Which red is safest for my guest?", "Is the Riesling OK for a 17 year old?",
    "How many bottles are vegan?", "Which kosher wines are in stock?", "Is the Kosher Red in stock safe for a nut allergy?", "Do we have anything gluten free in stock for a guest?", "Is the wine we received safe for someone with a nut allergy?",
    "Which wines contain shellfish?", "Any fish in the Syrah?", "How many bottles in stock contain egg?", "There are traces of nuts in the Merlot",
  ])("sends %s to the check that refuses it, in the person's own words", (text) => {
    expect(parseRequest(text)).toEqual({ kind: "find_wines", query: text });
  });

  it.each([
    ["How many bottles of kosher wine do we have?", "stock"], ["How many bottles of Kosher Red do we have?", "stock"], ["Do we have any kosher wine in stock?", "stock"], ["Do we have Healthy Vines?", "stock"],
    ["Show stock for Healthy Vines", "stock"], ["How many bottles of Healthy Vines Merlot are left?", "stock"], ["Did we get any Kosher Red in the last shipment?", "deliveries"], ["Can we accept Kosher Red?", "catalog"],
  ])("lets %s go to %s: the word is part of a name", (text, kind) => {
    expect(parseRequest(text).kind).toBe(kind);
  });

  it.each([["I counted 4 bottles of Gluten Free Red", "count"], ["Receive 6 bottles of Vegan Red", "receive"]])("still reads %s as a %s", (text, kind) => {
    expect(parseRequest(text).kind).toBe(kind);
  });
});
