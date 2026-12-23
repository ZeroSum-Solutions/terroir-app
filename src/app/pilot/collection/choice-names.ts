import type { CollectionWorkspace } from "@/domains/pilot/collection/contract";

type Identity = CollectionWorkspace["identities"][number];

/** The vintage as a person says it: a year, NV, or that nobody knows. */
export function vintageWords(identity: Pick<Identity, "vintage_kind" | "vintage_year">): string {
  return identity.vintage_year !== null ? String(identity.vintage_year) : identity.vintage_kind === "non_vintage" ? "NV" : "Vintage unknown";
}

/**
 * The short ID ending to show beside each choice: empty when its name is the
 * only one like it, and otherwise long enough to tell the matching names apart.
 */
export function choiceTails(choices: readonly { id: string; name: string }[]): (id: string) => string {
  const byName = new Map<string, string[]>();
  for (const { id, name } of choices) {
    const ids = byName.get(name);
    if (ids) ids.push(id); else byName.set(name, [id]);
  }
  const tails = new Map<string, string>();
  for (const ids of byName.values()) {
    if (ids.length < 2) continue;
    const longest = Math.max(...ids.map(id => id.length));
    let length = 8;
    while (length < longest && new Set(ids.map(id => id.slice(-length))).size < ids.length) length++;
    for (const id of ids) tails.set(id, `…${id.slice(-length)}`);
  }
  return id => tails.get(id) ?? "";
}

/** A choice's name, with its ID ending only when another choice has the same name. */
export function choiceNames(choices: readonly { id: string; name: string }[]): (id: string) => string {
  const names = new Map(choices.map(choice => [choice.id, choice.name]));
  const tail = choiceTails(choices);
  return id => [names.get(id) ?? "", tail(id)].filter(Boolean).join(" · ");
}
