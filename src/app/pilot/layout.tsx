import { Suspense, type ReactNode } from "react";
import { ConnectionNotice } from "./shell/connection-notice";
import { RegisterOfflinePage } from "./shell/register-offline-page";
import { WorkspaceNavigation } from "./workspace-navigation";

export default function PilotLayout({ children }: { children: ReactNode }) {
  return (
    <div className="app-shell">
      <a href="#pilot-content" className="shell-skip focus-ring">Skip to content</a>
      <RegisterOfflinePage />
      <Suspense fallback={null}>
        <WorkspaceNavigation />
      </Suspense>
      <div id="pilot-content" className="shell-content" tabIndex={-1}>
        <ConnectionNotice />
        {children}
      </div>
    </div>
  );
}
