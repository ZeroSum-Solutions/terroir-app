import type { ComponentType } from "react";
import type { CardKind, CardOf } from "@/lens/core/cards";
import { DrinkSoonCard, PickCard } from "@/lens/features/collector/cards";
import { CountProgressCard } from "@/lens/features/count/count-progress-card";
import { LocationCard } from "@/lens/features/ask/location-card";
import { OpenBottleCard, ServiceRecordCard } from "@/lens/features/service/cards";
import { ReceiveCard } from "@/lens/features/today/receive-card";
import { StockRowsCard } from "@/lens/features/wines/stock-rows-card";
import { BriefCard, NoteCard, UnavailableCard } from "./cards/basic-cards";

/** One component per card kind, from fixed paths. Slices replace the bodies and keep the names. */
export const cardRegistry: { [K in CardKind]: ComponentType<{ card: CardOf<K> }> } = {
  brief: BriefCard,
  note: NoteCard,
  unavailable: UnavailableCard,
  "receive.commit": ReceiveCard,
  "count-progress": CountProgressCard,
  "open-bottle": OpenBottleCard,
  "service.record": ServiceRecordCard,
  location: LocationCard,
  "stock-rows": StockRowsCard,
  "drink-soon": DrinkSoonCard,
  pick: PickCard,
};
