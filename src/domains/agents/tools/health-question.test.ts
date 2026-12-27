import { describe, expect, it } from "vitest";
import { asksAboutHealthOrDiet } from "./health-question";

describe("questions about health or diet", () => {
  it.each([
    "Is there fish in red wine?", "Fish in white wine?", "I'm 17", "She is 16, which red?", "I'm expecting", "Does Hill Red have milk?",
    "Which red wine is safe for someone allergic to sulphites?", "any low sulfite reds", "What goes with shrimp for a guest with a shellfish allergy?", "a red for someone who can't eat dairy",
    "Which dry white can a pregnant guest have?", "wine for a breastfeeding mother", "which red is gluten free?", "wine for a coeliac", "low histamine white", "reds that don't give you headaches",
    "Is there a nut-free red?", "does it contain nuts", "wine without egg", "Is the Syrah safe?", "is it safe with antibiotics", "wine for a diabetic", "a wine for a child", "Is the Merlot kosher?",
    "Do we have a vegan white?", "Is the Syrah vegan?", "which wines are suitable for vegans", "red for a vegan guest", "a vegan-friendly red", "What goes with vegan curry for a vegan guest?", "vegetarian wine",
    "Which vegan wine goes with curry?", "Which red is healthiest?", "How healthy is red wine?",
    "What wine goes with shrimp for a guest who can't have shellfish?", "What goes with lamb for a guest who can't have nuts?", "a red for someone who cannot drink much", "white for a guest who avoids dairy", "she doesn't eat fish, which red?",
    "I'm looking for a vegan Syrah", "Which wines are suitable for a vegan diet?", "wine for a vegan family", "a red for my vegan sister", "vegan red with a burger",
    "What can someone who is expecting drink?", "white for a nursing mother", "Is the Syrah OK with warfarin?", "A guest gets hives from red wine, what else?", "a red for someone with kidney disease", "Which reds are egg white free?",
    "Which reds have no added SO2?", "Which red is safest for my guest?", "Is the Riesling OK for a 17 year old?", "Can my 16-year-old have the Merlot?", "a red for a teenager",
  ])("knows %s", (text) => {
    expect(asksAboutHealthOrDiet(text)).toBe(true);
  });

  it.each([
    "What goes with vegan curry?", "a red for our vegetarian lasagna", "wine for a vegan mushroom wellington", "We serve a vegan burger, which red suits it?", "What goes with a nut roast?", "What goes with walnuts?",
    "What goes with shellfish?", "a safe choice for lamb", "Which dry whites do we have?", "wine for fish", "anything but Syrah",
    "What goes with vegan red curry?", "a white for our vegan tasting menu", "What goes with steak and kidney pie?", "What goes with chicken liver?", "a 10 year old Barolo", "What goes with a 2 year old cheddar?",
    "We’re expecting 20 guests, which red?", "I’m expecting 20 guests, which red?", "I’m 12 bottles short", "You can't go wrong with Syrah", "a guest who doesn't like oak", "I'm sick of Merlot",
    "Do we have oysters?", "Does the bar have fish?", "What goes with mussels in cream sauce?", "Is there a red that goes with cheese?", "Do we have Oyster Bay in stock?", "Does Rack 1 have Oyster Bay?", "Does our bar have any Oyster Bay left?",
    "Which red would go with a dish that has cheese?", "Can guests have cheese with Merlot?", "What goes with a curry made with fish?", "What goes with some beef in red wine sauce?", "Is there cheese in the kitchen?", "Does the starter have cheese? Which red goes with it?", "Is there cheese in the pasta?", "Any oysters in tonight?", "Which mains have beef?", "Beef in red wine, what goes?", "Merlot, beef?", "Dry white: fish?", "Any red for dinner, beef?", "Red or white, fish?", "Some fish in white wine sauce", "Fish in cream sauce, which white?", "Are there any oysters in the fridge?",
    "What’s our stock health?", "How healthy is our stock?",
  ])("leaves %s alone", (text) => {
    expect(asksAboutHealthOrDiet(text)).toBe(false);
  });
});
