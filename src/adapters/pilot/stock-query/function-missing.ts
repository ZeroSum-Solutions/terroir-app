/**
 * Whether the error says that this very function is not in the database. The code alone is not enough: something
 * missing inside the function gives the same one, and so does the function with other arguments, which the API then
 * suggests in its hint. Those are faults, and falling back would hide them behind a slow read.
 * The API's wording around the name may differ between its versions, so only the name is looked for.
 */
export function isFunctionMissing(error: unknown, name: "pilot_stock_live_bottles" | "pilot_stock_summary"): boolean {
  const { code, message, hint } = error as { code?: unknown; message?: unknown; hint?: unknown };
  if (code === "PGRST202") return String(message).includes(`public.${name}(`) && !String(hint).includes(`public.${name}(`);
  return code === "42883" && String(message).startsWith(`function public.${name}(`);
}
