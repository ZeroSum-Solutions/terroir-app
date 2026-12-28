import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CELLAR_HEADINGS, workbook } from "@/test/fixtures/workbook";
import { CellarImport } from "./cellar-import";

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const place = { businessId: id(1), venueId: id(2) };
const settings = (currency: string | null) => ({ version: 1, ...place, settingsVersion: 1, timeZone: null, dayStartHour: null, currency, updatedAt: null, canEdit: true, recordedCurrencies: recorded, accountId: id(90) });
const saves: { currency: string; lines: { row: number; producer: string; wine: string }[] }[] = [];
let recorded: string[] = [];
let answer: (body: (typeof saves)[number]) => Response, currency: string | null, root: Root, container: HTMLElement;
const onSaved = vi.fn();
const ok = (body: (typeof saves)[number]) => Response.json({ version: 1, kind: "import_cellar", ...place, lines: body.lines.length, deliveries: body.lines.length, bottles: body.lines.length * 6, savedBefore: 0 });

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  saves.length = 0; onSaved.mockClear(); answer = ok; currency = "USD"; recorded = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json(settings(currency));
    const body = JSON.parse(String(init.body)); saves.push(body);
    return answer(body);
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

const mount = (listedWines = 0) => act(async () => root.render(<CellarImport account={id(90)} {...place} venueName="Dining room" listedWines={listedWines} cleared={0} onSaved={onSaved} />));
const wait = (words: string) => vi.waitFor(async () => { await act(async () => { await new Promise((done) => setTimeout(done, 5)); }); expect(container.textContent).toContain(words); }, 4_000);
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(text))!;
const press = (text: string) => act(async () => button(text).click());
const cellar = (rows: number) => new File([workbook([CELLAR_HEADINGS, ...Array.from({ length: rows }, (_, index) => [2000 + index % 20, null, `Domaine Exemplier Chablis ${index}`, 6, 10, 60])])], "Cellar list.xlsx");
async function drop(file: File, types = ["Files"]) {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.assign(event, { dataTransfer: { types, files: [file] } });
  await act(async () => { document.body.dispatchEvent(event); });
  return event.defaultPrevented;
}

it("takes a file dropped anywhere on the page, shows it and saves it in order only when asked", async () => {
  await mount();
  expect(fetch).not.toHaveBeenCalled();
  expect(await drop(cellar(450))).toBe(true);
  await wait("Check before saving");
  expect(container.textContent).toContain("2,700");
  expect(container.textContent).toContain("USD 27,000.00");
  expect(saves).toHaveLength(0);
  await press("Save 450 wines");
  await wait("450 wines and 2,700 bottles saved for Dining room.");
  expect(saves.map((body) => [body.lines.length, body.lines[0].row])).toEqual([[200, 2], [200, 202], [50, 402]]);
  expect(onSaved).toHaveBeenCalledTimes(1);
});

it("leaves dragged words alone", async () => {
  await mount();
  expect(await drop(cellar(1), ["text/plain"])).toBe(false);
  expect(container.textContent).not.toContain("Check before saving");
});

it("sends an unknown outcome again by itself, and stops where a refusal came", async () => {
  await mount();
  await drop(cellar(250));
  await wait("Check before saving");
  let sends = 0;
  answer = (body) => { sends += 1; return sends === 1 ? Response.json({ message: "Busy." }, { status: 503 }) : sends === 2 ? ok(body) : Response.json({ code: "STOCK_OPERATION_CONFLICT", message: "Saved with other details." }, { status: 409 }); };
  await press("Save 250 wines");
  await wait("Saved with other details.");
  expect(saves.map((body) => body.lines[0].row)).toEqual([2, 2, 202]);
  expect(container.textContent).toContain("Saved 200 of 250 wines");
  expect(button("Back to the list")).toBeUndefined();
  answer = ok;
  await press("Send the rest again");
  await wait("250 wines and 1,500 bottles saved");
  expect(saves.at(-1)?.lines[0].row).toBe(202);
});

it("shows a producer it wasn't sure of, and saves the name the person gives", async () => {
  await mount(3);
  await drop(new File([workbook([CELLAR_HEADINGS, [2015, null, "Exemplier Zorba Kalimba", 6, 10, 60]])], "a.xlsx"));
  await wait("Producers to check · 1");
  expect(container.textContent).toContain("already has 3 wines");
  const input = container.querySelector<HTMLInputElement>("section li input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Exemplier");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
  expect(container.textContent).toContain("Wine: Zorba Kalimba");
  await press("Save 1 wine");
  await wait("1 wine and 6 bottles saved");
  expect(saves[0].lines[0]).toMatchObject({ producer: "Exemplier", wine: "Zorba Kalimba" });
});

it("asks for the currency when the venue has none, before a cost can be saved", async () => {
  currency = null;
  await mount();
  await drop(cellar(1));
  await wait("Choose the currency of the costs first.");
  expect(button("Save 1 wine").disabled).toBe(true);
  const select = container.querySelector("select")!;
  await act(async () => { select.value = "JPY"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(container.textContent).toContain("JPY 60");
  await press("Save 1 wine");
  await wait("saved for Dining room");
  expect(saves[0]).toMatchObject({ currency: "JPY", lines: [{ costMinor: "10" }] });
});

it("says why a file can't be read, and takes the next one", async () => {
  await mount();
  await drop(new File(["%PDF"], "list.pdf"));
  await wait("Terroir reads .xlsx and CSV files.");
  await drop(cellar(1));
  await wait("Check before saving");
});

it("takes the one currency a venue's costs are already in", async () => {
  currency = null; recorded = ["USD"];
  await mount(1);
  await drop(cellar(1));
  await wait("USD 60.00");
  expect(button("Save 1 wine").disabled).toBe(false);
});

it("shows every wine, a hundred at a time", async () => {
  await mount();
  await drop(cellar(250));
  await wait("Check before saving");
  const every = [...container.querySelectorAll("details")].at(-1)!;
  await act(async () => { every.open = true; every.dispatchEvent(new Event("toggle")); });
  expect(every.querySelectorAll("li")).toHaveLength(100);
  await press("Show 100 more");
  await press("Show 50 more");
  expect(every.querySelectorAll("li")).toHaveLength(250);
  expect(button("more")).toBeUndefined();
});

it("tells the page while a save is on its way or stopped, so the venue stays", async () => {
  const unfinished = vi.fn();
  await act(async () => root.render(<CellarImport account={id(90)} {...place} venueName="Dining room" listedWines={0} cleared={0} onSaved={onSaved} onUnfinished={unfinished} />));
  await drop(cellar(1));
  await wait("Check before saving");
  expect(unfinished).toHaveBeenLastCalledWith(false);
  answer = () => Response.json({ code: "STOCK_OPERATION_CONFLICT", message: "Saved with other details." }, { status: 409 });
  await press("Save 1 wine");
  await wait("Saved with other details.");
  expect(unfinished).toHaveBeenLastCalledWith(true);
  answer = ok;
  await press("Send again");
  await wait("1 wine and 6 bottles saved");
  expect(unfinished).toHaveBeenLastCalledWith(false);
});

it("starts one save for a double tap, and takes no other file while it runs", async () => {
  await mount();
  await drop(cellar(1));
  await wait("Check before saving");
  const save = button("Save 1 wine");
  await act(async () => { save.click(); save.click(); });
  await wait("1 wine and 6 bottles saved");
  expect(saves).toHaveLength(1);
  answer = () => Response.json({ code: "STOCK_OPERATION_CONFLICT", message: "Saved with other details." }, { status: 409 });
  await drop(cellar(2));
  await wait("Check before saving");
  await press("Save 2 wines");
  await wait("Saved with other details.");
  expect(container.querySelector<HTMLInputElement>("input[type=file]")?.disabled ?? true).toBe(true);
  await drop(cellar(3));
  expect(container.textContent).toContain("Saved with other details.");
});
