/**
 * Shared contract for the sample cellar tour. The tour keeps its synthetic
 * cellar in memory: its own code makes no request and changes no real stock.
 * The pilot shell around it still makes its usual workspace request.
 */
export type TourRole = "collector" | "owner" | "manager" | "staff";
export type TourScreen = "cellar" | "atlas" | "insights" | "service" | "count" | "overview";
export type TourColour = "red" | "white" | "rose" | "sparkling";

export type TourWine = {
  id: string;
  name: string;
  producer: string;
  vintage: number;
  grape: string;
  region: string;
  country: string;
  colour: TourColour;
  bin: string;
  /** Sealed bottles on hand. */
  bottles: number;
  cost: number;
  price: number;
  /** By-the-glass price; 0 when the wine is not poured by the glass. */
  glass: number;
  /** Millilitres left in the open bottle; 0 when none is open. */
  remaining: number;
  /** First and last year of the drinking window. */
  from: number;
  until: number;
  note: string;
  pairing: string;
};

export type StockAction = "drink" | "pour" | "count" | "open";
