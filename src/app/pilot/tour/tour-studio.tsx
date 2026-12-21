"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BarChart3, ChevronDown, Grid2X2, LayoutGrid, List, ListChecks, Sparkles, Wine as WineIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { AskPanel } from "./ask-panel";
import { AtlasPanel } from "./atlas-panel";
import { CellarPanel } from "./cellar-panel";
import { appendLogged, ChangeLog, completeText, loggedText, type LoggedChange } from "./change-log";
import { entryAfterSave, isFinished, withEntry } from "./count-entries";
import { CountPanel, isCounted } from "./count-panel";
import { InsightsPanel } from "./insights-panel";
import { OverviewPanel } from "./overview-panel";
import { ROLE_ORDER, ROLES, RolePicker } from "./role-picker";
import { sampleCellar } from "./sample-cellar";
import { ServicePanel } from "./service-panel";
import { proposal, type Change } from "./stock";
import { ChangeConfirm, InvalidNotice, ResetConfirm, TourSheet } from "./tour-sheet";
import type { CountEntries, TourPanelProps, TourRole, TourScreen, TourWine } from "./types";
import { WineDetail } from "./wine-detail";
import "./tour.css";

const SCREENS: Record<TourScreen, { label: string; Icon: LucideIcon }> = {
  cellar: { label: "Cellar", Icon: List },
  atlas: { label: "Atlas", Icon: Grid2X2 },
  service: { label: "Service", Icon: WineIcon },
  count: { label: "Count", Icon: ListChecks },
  insights: { label: "Insights", Icon: BarChart3 },
  overview: { label: "Overview", Icon: LayoutGrid },
};

export const TOUR_WORKSPACE_ID = "tour-workspace";
const DEFAULT_POUR_ML = 150;

type Sheet =
  | { kind: "wine"; id: string }
  | { kind: "ask"; query: string }
  | { kind: "change"; change: Change }
  | { kind: "roles" | "reset" | "invalid" };

/**
 * The sample cellar tour: one in-memory cellar seen as a collector, an owner,
 * a manager or a member of staff. Panels never change wines themselves; they
 * propose a change, the tour previews it in a sheet, and only Confirm applies
 * it. Each confirmed change is added to a visible log, which is the tour's one
 * live region. Selecting, navigating and opening sheets never write to it.
 */
export function TourStudio({ currentYear }: { currentYear: number }) {
  const [wines, setWines] = useState<TourWine[]>(() => sampleCellar(currentYear));
  const [role, setRole] = useState<TourRole>("collector");
  const [screen, setScreen] = useState<TourScreen>("cellar");
  const [entries, setEntries] = useState<CountEntries>({});
  const [size, setSize] = useState(DEFAULT_POUR_ML);
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [version, setVersion] = useState(0);
  const [log, setLog] = useState<LoggedChange[]>([]);
  const logged = useRef(0);
  // The control that opened each sheet, by depth, so closing a sheet hands focus back to it.
  const openers = useRef<(HTMLElement | null)[]>([]);
  const pending = useRef<HTMLElement | null>(null);
  const refocus = useRef(false);
  // Set when the confirmed change finishes the count: focus then goes to the finished heading.
  const finishing = useRef(false);

  const view = ROLES[role];
  /** Closes every sheet without moving focus: the caller decides where focus goes next. */
  const close = () => setSheets([]);
  /** The user closed the sheets: focus goes back to the control that opened the first one. */
  const dismiss = () => {
    pending.current = openers.current[0] ?? null;
    close();
  };
  /** One sheet back: focus goes to the control inside the sheet below that opened this one. */
  const back = () => {
    pending.current = openers.current[sheets.length - 1] ?? null;
    setSheets((items) => items.slice(0, -1));
  };
  const show = (sheet: Sheet) => {
    openers.current[sheets.length] = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSheets((items) => [...items, sheet]);
  };

  /** Back to the control the change began from, or the workspace when a change removed or disabled it. */
  function focusBack() {
    const target = openers.current[0];
    const usable = target?.isConnected && target !== document.body &&
      !(target instanceof HTMLButtonElement && target.disabled);
    if (usable) target.focus();
    else document.getElementById(TOUR_WORKSPACE_ID)?.focus({ preventScroll: true });
  }

  // After a sheet closes, its opener is in the page again once the render lands.
  useEffect(() => {
    const target = pending.current;
    pending.current = null;
    if (target?.isConnected) target.focus();
    if (!refocus.current) return;
    refocus.current = false;
    const finish = finishing.current;
    finishing.current = false;
    const heading = finish
      ? document.getElementById(TOUR_WORKSPACE_ID)?.querySelector<HTMLElement>("h1[tabindex='-1']")
      : null;
    if (heading) heading.focus({ preventScroll: true });
    else focusBack();
  });

  function visit(next: TourScreen, as: TourRole = role) {
    if (!ROLES[as].screens.includes(next)) return;
    close();
    setRole(as);
    setScreen(next);
    window.scrollTo({ top: 0, behavior: "instant" });
    requestAnimationFrame(() => document.getElementById(TOUR_WORKSPACE_ID)?.focus({ preventScroll: true }));
  }

  const props: TourPanelProps = {
    wines,
    role,
    currentYear,
    go: (next) => visit(next),
    openWine: (id) => show({ kind: "wine", id }),
    ask: (query = "") => show({ kind: "ask", query }),
    propose: (id, action, amount) => {
      const change = action === "count" && !entries[id]?.reason ? null : proposal(wines, id, action, amount);
      show(change ? { kind: "change", change } : { kind: "invalid" });
    },
  };

  /** Adds one item to the change log. */
  function record(text: string) {
    logged.current += 1;
    const entry = logged.current;
    setLog((items) => appendLogged(items, entry, text));
  }

  function save(change: Change) {
    const id = change.wine.id;
    const prior = entries[id];
    const after = entryAfterSave(change, prior, isFinished(wines, entries));
    setWines((items) => items.map((item) => (item.id === id ? change.next : item)));
    if (after !== prior) setEntries((current) => withEntry(current, id, after));
    // One confirmed change is one log item, and a count that this change finishes says so in that item.
    const changed = wines.map((item) => (item.id === id ? change.next : item));
    const entriesNow = withEntry(entries, id, after);
    const finishes = change.action === "count" &&
      !wines.every((item) => isCounted(item, entries)) && changed.every((item) => isCounted(item, entriesNow));
    record(finishes ? `${loggedText(change)} ${completeText(wines.length)}` : loggedText(change));
    refocus.current = true;
    finishing.current = finishes;
    close();
  }

  function reset() {
    setWines(sampleCellar(currentYear));
    setSize(DEFAULT_POUR_ML);
    setEntries({});
    logged.current += 1;
    setLog([{ id: logged.current, text: "Sample cellar reset." }]);
    setVersion((value) => value + 1);
    visit("cellar", "collector");
  }

  function sheetContent(sheet: Sheet, index: number): { title: string; body: ReactNode } {
    switch (sheet.kind) {
      case "roles":
        return {
          title: "Switch role",
          body: <RolePicker role={role} onPick={(key) => visit(ROLES[key].screens[0], key)} onReset={() => show({ kind: "reset" })} />,
        };
      case "ask":
        return {
          title: "Ask Terroir",
          body: (
            <AskPanel
              {...props}
              query={sheet.query}
              remember={(query) => setSheets((items) => items.map((item, at) => (at === index ? { kind: "ask", query } : item)))}
            />
          ),
        };
      case "wine": {
        const wine = wines.find((item) => item.id === sheet.id);
        if (!wine) return { title: "Unavailable", body: <p className="text-body text-ink">This bottle isn&apos;t in the sample cellar.</p> };
        return { title: "Wine details", body: <WineDetail {...props} wine={wine} size={size} /> };
      }
      case "change":
        return {
          title: sheet.change.title,
          body: <ChangeConfirm change={sheet.change} reason={entries[sheet.change.wine.id]?.reason} onCancel={back} onConfirm={() => save(sheet.change)} />,
        };
      case "invalid":
        return { title: "Check the quantity", body: <InvalidNotice /> };
      case "reset":
        return { title: "Reset the demo?", body: <ResetConfirm count={wines.length} onCancel={back} onConfirm={reset} /> };
    }
  }

  function renderPanel() {
    switch (screen) {
      case "cellar": return <CellarPanel {...props} />;
      case "atlas": return <AtlasPanel {...props} />;
      case "insights": return <InsightsPanel {...props} />;
      case "overview": return <OverviewPanel {...props} />;
      case "service": return <ServicePanel {...props} size={size} setSize={setSize} />;
      case "count": return <CountPanel {...props} entries={entries} setEntries={setEntries} record={record} />;
    }
  }

  return (
    <div className="min-w-0">
      <header className="sticky top-0 z-[var(--z-sticky)] px-md pt-sm lg:px-xl">
        <div className="prism-hero-frame mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-xs px-sm py-2.5 lg:flex-nowrap lg:gap-md lg:px-md">
          <div className="flex min-w-0 items-center gap-xs">
            <button
              type="button"
              aria-label={`Switch role, ${view.name}`}
              onClick={() => show({ kind: "roles" })}
              className="focus-ring prism-glass-btn inline-flex min-h-11 min-w-0 items-center gap-2 rounded-pill px-3.5 py-1.5 text-left transition-all"
            >
              <span className="min-w-0">
                <span className="block truncate text-[11px] font-medium leading-tight text-grey">{view.venue}</span>
                <span className="block truncate text-sm font-semibold leading-tight text-ink">{view.name}</span>
              </span>
              <ChevronDown size={15} aria-hidden="true" className="shrink-0 text-grey" />
            </button>
            <div
              role="group"
              aria-label="Quick role switch"
              className="prism-glass-track hidden items-center gap-0.5 rounded-pill p-1 xl:inline-flex"
            >
              {ROLE_ORDER.map((key) => {
                const active = key === role;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => visit(ROLES[key].screens[0], key)}
                    className={cn(
                      "focus-ring inline-flex min-h-11 items-center gap-1.5 rounded-pill px-3.5 py-2 text-sm transition-all",
                      active ? "prism-tab-active font-semibold" : "border border-transparent font-medium text-ink-soft hover:text-ink",
                    )}
                  >
                    {active && <span aria-hidden="true" className="prism-merlot-dot h-1.5 w-1.5 shrink-0 rounded-pill" />}
                    {ROLES[key].name}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            aria-label="Ask Terroir"
            onClick={() => props.ask()}
            className="focus-ring prism-merlot-btn inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-pill px-[18px] text-sm font-semibold text-white transition-all lg:order-3"
          >
            <span aria-hidden="true" className="prism-orb-sm h-4 w-4 shrink-0" />
            <Sparkles size={15} aria-hidden="true" className="shrink-0" />
            <span>Ask Terroir</span>
          </button>

          <nav aria-label="Tour screens" className="w-full min-w-0 overflow-x-auto pb-0.5 lg:order-2 lg:w-auto lg:pb-0">
            <ul className="prism-glass-track inline-flex min-w-full items-center gap-1 rounded-pill p-1 sm:min-w-0">
              {view.screens.map((id) => {
                const { label, Icon } = SCREENS[id];
                const current = screen === id;
                return (
                  <li key={id} className="min-w-0 flex-1 sm:flex-none">
                    <button
                      type="button"
                      aria-current={current ? "page" : undefined}
                      onClick={() => visit(id)}
                      className={cn(
                        "focus-ring flex min-h-11 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-pill px-3.5 py-2 text-sm transition-all",
                        current ? "prism-tab-active font-semibold" : "border border-transparent font-medium text-ink-soft hover:text-ink",
                      )}
                    >
                      {current && <span aria-hidden="true" className="prism-merlot-dot h-1.5 w-1.5 shrink-0 rounded-pill" />}
                      <Icon size={15} strokeWidth={1.85} aria-hidden="true" className="shrink-0" />
                      {label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
        </div>
      </header>

      <main id={TOUR_WORKSPACE_ID} tabIndex={-1} className="mx-auto w-full max-w-[1440px] min-w-0 px-md pb-2xl pt-lg outline-none lg:px-xl lg:pt-xl">
        <div key={`${role}-${screen}-${version}`}>{renderPanel()}</div>
        <ChangeLog items={log} />
      </main>
      {sheets.map((sheet, index) => {
        const { title, body } = sheetContent(sheet, index);
        return (
          <TourSheet key={index} title={title} close={dismiss} back={index > 0 ? back : undefined}>
            {body}
          </TourSheet>
        );
      })}
    </div>
  );
}
