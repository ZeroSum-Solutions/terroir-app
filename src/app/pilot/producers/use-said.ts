"use client";

import { useCallback, useState, type ComponentProps } from "react";

import type { SaidLine } from "../people/use-me";

/** What has just worked, for `SaidLine`. The line is one object for as long as it stands, so it takes the focus only once. */
export function useSaid() {
  const [said, setSaid] = useState<ComponentProps<typeof SaidLine>["said"]>(null);
  const say = useCallback((text: string) => setSaid({ tone: "ok", text, takesFocus: true, fresh: true }), []);
  const unsay = useCallback(() => setSaid(null), []);
  return { said, say, unsay };
}
