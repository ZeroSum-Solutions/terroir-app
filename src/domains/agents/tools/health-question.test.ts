import { describe, expect, it } from "vitest";
import { asksAboutHealthOrDiet } from "./health-question";

describe("questions about health or diet", () => {
  it.each([
    "Which red wine is safe for someone allergic to sulphites?", "any low sulfite reds", "What goes with shrimp for a guest with a shellfish allergy?", "a red for someone who can't eat dairy",
    "Which dry white can a pregnant guest have?", "wine for a breastfeeding mother", "which red is gluten free?", "wine for a coeliac", "low histamine white", "reds that don't give you headaches",
    "Is there a nut-free red?", "does it contain nuts", "wine without egg", "Is the Syrah safe?", "is it safe with antibiotics", "wine for a diabetic", "a wine for a child", "Is the Merlot kosher?",
    "Do we have a vegan white?", "Is the Syrah vegan?", "which wines are suitable for vegans", "red for a vegan guest", "a vegan-friendly red", "What goes with vegan curry for a vegan guest?", "vegetarian wine",
    "Which vegan wine goes with curry?", "Which red is healthiest?", "How healthy is red wine?",
  ])("knows %s", (text) => {
    expect(asksAboutHealthOrDiet(text)).toBe(true);
  });

  it.each([
    "What goes with vegan curry?", "a red for our vegetarian lasagna", "wine for a vegan mushroom wellington", "We serve a vegan burger, which red suits it?", "What goes with a nut roast?", "What goes with walnuts?",
    "What goes with shellfish?", "a safe choice for lamb", "Which dry whites do we have?", "wine for fish", "anything but Syrah",
    "What’s our stock health?", "How healthy is our stock?",
  ])("leaves %s alone", (text) => {
    expect(asksAboutHealthOrDiet(text)).toBe(false);
  });
});
