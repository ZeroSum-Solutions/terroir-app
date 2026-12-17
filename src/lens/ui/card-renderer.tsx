"use client";

import type { ComponentType } from "react";
import type { Card } from "@/lens/core/cards";
import { cardRegistry } from "./card-registry";

/** Renders a catalogue card through the registry. */
export function CardRenderer({ card }: { card: Card }) {
  const Component = cardRegistry[card.kind] as ComponentType<{ card: Card }>;
  return <Component card={card} />;
}
