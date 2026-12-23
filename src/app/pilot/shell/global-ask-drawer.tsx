"use client";

import { useCallback, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { ChevronRight, Sparkles, X } from "lucide-react";

import { PilotAssistantSheet } from "@/components/pilot-assistant";
import { workspaceKey, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { useAssistantEntity, type PublishedEntity } from "@/lib/pilot/assistant-entity";
import { onOpenAssistant } from "@/lib/pilot/assistant-events";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { checksStarted, onAccountKnown } from "@/lib/pilot/page-account";
import styles from "./global-ask.module.css";

type BusinessWorkspaceContext = Extract<WorkspaceContext, { kind: "business" }>;

export type GlobalAskDrawerProps = {
  pathname: string;
  contexts: WorkspaceContext[];
  current: WorkspaceContext | null;
  sessionRevision: number;
  /** False when the shell places its own trigger (AskTerroirButton) in the navigation. */
  showTrigger?: boolean;
};

/** True when Ask Terroir can open here: an authorized business venue exists and the page allows it. */
export function isAskAvailable(pathname: string, contexts: readonly WorkspaceContext[]): boolean {
  return !isExcludedPath(pathname) && contexts.some((context) => context.kind === "business");
}

const TABBABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';

/** The drawer is modal: Tab wraps inside it and never reaches the page behind. */
function keepTabInside(event: KeyboardEvent, dialog: HTMLElement) {
  const stops = [...dialog.querySelectorAll<HTMLElement>(TABBABLE)].filter((node) => !node.closest("[hidden], [inert]"));
  const first = stops[0];
  const last = stops.at(-1);
  if (!first || !last) { event.preventDefault(); dialog.focus(); return; }
  const active = document.activeElement;
  const outside = !dialog.contains(active);
  if (event.shiftKey && (outside || active === first || active === dialog)) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && (outside || active === last)) { event.preventDefault(); first.focus(); }
}

function isExcludedPath(pathname: string): boolean {
  return (
    pathname === "/pilot/design"
    || pathname.startsWith("/pilot/design/")
    || pathname === "/pilot/tour"
    || pathname.startsWith("/pilot/tour/")
  );
}

/**
 * Single shared Ask Terroir trigger and slide-over/bottom-sheet drawer mounted
 * once for the Pilot Shell. Connects only to authorized business venues and
 * never silently attaches personal or unscoped screens to prior venue threads.
 */
export function GlobalAskDrawer({
  pathname,
  contexts,
  current,
  sessionRevision,
  showTrigger = true,
}: GlobalAskDrawerProps) {
  const pickerHeadingId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const shouldReturnFocusRef = useRef(false);
  // Whatever opened the drawer gets focus back: its own trigger, the shell's
  // trigger, or a page button that asked for it.
  const openerRef = useRef<HTMLElement | null>(null);

  const [resetNonce, setResetNonce] = useState(0);

  const businessContexts = contexts.filter(
    (context): context is BusinessWorkspaceContext => context.kind === "business",
  );
  const disabled = isExcludedPath(pathname) || businessContexts.length === 0;

  const drawerEpoch = `${sessionRevision}:${resetNonce}`;
  const currentKey = current ? workspaceKey(current) : "none";
  const pickerContextKey = `${drawerEpoch}:${pathname}:${currentKey}`;

  /** `since`: how many account checks had started when this conversation was first opened. */
  const [drawerState, setDrawerState] = useState<{ epoch: string; workspaceKey: string; open: boolean; since: number } | null>(null);
  const [pickedVenue, setPickedVenue] = useState<{ contextKey: string; venueKey: string } | null>(null);

  const sameScope = !disabled
    && drawerState !== null
    && drawerState.epoch === drawerEpoch
    && drawerState.workspaceKey === currentKey;
  const isOpen = sameScope && drawerState.open;

  const activeVenue: BusinessWorkspaceContext | null =
    current?.kind === "business"
      ? current
      : pickedVenue && pickedVenue.contextKey === pickerContextKey
        ? businessContexts.find((venue) => workspaceKey(venue) === pickedVenue.venueKey) ?? null
        : null;
  // What the page has chosen, unless the person drops it here for their next question.
  const onScreen = useAssistantEntity(activeVenue && { businessId: activeVenue.tenantId, venueId: activeVenue.venueId });
  // It stays dropped while the page checks or refreshes it, until a question without it is answered or something else is chosen.
  const [dropped, setDropped] = useState<Pick<PublishedEntity, "kind" | "id"> | null>(null);
  const isDropped = onScreen !== null && dropped !== null && onScreen.kind === dropped.kind && onScreen.id === dropped.id;
  if (onScreen && dropped && !isDropped) setDropped(null);
  const selectedEntity = isDropped ? null : onScreen;
  const renderDrawer = isOpen || (sameScope && activeVenue !== null);
  // Kept only with the conversation it is about, so the next one never counts as opened when an earlier one was.
  if (drawerState && !renderDrawer) setDrawerState(null);

  const openDrawer = useCallback(() => {
    if (disabled) return;
    const active = typeof document === "undefined" ? null : document.activeElement;
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    const now = checksStarted();
    setDrawerState((before) => ({ epoch: drawerEpoch, workspaceKey: currentKey, open: true, since: before?.since ?? now }));
  }, [disabled, drawerEpoch, currentKey]);

  const closeDrawer = useCallback((returnFocus: boolean) => {
    shouldReturnFocusRef.current = returnFocus;
    setDrawerState((before) => before && { ...before, open: false });
  }, []);

  const handleSheetOpenChange = useCallback((next: boolean) => {
    if (!next) closeDrawer(true);
  }, [closeDrawer]);

  const startOver = useEffectEvent((samePerson: boolean) => {
    if (!samePerson) setDropped(null);
    shouldReturnFocusRef.current = false;
    setResetNonce((value) => value + 1);
    setDrawerState(null);
    setPickedVenue(null);
  });
  // Used before anyone was known here. A check that was already running then tells whose it is; a later one may name
  // someone who came since, so nothing is left for them.
  const accountKnown = useEffectEvent((check: number) => { if (drawerState && check > drawerState.since) startOver(false); });
  useEffect(() => onAccountKnown((check) => accountKnown(check)), []);
  useEffect(() => {
    const onSessionChanged = (event: Event) => startOver(isPilotVisibilityCheck(event));
    window.addEventListener("terroir:session-changed", onSessionChanged);
    return () => window.removeEventListener("terroir:session-changed", onSessionChanged);
  }, []);

  useEffect(() => {
    if (disabled) return;
    return onOpenAssistant(() => {
      openDrawer();
    });
  }, [disabled, openDrawer]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDrawer(true);
        return;
      }
      if (event.key === "Tab" && dialogRef.current) keepTabInside(event, dialogRef.current);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, closeDrawer]);

  const activeVenueKey = activeVenue ? workspaceKey(activeVenue) : "none";
  useEffect(() => {
    if (isOpen) {
      const target =
        dialogRef.current?.querySelector<HTMLElement>(
          'input[type="text"]:not(:disabled), [data-ask-autofocus="true"], button:not(:disabled)',
        ) ?? dialogRef.current;
      target?.focus();
      return;
    }
    if (shouldReturnFocusRef.current) {
      shouldReturnFocusRef.current = false;
      const opener = openerRef.current?.isConnected ? openerRef.current : null;
      openerRef.current = null;
      (opener ?? triggerRef.current ?? document.querySelector<HTMLElement>('[data-testid="global-ask-trigger"]'))?.focus();
    }
  }, [isOpen, activeVenueKey]);

  if (disabled) return null;

  return (
    <>
      {showTrigger && !isOpen ? (
        <div className={styles.triggerWrap}>
          <button
            ref={triggerRef}
            type="button"
            className={styles.triggerButton}
            onClick={openDrawer}
            aria-haspopup="dialog"
            aria-expanded={false}
            data-testid="global-ask-trigger"
          >
            <span className={styles.triggerOrb} aria-hidden="true">
              <Sparkles size={12} strokeWidth={2.2} />
            </span>
            <span>Ask Terroir</span>
          </button>
        </div>
      ) : null}

      {isOpen ? (
        <div
          className={styles.scrim}
          aria-hidden="true"
          data-testid="global-ask-scrim"
          onClick={() => closeDrawer(true)}
        />
      ) : null}

      {renderDrawer ? (
        <div
          ref={dialogRef}
          role={isOpen ? "dialog" : undefined}
          aria-modal={isOpen ? "true" : undefined}
          aria-hidden={!isOpen || undefined}
          hidden={!isOpen}
          style={isOpen ? undefined : { display: "none" }}
          aria-label={activeVenue ? "Ask Terroir" : undefined}
          aria-labelledby={activeVenue ? undefined : pickerHeadingId}
          tabIndex={-1}
          className={styles.drawer}
          data-testid="global-ask-drawer"
        >
          <div className={styles.drawerBody}>
            {activeVenue ? (
              <>
                {current?.kind !== "business" ? (
                  <div className={styles.pickedBar}>
                    <span>Venue: <strong>{activeVenue.venueName}</strong></span>
                    <button
                      type="button"
                      className={styles.changeVenueButton}
                      onClick={() => setPickedVenue(null)}
                    >
                      Change venue
                    </button>
                  </div>
                ) : null}
                <div className={styles.sheetHost}>
                  <PilotAssistantSheet
                    key={`${drawerEpoch}:${activeVenue.tenantId}:${activeVenue.venueId}`}
                    scope={{ businessId: activeVenue.tenantId, venueId: activeVenue.venueId, venueName: activeVenue.venueName }}
                    route={pathname}
                    selectedEntity={selectedEntity}
                    onDropEntity={selectedEntity ? () => setDropped({ kind: selectedEntity.kind, id: selectedEntity.id }) : undefined}
                    dropped={dropped}
                    onDropUsed={(used) => setDropped((now) => (now === used ? null : now))}
                    open={true}
                    visible={isOpen}
                    onOpenChange={isOpen ? handleSheetOpenChange : undefined}
                  />
                </div>
              </>
            ) : (
              <div className={styles.pickerPanel} data-testid="global-ask-venue-picker">
                <div className={styles.pickerHeader}>
                  <div className={styles.pickerPill}>
                    <span className={styles.pickerOrb} aria-hidden="true">
                      <Sparkles size={12} strokeWidth={2.2} />
                    </span>
                    <h2 id={pickerHeadingId} className={styles.pickerTitle}>Ask Terroir</h2>
                  </div>
                  <button type="button" className={styles.closeButton} onClick={() => closeDrawer(true)} aria-label="Close Ask Terroir">
                    <X size={18} aria-hidden="true" />
                  </button>
                </div>
                <p className={styles.pickerCopy}>
                  {current?.kind === "personal"
                    ? "Ask Terroir works inside an authorized business venue. Your personal collection is never shared here. Choose a venue to start a venue conversation."
                    : "Choose an authorized business venue before starting an Ask Terroir conversation."}
                </p>
                <ul className={styles.venueList} aria-label="Authorized business venues">
                  {businessContexts.map((venue, index) => (
                    <li key={workspaceKey(venue)}>
                      <button
                        type="button"
                        className={styles.venueButton}
                        data-ask-autofocus={index === 0 ? "true" : undefined}
                        onClick={() => setPickedVenue({ contextKey: pickerContextKey, venueKey: workspaceKey(venue) })}
                      >
                        <span className={styles.venueText}>
                          <span className={styles.venueName}>{venue.venueName}</span>
                          <span className={styles.venueTenant}>{venue.tenantName}</span>
                        </span>
                        <ChevronRight size={16} className={styles.venueChevron} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
