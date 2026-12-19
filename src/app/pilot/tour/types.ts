import type { Dispatch, SetStateAction } from "react";

/**
 * Shared contract for the sample cellar tour. Everything in the tour runs on
 * in-memory synthetic data: no request leaves the page and no stock changes.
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

export type TourPanelProps = {
  wines: TourWine[];
  role: TourRole;
  currentYear: number;
  openWine: (id: string) => void;
  go: (screen: TourScreen) => void;
  ask: (query?: string) => void;
  propose: (id: string, action: StockAction, amount: number) => void;
};

export type CountEntry = { expected: number; value: number; reason: string; submitted?: boolean };
export type CountEntries = Record<string, CountEntry>;

export type CountPanelProps = TourPanelProps & {
  entries: CountEntries;
  setEntries: Dispatch<SetStateAction<CountEntries>>;
};
export type ServicePanelProps = TourPanelProps & { size: number; setSize: (size: number) => void };
export type WineDetailProps = TourPanelProps & { wine: TourWine; size: number };
export type AskPanelProps = TourPanelProps & { query: string; remember: (query: string) => void };
