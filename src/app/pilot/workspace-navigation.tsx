"use client";

import Link from "next/link";
import { LogIn, Map as MapIcon, SlidersHorizontal } from "lucide-react";
import { BrandMark } from "@/components/terroir-ui/brand/brand-mark";
import { ThemeToggle } from "@/app/(app)/theme-toggle";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { workspacesSchema, workspaceHref, workspaceKey, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { guarded } from "@/lib/pilot/guarded-link";
import { SIGNED_OUT_EVENT, installPilotSessionBridge, isPilotVisibilityCheck, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { readFetch } from "@/lib/pilot/read-fetch";
import { useRetryOnReconnect } from "./shell/connection-notice";
import { AskTerroirButton, GlobalAskDrawer, firstPath, isAskAvailable, isCurrent, manageEntries, publicEntries, sectionsAt, shownWorkspace, TabSections, workEntries, type ConsumerTab, type NavigationEntry } from "./shell";
import { clearInboxDrafts } from "./setup/setup-api";
import { AccountMenu, useMenuSignOut } from "./shell/account-menu";
import { useSettingsMenu } from "./shell/settings-menu";
import { useWideLayout } from "./shell/use-wide-layout";
import { VenueSwitcher } from "./shell/venue-switcher";
import { homeRedirect } from "./home/home-destination";

/** `visit`: the visit to a page that the answer was read for. Only an answer for the visit now shown sends anyone away. */
type NavigationState = { kind: "ready"; sessionRevision: number; visit: number; contexts: WorkspaceContext[]; member?: true } | { kind: "loading" | "signed-out" | "unavailable" };

function EntryLinks({ entries, pathname }: { entries: NavigationEntry[]; pathname: string }) {
  return entries.map((entry) => (
    <Link key={entry.label} href={entry.href} onClick={guarded(entry.href)} aria-current={isCurrent(entry, pathname) ? "page" : undefined} className="focus-ring">
      <entry.Icon size={22} strokeWidth={1.75} aria-hidden="true" /><span>{entry.label}</span>
    </Link>
  ));
}

export function WorkspaceNavigation() {
  const pathname = usePathname();
  const onTour = pathname === "/pilot/tour" || pathname.startsWith("/pilot/tour/");
  const params = useSearchParams();
  const router = useRouter();
  const wide = useWideLayout();
  const [state, setState] = useState<NavigationState>({ kind: "loading" });
  const [sessionRevision, setSessionRevision] = useState(0);
  const [held, setHeld] = useState<ConsumerTab | null>(null);
  const [{ id: visit, at }, setVisit] = useState({ id: 0, at: pathname });
  const attempted = useRef<string | null>(null);
  const settings = useSettingsMenu(`${sessionRevision}:${pathname}?${params.toString()}`);
  const signOut = useMenuSignOut(pathname, state.kind === "signed-out");

  // Joining makes the first cellar without a new session, so an answer read on the page before may still say "nothing".
  if (at !== pathname) setVisit({ id: visit + 1, at: pathname });

  useEffect(() => {
    const disposeBridge = installPilotSessionBridge();
    const changed = (event: Event) => {
      // Someone else may be signed in now, so the home page may be left again.
      if (!isPilotVisibilityCheck(event)) { attempted.current = null; setHeld(null); }
      // Signed out stays shown while a return to the tab asks again: there is no one to hide, and no one to sign out.
      setState((previous) => previous.kind === "signed-out" && isPilotVisibilityCheck(event) ? previous : { kind: "loading" }); setSessionRevision((value) => value + 1);
    };
    window.addEventListener("terroir:session-changed", changed);
    window.addEventListener(SIGNED_OUT_EVENT, clearInboxDrafts);
    return () => { disposeBridge(); window.removeEventListener(SIGNED_OUT_EVENT, clearInboxDrafts); window.removeEventListener("terroir:session-changed", changed); };
  }, []);

  useEffect(() => {
    // The tour shows nobody's own things. It asks only once somebody may have signed out, for what they left in this tab.
    if (onTour && sessionRevision === 0) return;
    const controller = new AbortController();
    // A repeat read that fails must not take away a good answer for the same session: that would close
    // Ask Terroir, stop a question on its way and lose the one being typed. One that would send them away is no good answer:
    // it says "nothing yet", so say that it can't be read, and ask again.
    const failed = () => setState((shown) => shown.kind === "ready" && shown.sessionRevision === sessionRevision && !homeRedirect(pathname, shown.contexts, shown.member) ? shown : { kind: "unavailable" });
    void readFetch("/api/pilot/workspaces", { cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (controller.signal.aborted) return;
      if (response.status === 401) { setState({ kind: "signed-out" }); return; }
      // Signed in, with no access to anything yet: an answer, not a failure.
      if (response.status === 403) { setState({ kind: "ready", sessionRevision, visit, contexts: [] }); return; }
      const parsed = workspacesSchema.safeParse(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      if (response.ok && parsed.success) setState({ kind: "ready", sessionRevision, visit, contexts: parsed.data.contexts, member: parsed.data.member }); else failed();
    }).catch(() => { if (!controller.signal.aborted) failed(); });
    return () => controller.abort();
  }, [onTour, pathname, sessionRevision, visit]);

  useRetryOnReconnect(state.kind === "unavailable", () => setSessionRevision((value) => value + 1));

  const ready = state.kind === "ready" && state.sessionRevision === sessionRevision;
  const contexts = ready ? state.contexts : [];
  const destination = ready && state.visit === visit ? homeRedirect(pathname, contexts, state.member) : null;
  // One attempt per visit: a screen that refuses to be left is not asked again on every access re-check.
  useEffect(() => { attempted.current = null; }, [pathname]);
  useEffect(() => {
    if (!destination || attempted.current === destination) return;
    attempted.current = destination;
    if (requestWorkspaceNavigation(destination)) router.replace(destination);
  }, [destination, router]);

  // The tour brings its own header, and its wines belong to no workspace.
  if (onTour) return null;
  const current = shownWorkspace(pathname, contexts, params);
  const showTourLink = state.kind === "signed-out" || (state.kind === "ready" && !current);
  // With no workspace to work in, the tabs are the places anyone may look round.
  const visiting = state.kind === "signed-out" || (ready && contexts.length === 0);
  const tabs = current ? workEntries(current) : visiting ? publicEntries() : [];
  const openTab = sectionsAt(pathname, current);
  // The row keeps its room while access is checked again, so the page does not jump each time the person comes back.
  if (ready && held?.label !== openTab?.label) setHeld(openTab);
  const row = openTab ?? (state.kind === "loading" && held && isCurrent(held, pathname) ? held : null);
  const askAvailable = ready && isAskAvailable(pathname, contexts);
  const manage = current ? manageEntries(current) : [];
  const ask = askAvailable ? <AskTerroirButton className="shell-ask focus-ring" /> : null;
  const choose = (next: WorkspaceContext) => {
    // Home stays home, so another venue's unsent work can be checked from there.
    const href = workspaceHref(pathname === "/pilot" ? "/pilot" : firstPath(next), next);
    if (requestWorkspaceNavigation(href)) router.push(href);
  };
  const personalize = current ? workspaceHref("/pilot/start", current) : null;

  return (
    <>
      <header className="shell-workspace" data-has-venue={current ? "true" : "false"}>
        <div className="shell-rail">
          <div className="shell-bar">
            <Link href="/pilot" onClick={guarded("/pilot")} className="shell-brand focus-ring" aria-label="Terroir home"><BrandMark state="arrive" /> <span className="shell-wordmark">Terroir</span></Link>
            {current ? <VenueSwitcher contexts={contexts} current={current} onChoose={choose} /> : <span className="shell-bar-spacer" />}
            {wide ? null : ask}
            {settings.toggle}
          </div>
          {tabs.length > 0 ? <nav aria-label={current ? "Workspace sections" : "Look around"} className="shell-tabs">
            <EntryLinks entries={tabs} pathname={pathname} />
          </nav> : contexts.length > 0 ? <nav aria-label="Choose a workspace" className="shell-chooser">
            {contexts.map((context) => { const href = workspaceHref(firstPath(context), context); return <Link key={workspaceKey(context)} href={href} onClick={guarded(href)} className="focus-ring">{context.kind === "business" ? `${context.venueName} · ${context.tenantName}` : `${context.tenantName} · Personal`}</Link>; })}
          </nav> : state.kind === "unavailable" ? <div className="shell-chooser"><p>Workspace navigation is unavailable.</p><button type="button" className="focus-ring" onClick={() => setSessionRevision((value) => value + 1)}>Try again</button></div> : null}
          {row ? <TabSections tab={row} pathname={pathname} held={!openTab} /> : null}
          {wide ? ask : null}
          {/* Outside the menu, which may have closed by the time the answer comes. */}
          {signOut.problem ? <p role="alert" className="shell-notice">{signOut.problem}</p> : null}
          {settings.panel(<>
            {manage.length > 0 ? <nav aria-label="Manage" className="shell-manage">
              <p className="shell-section-label">Manage</p>
              <EntryLinks entries={manage} pathname={pathname} />
            </nav> : null}
            <div className="shell-settings-links">
              {personalize ? <Link href={personalize} onClick={guarded(personalize)} className="focus-ring" aria-current={pathname === "/pilot/start" ? "page" : undefined}><SlidersHorizontal size={20} strokeWidth={1.75} aria-hidden="true" /><span>Personalize</span></Link> : null}
              {showTourLink ? <Link href="/pilot/tour" onClick={guarded("/pilot/tour")} className="focus-ring"><MapIcon size={20} strokeWidth={1.75} aria-hidden="true" /><span>Sample tour</span></Link> : null}
              {/* Plain link: /login is a document-only entrance. */}
              {state.kind === "signed-out" ? <a href="/login" onClick={guarded("/login")} className="focus-ring"><LogIn size={20} strokeWidth={1.75} aria-hidden="true" /><span>Sign in</span></a> : null}
            </div>
            {/* Also while the venue list is being read or can't be: leaving a shared tablet never depends on it. */}
            {state.kind === "signed-out" ? null : <AccountMenu current={current} pathname={pathname} leaving={signOut.leaving} onSignOut={signOut.signOut} onFollow={guarded} />}
            <ThemeToggle className="shell-theme" />
          </>)}
        </div>
      </header>
      <GlobalAskDrawer
        pathname={pathname}
        contexts={contexts}
        current={current}
        sessionRevision={sessionRevision}
        showTrigger={false}
      />
    </>
  );
}
