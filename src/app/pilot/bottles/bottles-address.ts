/** The page of one bottle, or without an id of those that left. `from` is the collection to go back to: somebody can have more than one, and without it they would have to choose. */
export function bottlesAddress(from: string | null, bottleId?: string): string {
  const asked = new URLSearchParams({ ...(bottleId === undefined ? {} : { id: bottleId }), ...(from === null ? {} : { tenantId: from }) }).toString();
  return asked ? `/pilot/bottles?${asked}` : "/pilot/bottles";
}
