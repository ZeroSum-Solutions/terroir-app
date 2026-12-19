import type { TourColour, TourWine } from "./types";

/**
 * Sample cellar for the guided tour.
 *
 * Every wine and producer name below is a coined word that names nothing
 * real. Stock levels, costs, prices, notes and pairings are invented for the
 * tour; grapes, regions and countries are real only as general facts.
 * Drinking windows are offsets from the year passed in, so the mix of wines
 * past, closing, open and still waiting is the same in any year.
 */

export const SAMPLE_VENUE = "Sample venue";
export const SAMPLE_COLLECTION = "Sample collection";

/** The rack: four shelves of five bins. Some bins stay empty on purpose. */
export const RACK_ROWS = ["A", "B", "C", "D"] as const;
export const RACK_COLUMNS = ["1", "2", "3", "4", "5"] as const;
export const RACK_BINS = RACK_ROWS.flatMap((row) => RACK_COLUMNS.map((column) => `${row}${column}`));

/** Coined producer names. Tests check every wine uses one of these. */
export const SAMPLE_PRODUCERS = [
  "Orvelline", "Kasdrumo", "Quinbray", "Velmorrow", "Astrubel",
  "Nokkaveld", "Pelzanne", "Druvasco", "Ilmarisk",
] as const;

type Producer = (typeof SAMPLE_PRODUCERS)[number];

type Row = {
  bin: string;
  name: string;
  producer: Producer;
  /** Years since the vintage. */
  age: number;
  region: string;
  country: string;
  grape: string;
  colour: TourColour;
  bottles: number;
  cost: number;
  price: number;
  glass: number;
  remaining: number;
  /** Drinking window as offsets from the current year. */
  from: number;
  until: number;
  note: string;
  pairing: string;
};

const ROWS: Row[] = [
  { bin: "A1", name: "Brisolet", producer: "Orvelline", age: 7, region: "Douro", country: "Portugal",
    grape: "Touriga Nacional", colour: "red", bottles: 5, cost: 38, price: 96, glass: 0, remaining: 0,
    from: -3, until: 6, note: "Black plum and violets over a dusty, firm finish.", pairing: "Braised short rib" },
  { bin: "A2", name: "Tamquill", producer: "Orvelline", age: 2, region: "Vinho Verde", country: "Portugal",
    grape: "Alvarinho", colour: "white", bottles: 14, cost: 11, price: 34, glass: 9, remaining: 520,
    from: -1, until: 1, note: "Lime peel, a faint prickle and a salty snap.", pairing: "Grilled octopus" },
  { bin: "A4", name: "Zelquara", producer: "Kasdrumo", age: 4, region: "Mendoza", country: "Argentina",
    grape: "Malbec", colour: "red", bottles: 9, cost: 19, price: 52, glass: 13, remaining: 0,
    from: -2, until: 4, note: "Blackberry and cocoa, round and generous.", pairing: "Flank steak with green sauce" },
  { bin: "A5", name: "Fennomar", producer: "Quinbray", age: 2, region: "Marlborough", country: "New Zealand",
    grape: "Sauvignon Blanc", colour: "white", bottles: 2, cost: 14, price: 42, glass: 11, remaining: 300,
    from: -1, until: 0, note: "Gooseberry and passion fruit with a green edge.", pairing: "Goat cheese tart" },
  { bin: "B1", name: "Gristavel", producer: "Velmorrow", age: 12, region: "Rioja", country: "Spain",
    grape: "Tempranillo", colour: "red", bottles: 3, cost: 44, price: 118, glass: 0, remaining: 0,
    from: -6, until: -1, note: "Dried cherry and leather. The fruit is fading.", pairing: "Roast lamb shoulder" },
  { bin: "B2", name: "Hovrelle", producer: "Velmorrow", age: 6, region: "Rioja", country: "Spain",
    grape: "Viura", colour: "white", bottles: 1, cost: 26, price: 68, glass: 0, remaining: 0,
    from: -2, until: 5, note: "Waxy lemon and toasted almond.", pairing: "Hake with saffron" },
  { bin: "B3", name: "Lumbrisk", producer: "Astrubel", age: 6, region: "Champagne", country: "France",
    grape: "Pinot Meunier", colour: "sparkling", bottles: 7, cost: 48, price: 125, glass: 22, remaining: 0,
    from: -2, until: 7, note: "Brioche and red apple with a steady, fine bead.", pairing: "Fried chicken" },
  { bin: "B5", name: "Vopsimeth", producer: "Nokkaveld", age: 3, region: "Stellenbosch", country: "South Africa",
    grape: "Chenin Blanc", colour: "white", bottles: 0, cost: 16, price: 46, glass: 12, remaining: 380,
    from: -2, until: 3, note: "Quince and honeycomb, lifted by bright acidity.", pairing: "Pork belly with apple" },
  { bin: "C1", name: "Novracque", producer: "Pelzanne", age: 1, region: "Provence", country: "France",
    grape: "Grenache", colour: "rose", bottles: 11, cost: 12, price: 38, glass: 10, remaining: 0,
    from: 0, until: 1, note: "Watermelon and white pepper, dry and chalky.", pairing: "Tuna salad with olives" },
  { bin: "C2", name: "Pexalune", producer: "Pelzanne", age: 3, region: "Provence", country: "France",
    grape: "Mourvèdre", colour: "red", bottles: 6, cost: 33, price: 88, glass: 0, remaining: 0,
    from: 3, until: 12, note: "Savoury and tight today. Give it a few years.", pairing: "Duck confit" },
  { bin: "C3", name: "Rendovir", producer: "Druvasco", age: 9, region: "Piedmont", country: "Italy",
    grape: "Nebbiolo", colour: "red", bottles: 4, cost: 57, price: 150, glass: 0, remaining: 0,
    from: -1, until: 9, note: "Rose petal and tar with grippy tannin.", pairing: "Truffle risotto" },
  { bin: "C5", name: "Epplodrin", producer: "Druvasco", age: 4, region: "Veneto", country: "Italy",
    grape: "Garganega", colour: "white", bottles: 8, cost: 15, price: 44, glass: 0, remaining: 0,
    from: -3, until: -1, note: "Pear and almond, now losing its lift.", pairing: "Spring pea soup" },
  { bin: "D1", name: "Yaskomel", producer: "Ilmarisk", age: 5, region: "Mosel", country: "Germany",
    grape: "Riesling", colour: "white", bottles: 10, cost: 21, price: 58, glass: 14, remaining: 0,
    from: -3, until: 10, note: "Green apple and slate with a touch of sweetness.", pairing: "Spiced pork dumplings" },
  { bin: "D3", name: "Uskaret", producer: "Kasdrumo", age: 3, region: "Patagonia", country: "Argentina",
    grape: "Pinot Noir", colour: "red", bottles: 2, cost: 24, price: 64, glass: 15, remaining: 0,
    from: -1, until: 3, note: "Cranberry and wild herbs on a cool, lean frame.", pairing: "Mushroom tart" },
  { bin: "D4", name: "Wyndrabel", producer: "Quinbray", age: 5, region: "Hawke's Bay", country: "New Zealand",
    grape: "Syrah", colour: "red", bottles: 5, cost: 29, price: 79, glass: 0, remaining: 0,
    from: 1, until: 8, note: "Peppery and closed, still knitting together.", pairing: "Venison sausages" },
];

/** Returns a fresh copy of the sample cellar with windows anchored on `currentYear`. */
export function sampleCellar(currentYear: number): TourWine[] {
  return ROWS.map(({ age, from, until, ...row }) => ({
    ...row,
    id: row.bin,
    vintage: currentYear - age,
    from: currentYear + from,
    until: currentYear + until,
  }));
}
