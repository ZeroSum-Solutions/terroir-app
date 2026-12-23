import { useState } from "react";
import type { CountView } from "./count-progress";

/** The walk's filters, and the line a person is working in: it stays on screen while its number passes through one the view would hide. */
export function useCountFilters() {
  const [query, setQuery] = useState(""), [place, setPlace] = useState(""), [view, setShownView] = useState<CountView>("all");
  const [editing, setEditing] = useState<string | null>(null);
  const setView = (next: CountView) => { setEditing(null); setShownView(next); };
  const focusLine = (key: string) => setEditing(current => current === key ? current : null);
  return { query, setQuery, place, setPlace, view, setView, editing, setEditing, focusLine };
}
