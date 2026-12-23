const VALUES: Readonly<Record<string, string>> = {
  rose: "rosé", off_dry: "off-dry", light: "light body", medium: "medium body", full: "full body",
};
export const valueWord = (value: string) => VALUES[value] ?? value;
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function listWords(items: readonly string[], join: "or" | "and"): string {
  const unique = [...new Set(items)];
  return unique.length < 2 ? unique.join("") : `${unique.slice(0, -1).join(", ")} ${join} ${unique[unique.length - 1]}`;
}
