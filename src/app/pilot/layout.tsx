import { Suspense, type ReactNode } from "react";
import { WorkspaceNavigation } from "./workspace-navigation";

export default function PilotLayout({ children }: { children: ReactNode }) {
  return (
    <div className="lit-rack-shell">
      <a href="#pilot-content" className="lit-rack-skip focus-ring">Skip to content</a>
      <Suspense fallback={null}>
        <WorkspaceNavigation />
      </Suspense>
      <div id="pilot-content" className="lit-rack-content" tabIndex={-1}>
        {children}
      </div>
    </div>
  );
}
