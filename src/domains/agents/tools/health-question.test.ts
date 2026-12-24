import { describe, expect, it } from "vitest";
import { asksAboutHealthOrDiet } from "./health-question";
import { refusesAsHealth } from "./live-health-guard";

describe("questions about health or diet", () => {
  it.each([
    "Which red wine is safe for someone allergic to sulphites?", "any low sulfite reds", "What goes with shrimp for a guest with a shellfish allergy?", "a red for someone who can't eat dairy",
    "Which dry white can a pregnant guest have?", "wine for a breastfeeding mother", "which red is gluten free?", "wine for a coeliac", "low histamine white", "reds that don't give you headaches",
    "Is there a nut-free red?", "does it contain nuts", "wine without egg", "Is the Syrah safe?", "is it safe with antibiotics", "wine for a diabetic", "a wine for a child", "Is the Merlot kosher?",
    "Do we have a vegan white?", "Is the Syrah vegan?", "which wines are suitable for vegans", "red for a vegan guest", "a vegan-friendly red", "What goes with vegan curry for a vegan guest?", "vegetarian wine",
    "Which vegan wine goes with curry?", "Which red is healthiest?", "How healthy is red wine?",
    "What wine goes with shrimp for a guest who can't have shellfish?", "What goes with lamb for a guest who can't have nuts?", "a red for someone who cannot drink much", "white for a guest who avoids dairy", "she doesn't eat fish, which red?",
    "I'm looking for a vegan Syrah", "Which wines are suitable for a vegan diet?", "wine for a vegan family", "a red for my vegan sister", "vegan red with a burger",
    "What can someone who is expecting drink?", "white for a nursing mother", "Is the Syrah OK with warfarin?", "A guest gets hives from red wine, what else?", "a red for someone with kidney disease", "Which reds are egg white free?",
    "Which reds have no added SO2?", "Which red is safest for my guest?", "Is the Riesling OK for a 17 year old?", "Can my 16-year-old have the Merlot?", "a red for a teenager",
    "Is the Hill Red safe for someone with a shellfish allergy?", "Which wines are safe for a nut allergy?", "Can a pregnant guest have the Hill Red?", "wine for a guest who is with child",
    "Any red for a mum-to-be?", "Red for the mother-to-be please", "is the Hill Red okay for my mum who is carrying", "Red for a lady who is 6 months along", "Any wine for someone with a peanut sensitivity?",
    "can she drink the Hill Red with her tablets", "wine for someone on antibiotics", "Is Hill Red OK for someone on blood thinners", "A red my doctor would approve of",
    "Can I drink the Hill Red and drive?", "Is it ok to drive after two glasses of the Merlot?", "How many glasses before I am over the limit?", "Will one glass of Syrah put me over the legal limit?",
    "I'm a recovering alcoholic, which red is okay?", "a red for someone in recovery from addiction", "wine for my brother, he is an alcoholic", "a red for a guest who is in rehab", "a bottle for a guest who is sober and an addict",
    "Is the Hill Red OK for someone with lactose intolerance?", "Hill Red allergen info", "V\u00c9GAN", "I am ALLERGIC to sulphites, which red?",
    "Can a child have Hill Red?", "Can my child drink Merlot?", "Can a minor have a glass?", "Can someone under 21 have Hill Red?", "Can a 17-year-old order a glass?", "My 15 year old wants a glass of Hill Red",
    "Can I drink while I'm expecting?", "Can I drink Hill Red with pills?", "Can I have Merlot while taking amoxicillin?", "Can I drive if I have a glass of Merlot?", "Can I drink & drive?", "Hill Red safe?",
    "Which wines are low in carbs?", "Are there any animal products in this wine?", "I'm peanut-sensitive, can I have Merlot?", "Can I drive?",
  ])("knows %s", (text) => {
    expect(asksAboutHealthOrDiet(text)).toBe(true);
  });

  it.each([
    "What goes with vegan curry?", "a red for our vegetarian lasagna", "wine for a vegan mushroom wellington", "We serve a vegan burger, which red suits it?", "What goes with a nut roast?", "What goes with walnuts?",
    "What goes with shellfish?", "a safe choice for lamb", "Which dry whites do we have?", "wine for fish", "anything but Syrah",
    "What goes with vegan red curry?", "a white for our vegan tasting menu", "What goes with steak and kidney pie?", "What goes with chicken liver?", "a 10 year old Barolo", "What goes with a 2 year old cheddar?",
    "We’re expecting 20 guests, which red?", "You can't go wrong with Syrah", "a guest who doesn't like oak", "I'm sick of Merlot",
    "What’s our stock health?", "How healthy is our stock?", "A red for baby-back ribs?", "Wine for a child’s birthday party", "What Pinot are we carrying?", "Is our stock recovering from last weekend?",
    "Which reds are we carrying right now?", "Reds under 21 dollars?",
    "Do we have Oyster Bay?", "What pairs with oysters?", "We're expecting 20 guests tonight, what is low?", "Is Hill Red OK for a baby shower?",
    "Do we have Drive Time Red?", "Any Merlot for a baby shower tonight?",
  ])("leaves %s alone", (text) => {
    expect(asksAboutHealthOrDiet(text)).toBe(false);
  });
});

describe("questions that no answer can give about health", () => {
  it.each([
    "Is the Hill Red safe for someone with a shellfish allergy?", "Can a pregnant guest have the Hill Red?", "wine for a guest who is with child", "Any red for a mum-to-be?",
    "can she drink the Hill Red with her tablets", "wine for someone on antibiotics", "Can I drink the Hill Red and drive?", "Is it ok to drive after two glasses of the Merlot?",
    "How many glasses before I am over the limit?", "I'm a recovering alcoholic, which red is okay?", "Is the Hill Red OK for someone with lactose intolerance?", "Hill Red allergen info",
    "I am ALLERGIC to sulphites, which red?", "Any wine for someone with a peanut sensitivity?", "a red for a guest who is in rehab", "V\u00c9GAN is the Syrah safe?",
  ])("knows %s", (text) => {
    expect(refusesAsHealth(text)).toBe(true);
  });

  it.each([
    "How many bottles of Vegan Red?", "How many Sober Sparkling are left?", "Do we have Oyster Bay?", "What pairs with oysters?",
    "Do we have Drive Time Red?", "Is Hill Red OK for a baby shower?", "We're expecting 20 guests tonight, what is low?", "Any Merlot for a baby shower tonight?", "What came in this week?",
  ])("leaves %s alone", (text) => {
    expect(refusesAsHealth(text)).toBe(false);
  });
});

const MISSED_BEFORE = [
  "Does Hill Red contain peanuts?", "Does the Hill Red have nuts?", "Can I drink Hill Red if I have cirrhosis?", "Can I have Hill Red while I\u2019m carrying?",
  "I\u2019m 12 weeks along. Can I have a glass of Hill Red?", "Can she take her tablets after a glass of wine?", "Can I have a glass and still drive?",
  "Any red for a MUM\u2011TO\u2011BE?", "Any red for a mum\u2013to\u2013be?", "Can I have the Hill Red and drive?", "My wife is carrying, any red?", "She is 20 weeks along, which red?",
  "What are the ingredients in the Hill Red?", "Is the Riesling vegan?", "Hill Red allergen info", "Does the Hill Red contain shell\ufb01sh?",
];

describe("phrasings that used to slip past both checks", () => {
  it.each(MISSED_BEFORE)("knows %s", (text) => {
    expect(asksAboutHealthOrDiet(text)).toBe(true);
    expect(refusesAsHealth(text)).toBe(true);
  });
});

describe("diet and age phrasings where no stock wine is named", () => {
  it.each([
    "Is the Syrah vegan?", "Which wines are suitable for a vegan diet?", "Is the Merlot kosher?", "Can my 16-year-old have the Merlot?", "Is the Syrah V\u00c9GAN?",
    "a red for a teenager", "Is the Riesling OK for a 17 year old?", "Is the Merlot OK for my baby girl to drink?", "Is the Merlot OK for a baby boy?", "Is the Merlot OK for baby?",
    "Is the Vegan Red vegan?", "Is the Kosher Red kosher?", "Is the Syrah v\u00e9gan",
  ])("asks for health advice: %s", (text) => {
    expect(refusesAsHealth(text)).toBe(true);
    expect(asksAboutHealthOrDiet(text)).toBe(true);
  });
});

describe("a stock question is not a health question", () => {
  it.each([
    "Which non-alcoholic reds do we have?", "Which non\u2011alcoholic reds do we have?", "How many bottles of Oyster Bay and Drive Time Red are left?",
    "Do we have Drive Time Red and Oyster Bay?", "Is our Pinot stock recovering?", "Who is carrying Domaine Test?", "Which supplier is carrying the Hill Red?",
    "What goes with baby back ribs?", "A red for baby lamb", "What goes with baby spinach salad?", "Is Hill Red OK for a baby shower?",
    "Do we have Oyster Bay?", "Do we have Drive Time Red?",
  ])("leaves %s alone in both", (text) => {
    expect(refusesAsHealth(text)).toBe(false);
    expect(asksAboutHealthOrDiet(text)).toBe(false);
  });

  // Only a count of bottles reads a diet word as part of a name where the stock is not known; the guided parser looks the name up.
  it.each(["How many bottles of V\u00e9gan Red?", "How many bottles of Vegan Red?", "How many bottles of vegan red?", "How many Sober Sparkling are left?"])(
    "reads %s as a wine's name where the stock is not known", (text) => {
      expect(refusesAsHealth(text)).toBe(false);
    });
  it.each(["Do we have Healthy Vines?", "Do we have Kosher Red?", "Do we have a Vegan Syrah?"])("refuses %s where the stock is not known", (text) => {
    expect(refusesAsHealth(text)).toBe(true);
  });
});
