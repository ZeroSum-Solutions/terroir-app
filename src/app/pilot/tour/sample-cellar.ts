import type { TourColour, TourWine } from "./types";

/**
 * Sample cellar for the guided tour.
 *
 * Every row here is invented sample data: the wine names, producers, stock
 * levels, costs, prices, notes and pairings are made up for the tour and do
 * not describe any real wine, producer or business. Drinking windows are set
 * relative to the year passed in, so the mix of wines past, closing, open and
 * still waiting stays the same whatever year the tour runs in.
 */

export const SAMPLE_VENUE = "Sample venue";
export const SAMPLE_COLLECTION = "Sample collection";

type Row = {
  bin: string;
  name: string;
  producer: string;
  /** Vintage as an offset from the current year. */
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
  { bin: "A01", name: "Hillside Red", producer: "Sample Estate Alder", age: 8,
    region: "Rhone Valley", country: "France", grape: "Syrah", colour: "red",
    bottles: 4, cost: 60, price: 140, glass: 20, remaining: 450, from: -4, until: 0,
    note: "Red cherry and a little spice. Soft and ready now.", pairing: "Mushroom and lentil stew" },
  { bin: "A02", name: "Coastal White No. 2", producer: "Sample Cellars North", age: 4,
    region: "Wachau", country: "Austria", grape: "Gruner Veltliner", colour: "white",
    bottles: 10, cost: 30, price: 80, glass: 15, remaining: 600, from: -2, until: 3,
    note: "Bright citrus and cut grass. Serve well chilled.", pairing: "Pork schnitzel with lemon" },
  { bin: "A03", name: "Chalk Cellar Brut", producer: "Sample House Linden", age: 10,
    region: "Sussex", country: "United Kingdom", grape: "Chardonnay", colour: "sparkling",
    bottles: 6, cost: 70, price: 170, glass: 30, remaining: 300, from: -4, until: 5,
    note: "Fine bubbles, green apple and a toasty finish.", pairing: "Smoked salmon blinis" },
  { bin: "A04", name: "Marl Slope Red", producer: "Sample Hill Vineyards", age: 8,
    region: "Sicily", country: "Italy", grape: "Nero d'Avola", colour: "red",
    bottles: 8, cost: 60, price: 150, glass: 0, remaining: 0, from: 2, until: 14,
    note: "Firm and closed for now. Leave it to rest.", pairing: "Aubergine bake with basil" },
  { bin: "A05", name: "Pale Garden Rose", producer: "Sample Bodega Birch", age: 2,
    region: "Navarra", country: "Spain", grape: "Garnacha", colour: "rose",
    bottles: 2, cost: 20, price: 60, glass: 12, remaining: 150, from: -1, until: 0,
    note: "Dry and pale with red berries. Drink it young.", pairing: "Grilled sardines" },
  { bin: "A06", name: "Gravel Bank Red", producer: "Sample Estate Rowan", age: 8,
    region: "Okanagan Valley", country: "Canada", grape: "Merlot", colour: "red",
    bottles: 4, cost: 60, price: 140, glass: 0, remaining: 0, from: 0, until: 12,
    note: "Dark fruit and firm grip. Decant before serving.", pairing: "Venison with blackberries" },
  { bin: "B01", name: "Sea Breeze White", producer: "Sample Island Estate", age: 3,
    region: "Santorini", country: "Greece", grape: "Assyrtiko", colour: "white",
    bottles: 9, cost: 20, price: 60, glass: 12, remaining: 0, from: -2, until: 1,
    note: "Pear, lime and a salty edge. Chill briefly.", pairing: "Steamed clams with garlic" },
  { bin: "B02", name: "Morning Cloud Pinot", producer: "Sample Ridge West", age: 5,
    region: "Willamette Valley", country: "United States", grape: "Pinot Noir", colour: "red",
    bottles: 11, cost: 40, price: 100, glass: 20, remaining: 0, from: -1, until: 4,
    note: "Red plum and a hint of earth. Light and fresh.", pairing: "Salmon with a soy glaze" },
  { bin: "B03", name: "Old Terrace Red", producer: "Sample Domaine Cedar", age: 14,
    region: "Bekaa Valley", country: "Lebanon", grape: "Cinsault", colour: "red",
    bottles: 3, cost: 35, price: 90, glass: 0, remaining: 0, from: -8, until: -2,
    note: "Fading fruit and dried herbs. Use it soon.", pairing: "Lamb kofta with yoghurt" },
  { bin: "B04", name: "Slate Step Pinot Gris", producer: "Sample Domaine Linde", age: 6,
    region: "Alsace", country: "France", grape: "Pinot Gris", colour: "white",
    bottles: 1, cost: 25, price: 70, glass: 14, remaining: 400, from: -3, until: 8,
    note: "Off dry with lime and stone. Lively acidity.", pairing: "Duck breast with orange" },
  { bin: "B05", name: "High Plain Carmenere", producer: "Sample Finca Alta", age: 5,
    region: "Maipo Valley", country: "Chile", grape: "Carmenere", colour: "red",
    bottles: 7, cost: 18, price: 55, glass: 11, remaining: 0, from: -2, until: 3,
    note: "Plush black fruit and a soft finish.", pairing: "Bean and chorizo stew" },
  { bin: "B06", name: "Valley Floor Pinot", producer: "Sample Cellars South", age: 7,
    region: "Burgundy", country: "France", grape: "Pinot Noir", colour: "red",
    bottles: 5, cost: 80, price: 190, glass: 0, remaining: 0, from: -1, until: 10,
    note: "Ripe blackcurrant and oak. Big and polished.", pairing: "Chicken braised in red wine" },
  { bin: "C01", name: "River Bend Primitivo", producer: "Sample Creek Estate", age: 9,
    region: "Puglia", country: "Italy", grape: "Primitivo", colour: "red",
    bottles: 2, cost: 30, price: 80, glass: 0, remaining: 0, from: -7, until: -1,
    note: "Jammy fruit beginning to tire. Pour it soon.", pairing: "Barbecue pork ribs" },
  { bin: "C02", name: "Slate Shore Verdejo", producer: "Sample Bodega Llano", age: 2,
    region: "Rueda", country: "Spain", grape: "Verdejo", colour: "white",
    bottles: 12, cost: 15, price: 48, glass: 10, remaining: 0, from: -1, until: 1,
    note: "Passion fruit and fresh herbs. Crisp and simple.", pairing: "Green asparagus with lemon" },
  { bin: "C03", name: "Mountain Rosado", producer: "Sample Bodega Sierra", age: 1,
    region: "Languedoc", country: "France", grape: "Cinsault", colour: "rose",
    bottles: 6, cost: 12, price: 40, glass: 9, remaining: 0, from: 0, until: 1,
    note: "Strawberry and a dry finish. Best this year.", pairing: "Cured ham and olives" },
  { bin: "C04", name: "Quiet Hill Sangiovese", producer: "Sample Podere Olmo", age: 4,
    region: "Tuscany", country: "Italy", grape: "Sangiovese", colour: "red",
    bottles: 6, cost: 35, price: 95, glass: 0, remaining: 0, from: 1, until: 10,
    note: "Sour cherry and firm tannin. Needs another year.", pairing: "Tomato pasta with basil" },
  { bin: "C05", name: "Sandstone Riesling", producer: "Sample Lake Vines", age: 3,
    region: "Finger Lakes", country: "United States", grape: "Riesling", colour: "white",
    bottles: 0, cost: 15, price: 45, glass: 10, remaining: 200, from: -2, until: 4,
    note: "Honeyed apple with a clean finish.", pairing: "Thai green curry" },
  { bin: "C06", name: "Valley Sparkling", producer: "Sample Sparkling House", age: 3,
    region: "Penedes", country: "Spain", grape: "Macabeo", colour: "sparkling",
    bottles: 4, cost: 20, price: 55, glass: 0, remaining: 0, from: 1, until: 3,
    note: "Crisp bubbles still settling. Rest it a while.", pairing: "Fried snacks and soft cheese" },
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
