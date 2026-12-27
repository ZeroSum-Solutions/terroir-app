import { entry as bottles } from "../bottles/entry";
import { entry as clubs } from "../clubs/entry";
import { entry as feed } from "../feed/entry";
import { entry as inbox } from "../inbox/entry";
import { entry as label } from "../label/entry";
import { entry as learn } from "../learn/entry";
import { entry as market } from "../market/entry";
import { entry as people } from "../people/entry";
import { entry as producers } from "../producers/entry";
import { entry as safety } from "../safety/entry";
import { entry as storage } from "../storage/entry";
import { entry as story } from "../story/entry";
import { entry as wines } from "../wines/entry";
import type { LaneEntry } from "./lane-entry";

/** Reviews and Media have no page of their own: they show inside other lanes' pages, so they have no entry. */
export const LANE_ENTRIES = { bottles, clubs, feed, inbox, label, learn, market, people, producers, safety, storage, story, wines };
export type LaneEntries = Record<keyof typeof LANE_ENTRIES, LaneEntry>;
