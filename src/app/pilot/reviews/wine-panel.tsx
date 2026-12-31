import type { ComponentType } from "react";

import type { WinePanelProps } from "../shell/wine-panels";
import { WinePrices } from "./wine-prices";
import { WineReviews } from "./wine-reviews";

/** Ratings and notes on this wine, and what members paid for it. */
export const WinePanel: ComponentType<WinePanelProps> = (props) => <><WineReviews {...props} /><WinePrices {...props} /></>;
