"use client";

import { Component, type ReactNode } from "react";

/** Keeps one lane's fault inside its own panel, so the rest of the page still works. */
export class PanelBoundary extends Component<{ name: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <p role="status" className="text-body-sm text-ink-soft">{this.props.name} can’t be shown right now. Reload the page to try again.</p> : this.props.children;
  }
}
