/**
 * Normalizes to NFC, strips Latin combining marks, lowercases, and folds Greek final sigma so partial
 * queries match consistently without collapsing distinct non-Latin scripts.
 */
export function foldSearchText(value: string): string {
  return value
    .normalize("NFC")
    .replace(/\p{Script=Latin}\p{Mn}*/gu, (segment) => segment.normalize("NFD").replace(/\p{Mn}+/gu, ""))
    .toLowerCase()
    .replace(/ς/gu, "σ");
}
