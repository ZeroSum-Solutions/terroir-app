import type { VenueNames } from "./index";

/** Made-up records, many of them chosen to hold a word a health question uses. */
export const TEST_NAMES: VenueNames = {
  wines: [
    ["Alpha", "Hill Red"], ["Safe Harbour", "Merlot"], ["Iron Colt", "Syrah"], ["Echo", "Nebbiolo"], ["E. Guigal", "Côtes du Test"], ["J.J. Prüm", "Riesling"], ["Bravo", "Vegan Red"], ["Bravo", "Sober Sparkling"],
    ["Charlie", "Oyster Bay"], ["Delta", "Drive Time Red"], ["Healthy Vines", "Cabernet"], ["Milk & Honey", "Blanc"], ["Echo", "Gluten Free Red"], ["Foxtrot", "Château d’Été"], ["Golf", "For My Mother"], ["Night Nurse", "Zero Dosage Brut"],
  ].map(([producer, name]) => ({ producer, name })),
  places: ["Cellar", "Bar", "Wine Fridge", "Rack 1", "Box Room", "Garden Nook", "House Red", "Low Sugar", "Pomerol"],
};
