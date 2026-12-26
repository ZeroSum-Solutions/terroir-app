"use client";

import { Component, type ReactNode } from "react";

type Props = { name: string; subject: string; children: ReactNode };

/**
 * Keeps one lane's fault inside its own panel, so the rest of the page still works. `subject` is what the panel is about:
 * when it changes, a failed panel is tried again. The boundary itself stays, because it must also catch the old panel's
 * clean-up. A panel never calls `redirect()` or `notFound()` while it renders: those are the page's to call.
 */
export class PanelBoundary extends Component<Props, { failed: boolean; subject: string }> {
  state = { failed: false, subject: this.props.subject };

  static getDerivedStateFromProps({ subject }: Props, state: { subject: string }) {
    return subject === state.subject ? null : { failed: false, subject };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <p role="status" className="text-body-sm text-ink-soft">{this.props.name} can’t be shown right now. Reload the page to try again.</p> : this.props.children;
  }
}
