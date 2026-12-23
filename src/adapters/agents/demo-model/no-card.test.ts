import { describe, expect, test } from "vitest";

import { sayTable, type Row } from "./said-table.test-helper";

/** What earlier versions were caught on, or once took: stock, and conversations (" > " between messages) that never prepare anything. */
const NO_CARD: readonly (readonly [rows: readonly Row[], said: readonly string[]])[] = [
  [["Alpha, Nebbiolo, 2019, 750, bottle, Cellar, 4", "Alpha, Nebbiolo, 2020, 750, bottle, Bin A, 5", "Alpha, Nebbiolo, 2020, 750, bottle, Cellar, 5", "Beta, Chablis, 2021, 750, bottle, Cellar, 4"], [
    "Receive 2 cases of Chablis > I counted 12 bottles", "Receive 6 bottles of Nebbiolo > I counted 2019", "Receive 6 bottles of Nebbiolo > counted 2019",
    "I counted 4 bottles of Nebbiolo > Is 2019 open? > 2019", "Receive 6 bottles of Nebbiolo > Is 2019 open? > 2019", "I counted 4 bottles of Nebbiolo > Is the 2019 open? > 2019",
    "Receive 6 bottles of Nebbiolo > Is the 2019 open? > 2019", "I counted 4 bottles of Nebbiolo > stock? > 2019", "Receive 6 bottles of Nebbiolo > stock? > 2019",
    "I counted 4 bottles of Nebbiolo > Change the music > 2019", "Receive 6 bottles of Nebbiolo > Change the music > 2019", "I counted 4 bottles of Nebbiolo > Latest delivery? > 2019",
    "Receive 6 bottles of Nebbiolo > Latest delivery? > 2019", "I counted 4 bottles of Nebbiolo > was it 2019 > 2019", "Receive 6 bottles of Nebbiolo > was it 2019 > 2019",
    "I counted 4 bottles of Nebbiolo > does 2019 taste good > 2019", "Receive 6 bottles of Nebbiolo > does 2019 taste good > 2019", "I counted 4 bottles of Nebbiolo > open the 2019 > 2019",
    "Receive 6 bottles of Nebbiolo > open the 2019 > 2019", "I counted 4 bottles of Nebbiolo > cancel the count", "Receive 6 bottles of Nebbiolo > cancel the count",
    "I counted 4 bottles of Nebbiolo > Cancel the delivery.", "Receive 6 bottles of Nebbiolo > Cancel the delivery.", "I counted 4 bottles of Nebbiolo > please cancel my request",
    "Receive 6 bottles of Nebbiolo > please cancel my request", "I counted 4 bottles of Nebbiolo > stop this count", "Receive 6 bottles of Nebbiolo > stop this count",
  ]],
  [["Beta, Chablis, 2020, 750, bottle, Cellar, 4"], [
    "Receive 6 x 2019 Chablis > 6", "Receive 6, 375ml Chablis > 6", "Receive 6 x 375 ml Chablis > 6", "Receive 6, 2019 Chablis > 6", "Receive 6 - 2019 Chablis > 6",
    "Receive 6, 1.5 L Chablis > 6", "Receive 6 cans of Chablis in 750 ml bottles", "Receive 2 cases of Chablis ref INV-8 > 12 bottles, not INV-9",
    "Receive 2 cases of Chablis ref INV-8 > 12 bottles, not invoice INV-9", "Receive 2 cases of Chablis ref INV-8 > 12 bottles, invoice unchanged",
    "Receive 2 cases of Chablis ref INV-8 > 12 bottles, it isn't ref INV-9", "Receive 2 cases of Chablis ref INV-8 > 12 bottles, no longer INV-9",
    "Receive 2 cases of Chablis ref INV-8 > 12 bottles, invoice pending", "Receive 2 cases of Chablis ref INV-8 > 12 bottles, invoice to follow",
    "Receive 2 cases of Chablis > invoice pending > 12 bottles", "Receive 6 bottles of Chablis po abc > Chablis", "Receive 6 bottles of Chablis ref #-ABC > Chablis",
    "Receive 6 bottles of Chablis delivery-note: abc > Chablis", "Receive 6 bottles of Chablis INV-11111111111111111111111111111111111111111111111111111111111111111 > Chablis",
    "Receive 6 bottles of Chablis ref AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA > Chablis", "Receive 2 cases of Chablis ref INV-8 > 12 bottles upstairs > 12 bottles",
  ]],
  [["Alpha, Nebbiolo, 2020, 750, bottle, Cellar, 4"], [
    "Receive 2019 Nebbiolo > 12", "Receive 6 bottles of Nebbiolo in the cellar > Nebbiolo", "Receive 6 bottles of Nebbiolo to Rack 2, ref INV-4 > Nebbiolo",
    "Receive 0 bottles of Nebbiolo into the back bar > Nebbiolo", "Receive 6 bottles of Nebbiolo in the walk-in > Nebbiolo", "Receive 6 bottles of Nebbiolo upstairs > Nebbiolo",
    "Receive 6 bottles of Nebbiolo at the host stand > Nebbiolo", "Receive 6 bottles of Nebbiolo in the humidor > Nebbiolo", "Receive 6 bottles of Nebbiolo to Table Nine > Nebbiolo",
    "Receive 6 bottles of Nebbiolo for the party > Nebbiolo", "Receive 6 bottles of Nebbiolo to the downstairs > Nebbiolo", "Receive 6 bottles of Nebbiolo in 2nd floor cellar > Nebbiolo",
    "Receive 6 bottles of Nebbiolo for the bar > Nebbiolo", "Receive 6 bottles of Nebbiolo, cellar > Nebbiolo", "Receive 6 bottles of Nebbiolo in the garage > Nebbiolo",
    "Receive 6 bottles of Nebbiolo on Monday",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Cellar, 4", "Alpha, Nebbiolo, 2020, 750, bottle, Bin A, 5", "Alpha, Nebbiolo, 2020, 750, bottle, Cellar, 5", "Beta, Chablis, 2021, 750, bottle, Bin A, 5"], [
    "I counted 4 bottles of Nebbiolo > 2018", "I counted 4 bottles of Nebbiolo > yes", "I counted 4 bottles of Nebbiolo > What’s in stock? > 2019",
    "I counted 4 bottles of Nebbiolo > how many bottles of Chablis are left?", "I counted 4 bottles of Nebbiolo > recent deliveries",
    "I counted 4 bottles of Nebbiolo > Can we receive Chablis?", "I counted 4 bottles of Nebbiolo > never mind > 2019", "Receive 6 bottles of Nebbiolo > never mind",
    "I counted 4 bottles of Nebbiolo > Cancel that. > 2019", "Receive 6 bottles of Nebbiolo > Cancel that.", "I counted 4 bottles of Nebbiolo > forget it > 2019",
    "Receive 6 bottles of Nebbiolo > forget it", "I counted 4 bottles of Nebbiolo > no thanks > 2019", "Receive 6 bottles of Nebbiolo > no thanks", "Receive 6 bottles of Nebbiolo > Alpha",
  ]],
  [["Beta, Chablis, 2021, 750, bottle, Cellar, 4"], [
    "Receive 2 cases of Chablis > 750", "Receive 6 Chablis 150 L > yes", "Receive 6 Chablis 150 L", "Receive 6 bottles of 0L Chablis > yes", "Receive 6 bottles of 0L Chablis",
    "Can we receive 150 L Chablis?", "Receive 1,200 bottles of Chablis > Chablis", "Receive 2,000 Chablis > Chablis", "Receive 2 cases of Chablis ref INV-8 > ref 123 456 > 12",
    "Receive 2 cases of Chablis > 12 bottles in the cellar > 12 > yes",
  ]],
  [["Beta, Chablis, 2020, 750, bottle, Cellar, 4", "Gamma, Merlot, 2021, 750, bottle, Cellar, 4"], [
    "Receive 2 cases of Chablis ref INV-8 > A dozen bottles of Merlot ref INV-9 > 12 bottles", "Receive 2 cases of Chablis ref INV-8 > a dozen 375ml bottles > 12 bottles",
    "Receive 2 cases of Chablis ref INV-8 > a dozen cans > 12 bottles", "Receive 2 cases of Chablis ref INV-8 > 6-12 bottles of Merlot > 12 bottles",
    "Receive 2 cases of Chablis ref INV-8 > a dozen of the 2019 > 12 bottles", "Receive 2 cases of Chablis ref INV-8 > 750 bottles and 12",
    "Receive 2 cases of Chablis ref INV-8 > 2019 bottles and 12", "Receive 2 cases of Chablis ref INV-8 > 750 bottles, Merlot", "Receive 2 cases of Chablis ref INV-8 > 750 bottles, 375 ml",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Cellar, 9"], [
    "I counted 4-5 bottles of Nebbiolo", "I counted 4 or 5 bottles of Nebbiolo", "I counted 4 bottles of Nebbiolo minus 2", "I counted 4 bottles of Nebbiolo and 3 of Chablis",
    "At the bar I counted 4 bottles of Nebbiolo", "In the bar, we counted 4 Nebbiolo", "I counted 2 bottles of Neb",
  ]],
  [["Beta, Chablis, 2021, 750, bottle, Cellar, 4", "Gamma, Merlot, 2022, 750, bottle, Cellar, 4"], [
    "Receive 6 bottles of Chablis and 4 bottles of Merlot > Merlot > yes", "Receive 6 bottles of Chablis and 4 Merlot > Merlot > yes", "Receive 6 bottles of Chablis and Merlot > Merlot > yes",
    "Receive 2 cases of Chablis > 12 bottles, not that one > 6 > yes", "Receive 2 cases of Chablis > 6 bottles of Merlot > 6 > yes",
    "Receive 2 cases of Chablis > 12 bottles of Chablis and 6 bottles of Merlot > 6 > yes",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Rack 1, 450 ml", "Alpha, Nebbiolo, 2019, 750, bottle, Rack 1, 5", "Alpha, Nebbiolo, 2020, 750, bottle, Rack 2, 450 ml", "Alpha, Nebbiolo, 2020, 750, bottle, Rack 2, 5"], [
    "I counted 200 ml of Nebbiolo > 750 ml of the 2019", "I counted 200 ml of Nebbiolo > 2019, 750 ml", "I counted 4 bottles of Nebbiolo > the open 2019",
    "I counted 4 bottles of Nebbiolo > open bottle 2019", "I counted 4 bottles of Nebbiolo > 2019 open? Thanks",
  ]],
  [["Alpha, Magnum Red, 2019, 750, bottle, Cellar, 9"], [
    "I counted 4 Red magnums", "I counted 4 magnums of Magnum Red", "I counted 4 magnums of Red 750 ml", "I counted 4 sealed magnum", "I counted 4 Magnum in the cellar",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Cellar, 5", "Alpha, Nebbiolo, 2020, 750, bottle, Bar, 5", "Beta, Chablis, 2021, 750, bottle, Bin A, 5"], [
    "I counted 4.5 bottles of Chablis > I received 12 bottles", "I counted 4 bottles of Nebbiolo > just received 6 bottles of the 2019",
    "I counted 4 bottles of Nebbiolo > 6 bottles of the 2019 arrived", "I counted 4 bottles of Nebbiolo > we got 6 bottles of the 2019",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Cellar, 5", "Alpha, Nebbiolo, 2020, 750, bottle, Cellar, 5", "Beta, Chablis, 2021, 750, bottle, Cellar, 5"], [
    "I counted 4 bottles of Nebbiolo > count 4 of the 2021", "I counted 4 bottles of Nebbiolo > I just counted 4 of the 2021",
    "I counted 4 bottles of Nebbiolo > we have counted only 4 of the 2021", "I counted 4 bottles of Nebbiolo > exact count 4 of the 2021",
  ]],
  [["Producer A, Nebbiolo, 2011, 750, bottle, Bin 1, 3", "Producer B, Nebbiolo, 2012, 750, bottle, Bin 2, 3", "Producer C, Nebbiolo, 2013, 750, bottle, Bin 3, 3", "Producer D, Nebbiolo, 2014, 750, bottle, Bin 4, 3", "Producer E, Nebbiolo, 2015, 750, bottle, Bin 5, 3", "Producer F, Nebbiolo, 2016, 750, bottle, Bin 6, 3", "Producer G, Nebbiolo, 2017, 750, bottle, Bin 7, 3", "Producer H, Nebbiolo, 2018, 750, bottle, Bin 8, 3", "Producer I, Nebbiolo, 2019, 750, bottle, Bin 9, 3"], [
    "I counted 4 bottles of Nebbiolo > Producer H", "I counted 4 bottles of Nebbiolo > Change the music", "Receive 6 bottles of Nebbiolo > Producer H",
    "Receive 6 bottles of Nebbiolo > Change the music",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Bar, 9", "Alpha, Nebbiolo, 2019, 750, bottle, Cellar, 9"], [
    "I counted 2 boxes of Nebbiolo > the bar", "I counted 2 cans of Nebbiolo > the bar", "I counted 4 bottles of Neb > the bar", "I counted 4 Neb 750 > Nebbiolo in the bar",
  ]],
  [["Alpha, Bin 389, 2020, 750, bottle, Cellar, 4"], [
    "I counted 2 cases of Bin 389 > 389", "I counted 2 cases of Bin 389 > 389 > 5000", "Receive 2 cases of Bin 389 > 389", "Receive 2 cases of Bin 389 > 389 > 5000",
  ]],
  [["Gamma, Pinotage, 2020, 750, bottle, Cellar, 4"], [
    "Receive 6 bottles of Pinot > 2020", "Receive 6 bottles of Pinot > 750 ml", "Receive 6 bottles of Pinot > yes, 2020 bottles",
    "Receive 6 bottles of Pinot ref INV-8 > yes, 12 bottles in the cellar, ref INV-9 > yes",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Cellar, 4", "Barone, Nebbiolo, 2018, 750, bottle, Cellar, 5"], [
    "I counted 4 bottles of Nebbiolo > in the bar", "I counted 4 bottles of Nebbiolo > bar", "I counted 4 bottles of Nebbiolo > at the bar",
  ]],
  [["Alpha, Spritz, 2019, 250, can, Bar, 9", "Alpha, Spritz, 2019, 250, can, Cellar, 9"], [
    "I counted 4 kegs of Spritz > the bar", "I counted 4 bottles of Spritz > the bar", "I counted 2 cases of Spritz > 24 bottles",
  ]],
  [["Alpha, Nebbiolo 2019, 2020, 750, bottle, Bar, 9", "Alpha, Nebbiolo 2019, 2020, 750, bottle, Cellar, 9"], [
    "I counted 4 bottles of Nebbiolo 2019 > the bar", "I counted 4 bottles of Neb 2019 > Nebbiolo in the bar", "I counted 4 bottles of Neb 2019 > the 2020 in the bar",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Bar, 9"], [
    "No count 4 bottles of Nebbiolo", "I counted 2 bottles of Nebbiolo 2018", "I counted 2 bottles of Nebbiolo from Omega",
  ]],
  [["Alpha, Magnum Red, 2019, 750, bottle, Cellar, 9", "Beta, Red, 2019, 1500, bottle, Bar, 9"], [
    "I counted 4 magnums in the bar", "I counted 4 sealed magnums", "I counted 4 bottles of Magnum",
  ]],
  [["Eta, Barolo, 2019, 750, bottle, Cellar, 4", "Eta, Barolo, 2020, 750, bottle, Cellar, 4"], [
    "Receive 6 bottles of 2015 Barolo", "Receive 6 bottles of Barolo > the 2019 in the bar > 2019", "Receive 6 bottles of Barolo > the 2019 in the wine bar > 12 > yes",
  ]],
  [["Beta, Chablis, 2020, 750, can, Cellar, 4"], [
    "Receive 6 Chablis in 750 ml bottles", "Receive 6 Chablis in bottles", "Receive 6 cans of Chablis in 750 ml bottles",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Barrel Room, 5"], [
    "I counted 4 bottles of Nebbiolo in the bar > Change the music", "I counted 4 bottles of Nebbiolo in the bar > yes no",
  ]],
  [["Alpha, Nebbiolo, 2020, 750, bottle, Cellar, 4", "Alpha, Nebbiolo, 2021, 750, bottle, Cellar, 5", "Beta, Chablis, 2019, 750, bottle, Cellar, 5"], [
    "I counted 4 bottles of Nebbiolo > I counted 4 of the 2019", "I counted 4 bottles of Nebbiolo > I counted 6 of the 2019",
  ]],
  [["Alpha, Magnum Red, 2019, 750, bottle, Cellar, 9", "Beta, Red, 2019, 1500, bottle, Cellar, 9"], [
    "I counted 4 sealed magnum", "I counted 4 Magnum in the cellar",
  ]],
  [["Beta, Red, 2019, 1500, bottle, Cellar, 9"], [
    "I counted 4 sealed magnum", "I counted 4 Magnum in the cellar",
  ]],
  [["Alpha, Open Chablis, 2019, 750, bottle, Cellar, 9", "Open Road, Chablis, 2019, 750, bottle, Bar, 9"], [
    "I counted 2 open Chablis in Bar", "I counted 2 open Chablis > the bar",
  ]],
  [["Alpha, Turn Right, 2019, 750, bottle, Bar, 9"], [
    "I counted 4 bottles of Turn Left, 750 ml", "I counted 4 bottles of Turn Left in the bar",
  ]],
  [["Alpha, Spritz, 2019, 250, can, Cellar, 9", "Alpha, Spritz, 2019, 250, keg, Bar, 9"], [
    "I counted 2 cases of Spritz > 24 bottles in the bar", "I counted 2 cases of Spritz > 24 bottles",
  ]],
  [["Epsilon, Bin 389, 2019, 750, bottle, Cellar, 4"], [
    "Receive 2 cases of Bin 389 > 389", "Receive 750 ml Bin 389 > 389 > 2019",
  ]],
  [["Delta, 19Crimes, 2021, 750, bottle, Cellar, 4"], [
    "Receive 2 cases of 19Crimes > 19", "Receive 0 bottles of 19Crimes > 19",
  ]],
  [["Delta, 19 Crimes Red, 2019, 750, bottle, Cellar, 4", "Delta, Crimes Red, 2020, 750, bottle, Cellar, 4"], [
    "Receive 19 Crimes Red 2020 > 6",
  ]],
  [["Alpha, Magnum Red, 2020, 750, bottle, Cellar, 4", "Alpha, Red, 2020, 1500, bottle, Cellar, 4"], [
    "I counted 6 magnum Red", "Receive 6 magnum Red",
  ]],
  [["Zeta, Cellar Reserve, 2019, 750, bottle, Cellar, 4", "Zeta, Cellar Reserve, 2020, 750, bottle, Cellar, 4"], [
    "Receive 6 bottles of Cellar Reserve > the 2019 in the cellar > 12 > yes", "Receive 6 bottles of Cellar Reserve > the 2019 in the wine cellar > 12 > yes",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, can, Cellar, 4", "Alpha, Nebbiolo, 2020, 750, can, Cellar, 4"], [
    "Receive 2 cases of Nebbiolo > 12 bottles of the 2019",
  ]],
  [["Alpha, Nebbiolo, 2020, 750, bottle, Rack 1, 450 ml", "Alpha, Nebbiolo, 2020, 750, bottle, Rack 1, 5", "Alpha, Nebbiolo, 2021, 750, bottle, Rack 2, 450 ml", "Alpha, Nebbiolo, 2021, 750, bottle, Rack 2, 5", "Beta, Chablis, 2019, 750, bottle, Rack 3, 450 ml", "Beta, Chablis, 2019, 750, bottle, Rack 3, 5"], [
    "I counted 4 bottles of Nebbiolo > I counted 200 ml of the 2019",
  ]],
  [["Alpha, Nebbiolo, 2020, 750, bottle, Bar, 5", "Garden, Nebbiolo, 2019, 750, bottle, Cellar, 5"], [
    "I counted 4 bottles of Nebbiolo > in the garden",
  ]],
  [["Alpha, Nebbiolo, 2020, 750, bottle, Cellar, 4", "Producer B, Nebbiolo, 2019, 750, bottle, Cellar, 4"], [
    "Receive 6 bottles of Nebbiolo > Producer A",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Cellar, 4", "Beta, Chablis, 2021, 750, bottle, Cellar, 4"], [
    "Receive 6 bottles of Chablis 2015 > Change the music",
  ]],
  [["Beta, Chablis, 2021, 750, bottle, Bar, 450 ml", "Beta, Chablis, 2021, 750, bottle, Bar, 6"], [
    "I counted 4 Chablis 750",
  ]],
  [["Beta, Chablis, 2021, 750, bottle, Bar, 9", "Beta, Chablis, 2021, 750, bottle, Cellar, 9"], [
    "I counted 4 Chablis 750 > the bar",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Bar Right, 9"], [
    "I counted 4 bottles of Nebbiolo in Bar Left",
  ]],
  [["Alpha, Magnum Red, 2019, 750, bottle, Bar, 9", "Beta, Red, 2019, 1500, bottle, Cellar, 9"], [
    "I counted 4 bottles of Red > the magnum",
  ]],
  [["Beta, Chablis, 2021, 750, bottle, Bar, 9"], [
    "I counted 1 case Chablis",
  ]],
  [["Alpha, Magnum Red, 2019, 750, bottle, Bar, 9", "Alpha, Magnum Red, 2019, 750, bottle, Cellar, 9"], [
    "I counted 4 bottles of Red magnum > the bar",
  ]],
  [["Alpha, Turn Right, 2019, 750, bottle, Bar, 9", "Alpha, Turn Right, 2019, 750, bottle, Cellar, 9"], [
    "I counted 4 bottles of Turn Left > the bar",
  ]],
  [["Alpha, Red Left, 2019, 750, bottle, Cellar, 9", "Alpha, Red, 2019, 750, bottle, Bar, 9"], [
    "I counted 4 bottles of Red left in the bar",
  ]],
  [["Alpha, B Cuvée, 2019, 750, bottle, Bar, 1", "Alpha, B Cuvée, 2019, 750, bottle, Bar, 450 ml"], [
    "I counted 300 ml of a Cuvée",
  ]],
  [["Alpha, Cuvée A, 2019, 750, bottle, Bar, 9", "Alpha, Cuvée B, 2019, 750, bottle, Bar, 9"], [
    "I counted 4 bottles of Alpha A",
  ]],
  [["Alpha, Spritz, 2019, 250, keg, Bar, 9", "Alpha, Spritz, 2019, 250, keg, Cellar, 9"], [
    "I counted 4 kegs of Spritz > the bottles in the bar",
  ]],
  [["Gamma, Riesling, 2019, 750, bottle, Bar, 6"], [
    "I counted 2.5 bottles > 2",
  ]],
  [["Delta, Prosecco, 2019, 750, bottle, Bar, 9"], [
    "I counted 2 bottles of Rosé",
  ]],
  [["Delta, Cuvée B, 2019, 750, bottle, Bar, 9"], [
    "I counted 2 bottles of Cuvée A",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Bin B, 9"], [
    "I counted 4 bottles of Nebbiolo in Bin A",
  ]],
  [["Alpha, Nebbiolo, 2019, 750, bottle, Rack 2, 8", "Cellar Estate, Nebbiolo, 2019, 750, bottle, Bar, 9"], [
    "I counted 4 bottles of Nebbiolo > Cellar",
  ]],
  [["Gamma, Pinotage, 2022, 750, bottle, Cellar, 4"], [
    "Receive 0 bottles of Pinot > 6",
  ]],
  [["Zeta, Reserve B, 2020, 750, bottle, Cellar, 4"], [
    "Receive 6 bottles of Reserve A",
  ]],
  [["Epsilon, Bin 389, 2020, 750, bottle, Cellar, 4"], [
    "Receive 6 bottles of Bin 750",
  ]],
  [["Zeta, Cuvée A, 2020, 750, bottle, Cellar, 4", "Zeta, Cuvée B, 2020, 750, bottle, Cellar, 4"], [
    "Receive 6 bottles of Cuvée A magnum",
  ]],
  [["Beta, Chablis, 2020, 750, bottle, Cellar, 4", "Iota, Chablis, 2020, 750, bottle, Cellar, 4"], [
    "Receive 0 bottles of Chablis > a dozen cans > 12 > Beta",
  ]],
  [["Zeta, Meadow at Dawn, 2020, 750, bottle, Cellar, 4"], [
    "Receive 6 bottles of Meadow at Dwn",
  ]],
  [["Beta, Chablis, 2019, 1500, bottle, Cellar, 4", "Beta, Chablis, 2020, 750, bottle, Cellar, 4"], [
    "Receive 750 Chablis 2019 > 6",
  ]],
  [["Zeta, Cellar Reserve, 2020, 750, bottle, Cellar, 4"], [
    "Receive 6 bottles of Cellar Reserve in the cellar",
  ]],
  [["Alpha, Cuvée B, 2020, 750, bottle, Cellar, 4"], [
    "I counted 6 bottles of Cuvée A > Receive 6 bottles of Cuvée A",
  ]],
  [["A Mano, Cuvée B, 2020, 750, bottle, Cellar, 4"], [
    "I counted 6 bottles of Cuvée A > Receive 6 bottles of Cuvée A",
  ]],
  [["Alpha, B Cuvée, 2020, 750, bottle, Cellar, 4"], [
    "I counted 6 bottles of A Cuvée > Receive 6 bottles of A Cuvée",
  ]],
  [["Block 2, Cuvée 1, 2020, 750, bottle, Cellar, 4"], [
    "I counted 6 bottles of Cuvée 2 > Receive 6 bottles of Cuvée 2",
  ]],
  [["Eta, Barolo, 2019, 750, bottle, Cellar, 4"], [
    "Receive 750 ml Barolo > 750 > 2019",
  ]],
  [["Epsilon, Bin 28, 2019, 750, bottle, Cellar, 4", "Epsilon, Bin 389, 2019, 750, bottle, Cellar, 4"], [
    "Receive 0 bottles of Bin > 389 > Bin 389",
  ]],
];

describe("never prepares a card", () => {
  test.each(NO_CARD.flatMap(([rows, said]) => said.map((talk) => [talk, rows] as const)))("%s", async (talk, rows) => {
    expect((await sayTable(rows, talk.split(" > "))).cards).toEqual([]);
  });
});
