import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { deliveryCandidate, deliveryId as id, deliveryRow } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
import { newDeliveryRow, type DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { CsvReview } from "../csv-review";
import { ListRow } from "./list-row";
import { SaveCheck } from "./save-check";

vi.mock("@/components/terroir-ui/action-island", () => ({ ActionIsland: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
const nothing = () => undefined;
const text = (html: string) => html.replaceAll(/<[^>]+>/g, " ").replaceAll(/\s+/g, " ");
const totals = (rows: DeliveryRow[]) => text(renderToStaticMarkup(<CsvReview locked={false} onClear={nothing}
  delivery={{ draft: { version: 2, scope: { actorUserId: id(1), businessId: id(2), venueId: id(3) }, kind: "csv", sourceText: "wine", activeRowId: null, rows }, blocked: false, notice: "" } as unknown as Parameters<typeof CsvReview>[0]["delivery"]} />));

describe("what the delivery list says about its numbers", () => {
  it("shows the number an earlier receipt was really saved under", () => {
    const row = deliveryRow({ sourceRef: "INV-7" });
    const html = text(renderToStaticMarkup(<SaveCheck rows={[row]} venueName="Venue" history="ready" reason={null} locked={false} onSave={nothing} onBack={nothing}
      warnings={[{ rowId: row.id, sourceRow: row.sourceRow, alsoRows: [], earlier: [{ packageCount: 6, receivedAt: "2026-12-01T10:00:00Z", sourceRef: "inv 7" }, { packageCount: 2, receivedAt: "2026-12-02T10:00:00Z", sourceRef: "Inv7" }] }]} />));
    expect(html).toMatch(/Already received under inv 7: 6 bottles .*\. Already received under Inv7: 2 bottles/);
    expect(html).not.toContain("received under INV-7");
  });
  it("says that the number of a receipt saved by an older version is unknown", () => {
    const row = { ...newDeliveryRow(id(9), 2, "Old wine", "INV-1"), status: "legacy_recorded" as const, legacyReceiptId: id(10) };
    const show = (patch: Partial<DeliveryRow>) => text(renderToStaticMarkup(<ListRow doubt={null} counted={false} onCounted={() => {}} row={{ ...row, ...patch }} match={null} looking={false} ticked={false} locked={false} inForm={false} onTick={nothing} onChange={nothing} onChoose={nothing} onSearch={nothing} />));
    expect(show({})).toContain("Saved to stock · quantity unknown.");
    expect(show({ accepted: "6", candidate: deliveryCandidate })).toContain("Saved to stock: 6 bottles of");
  });
  it("says that the entry form's check settled a doubt instead of showing a tick nobody can take away", () => {
    const show = (counted: boolean | "form") => renderToStaticMarkup(<ListRow doubt="Check this count." counted={counted} onCounted={() => {}} row={deliveryRow({ sourceRow: 2 })} match={null} looking={false} ticked={false} locked={false} inForm={false} onTick={nothing} onChange={nothing} onChoose={nothing} onSearch={nothing} />);
    expect(text(show("form"))).toContain("You checked the numbers of row 2."); expect(show("form")).not.toContain("count single bottles");
    expect(text(show(true))).toContain("The numbers of row 2 count single bottles"); expect(text(show(true))).not.toContain("You checked");
  });
  it("doesn't pass off counts nobody has checked as the totals", () => {
    const row = deliveryRow({ sourceRow: 2 }), checked = { ...row, id: id(12), sourceRow: 3, confirmedRevision: row.revision };
    expect(totals([{ ...row, confirmedRevision: null }, checked])).toContain("Totals so far in packages, with 1 row nobody has checked: ordered");
    expect(totals([checked])).toContain("Totals in packages: ordered");
  });
});
