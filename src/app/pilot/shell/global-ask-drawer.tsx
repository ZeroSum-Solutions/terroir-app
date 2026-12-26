"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronRight, Sparkles, X } from "lucide-react";

import { PilotAssistantSheet } from "@/components/pilot-assistant";
import { workspaceHref, workspaceKey, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { useAssistantEntity, type PublishedEntity } from "@/lib/pilot/assistant-entity";
import { onOpenAssistant } from "@/lib/pilot/assistant-events";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { shownWorkspace } from "./consumer-tabs";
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
    pathname === "/pilot/tour"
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

  const [drawerState, setDrawerState] = useState<{ epoch: string; workspaceKey: string; open: boolean } | null>(null);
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

  const openDrawer = useCallback(() => {
    if (disabled) return;
    const active = typeof document === "undefined" ? null : document.activeElement;
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    setDrawerState({ epoch: drawerEpoch, workspaceKey: currentKey, open: true });
  }, [disabled, drawerEpoch, currentKey]);

  const closeDrawer = useCallback((returnFocus: boolean) => {
    shouldReturnFocusRef.current = returnFocus;
    setDrawerState({ epoch: drawerEpoch, workspaceKey: currentKey, open: false });
  }, [drawerEpoch, currentKey]);

  /** The sheet lasts while the page keeps its workspace. A venue picked only for Ask lasts while the page itself stays. */
  function leavingLoses(destination: string): boolean {
    if (!destination.startsWith("/")) return false;
    const next = new URL(destination, window.location.origin), workspace = shownWorkspace(next.pathname, contexts, next.searchParams);
    return isExcludedPath(next.pathname) || (workspace ? workspaceKey(workspace) : "none") !== currentKey
      || (current?.kind !== "business" && next.pathname !== pathname);
  }

  const handleSheetOpenChange = useCallback((next: boolean) => {
    if (!next) closeDrawer(true);
  }, [closeDrawer]);

  useEffect(() => {
    const onSessionChanged = (event: Event) => {
      if (!isPilotVisibilityCheck(event)) setDropped(null);
      shouldReturnFocusRef.current = false;
      setResetNonce((value) => value + 1);
      setDrawerState(null);
      setPickedVenue(null);
    };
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
                    serviceHref={activeVenue.capabilities.service && !(pathname === "/pilot/service" && current?.kind === "business") ? workspaceHref("/pilot/service", activeVenue) : undefined}
                    selectedEntity={selectedEntity}
                    onDropEntity={selectedEntity ? () => setDropped({ kind: selectedEntity.kind, id: selectedEntity.id }) : undefined}
                    dropped={dropped}
                    onDropUsed={(used) => setDropped((now) => (now === used ? null : now))}
                    open={true}
                    visible={isOpen}
                    leaving={{ loses: leavingLoses, show: openDrawer }}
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
