import { catalogEntry, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { converse } from "../demo-conversation.test-helper";

type Named = Parameters<typeof identity>[1];
type PackageKind = NonNullable<Parameters<typeof catalogEntry>[1]>["packageKind"];
export type TestWine = ReturnType<typeof identity> & { packageKind?: PackageKind };
export const wine = (n: number, producerName: string, wineName: string, vintageYear: number, { packageKind, ...more }: Partial<Named> & { packageKind?: PackageKind } = {}): TestWine =>
  ({ ...identity(n, { producerName, wineName, vintageYear, ...more }), ...(packageKind ? { packageKind } : {}) });

const listing = (wines: readonly TestWine[]): FakeData => ({
  stock: { lots: wines.map((one, index) => lot(index + 1, 1, 4, one, { locationLabel: "Cellar" })), bottles: [] },
  catalog: wines.map((one, index) => catalogEntry(index + 1, one)),
});

/** Says each message with only these wines on the list. `cards`: what was prepared, as [wine, how many, reference]. */
export async function receiveTalk(wines: readonly TestWine[], ...messages: string[]) {
  const { texts, last, receives } = await converse(messages, listing(wines));
  const cards = receives.map(([packageId, count, ref]) => [wines.find((one) => one.packageId === packageId), count, ref] as const);
  return { said: texts, last, cards };
}
