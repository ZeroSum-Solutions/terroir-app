const WORDS: Record<string, [one: string, many: string]> = {
  bottle: ["bottle", "bottles"], can: ["can", "cans"], keg: ["keg", "kegs"], bag_in_box: ["box", "boxes"],
};

/** What people call the thing they are counting. A kind the server did not give stays the neutral "package". */
export function packageWord(kind: string | null | undefined, count: number | string): string {
  const [one, many] = WORDS[kind ?? ""] ?? ["package", "packages"];
  return String(count) === "1" ? one : many;
}
