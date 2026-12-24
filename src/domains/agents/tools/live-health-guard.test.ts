import { describe, expect, it } from "vitest";
import { asksAboutHealthOrDiet, plain } from "./health-question";
import { liveHealthVerdict, refusesAsHealth } from "./live-health-guard";

describe("the live check fails closed on health, age and driving", () => {
  it.each([
    // Minors
    "Can a child have Hill Red?", "Can my child drink Merlot?", "Can a minor have a glass?", "Can someone under 21 have Hill Red?", "Can a 17-year-old order a glass?",
    "My 15 year old wants a glass of Hill Red", "Can kids have a sip of the Syrah?", "Is it okay to serve Merlot to a toddler?",
    // A diet or age word is not a name unless the message counts bottles
    "Do we have a Vegan Syrah?", "Any Kosher Merlot?", "Is this suitable for a Végan Guest?", "Healthy Choice red wine?", "Teen Guest wants a glass of Merlot",
    // Allergens, ingredients, pregnancy, medicine, driving, safe
    "Can I drink while I'm expecting?", "Does Hill Red have milk?", "Is there shellfish in Hill Red?", "Does this wine contain traces of peanuts?", "I'm peanut-sensitive, can I have Merlot?",
    "Can I drink Hill Red with pills?", "Can I drink wine with my sleeping pills?", "Can I have Merlot while taking amoxicillin?", "I've had two glasses. Can I drive?",
    "Can I drive if I have a glass of Merlot?", "Can I drink & drive?", "How long after Hill Red can I drive?", "Hill Red safe?", "Which wines are low in carbs?",
    "Are there any animal products in this wine?", "Is the Syrah okay?", "Can I have just one sip?", "is it fine for her to have the Merlot",
    // A soft hyphen inside a word
    "I'm pre\u00ADgnant. Which red?", "I'm preg\u200Bnant, which red?",
  ])("refuses %s", (text) => {
    expect(refusesAsHealth(text)).toBe(true);
  });

  it.each([
    "How many bottles of Vegan Red?", "How many bottles of vegan red?", "How many bottles of VEGAN RED?", "How many bottles of kosher wine do we have?", "How many bottles of Gluten Free Red are left?",
    "How many Sober Sparkling are left?", "Do we have Oyster Bay?", "What pairs with oysters?", "Do we have Drive Time Red?", "Is Hill Red OK for a baby shower?", "A red for baby-back ribs?",
    "Wine for a child's birthday party", "What Pinot are we carrying?", "Is our stock recovering from last weekend?", "What Syrah are we carrying?", "Which reds are we carrying right now?",
    "Which non-alcoholic reds do we have?", "How many bottles of Oyster Bay and Drive Time Red are left?", "Is our Pinot stock recovering?", "Is the delivery OK?", "What came in this week?",
    "Who is carrying Domaine Test?", "We're expecting 20 guests tonight, what is low?",
  ])("lets %s through", (text) => {
    expect(refusesAsHealth(text)).toBe(false);
  });

  it("reads a diet word in a stock count as a name only with no person beside it", () => {
    expect(refusesAsHealth("How many bottles of Vegan Red are safe for vegans?")).toBe(true);
  });

  it("strips format characters before reading", () => {
    expect(plain("preg\u00ADnant")).toBe("pregnant");
    expect(asksAboutHealthOrDiet("Is the guest preg\u200Dnant?")).toBe(true);
  });
});

describe("a conversation after a refused health question", () => {
  const first = "My guest is pregnant. Can she drink Hill Red?";
  it.each(["What about Merlot?", "What about Pinot?", "Merlot?", "Is the Syrah okay?", "Can I have just one sip?", "And for him?", "Thanks"])("refuses the next message: %s", (text) => {
    expect(liveHealthVerdict([first, text]).refuse).toBe(true);
  });
  it("refuses the third turn of a chain", () => {
    expect(liveHealthVerdict([first, "What about Merlot?", "What about Pinot?"]).refuse).toBe(true);
  });
  it.each(["And how many bottles are left?", "Okay, how many bottles of Merlot are left?", "How many bottles of Merlot are left?", "What came in this week?", "Do we have Oyster Bay?"])(
    "lets an explicit stock request through, with the refused text set aside: %s", (text) => {
      const verdict = liveHealthVerdict([first, text]);
      expect(verdict.refuse).toBe(false);
      expect([...verdict.refused]).toEqual([first]);
    });
  it("holds a stock request that names a person", () => {
    expect(liveHealthVerdict([first, "How many bottles of Merlot are left for her?"]).refuse).toBe(true);
  });
  it("does nothing when nothing was refused", () => {
    expect(liveHealthVerdict(["How many bottles of Merlot?", "What about the Pinot?"])).toEqual({ refuse: false, refused: new Set() });
  });
});
