"use client";

/**
 * BND-032 / INT-010 — Sentry-aware global error boundary.
 *
 * App Router's last-resort error handler. Catches errors thrown in
 * the root layout or in the error tree itself (which a regular
 * error.tsx can't see). Reports to Sentry when a DSN is set and renders a minimal
 * Terroir-branded fallback.
 *
 * Styling is inline because this component renders its own <html>
 * and <body> — Tailwind + the root-layout font classes don't apply
 * when the root layout itself crashed. Colors come from the DESIGN.md
 * tokens in src/lib/theme/theme-colors.ts, which a test keeps in step. Both modes are carried by the --ge-* vars below;
 * the init script re-applies a stored explicit choice because React
 * re-renders <html> here, dropping the boot script's data-theme.
 */

import * as Sentry from "@sentry/nextjs";
import { useEffect, useLayoutEffect } from "react";
import { opaqueDigest } from "@/lib/observability/opaque-digest";
import { applyStoredTheme, GLOBAL_ERROR_SCRIPT } from "@/lib/security/inline-scripts";
import { STANDALONE_PALETTE, type StandalonePalette } from "@/lib/theme/theme-colors";

const vars = (p: StandalonePalette) => `--ge-canvas:${p.canvas};--ge-ink:${p.ink};--ge-grey:${p.grey};--ge-primary:${p.primary};--ge-primary-ink:${p.primaryInk}`;
const palette = `
:root{${vars(STANDALONE_PALETTE.light)};color-scheme:light}
[data-theme="dark"]{${vars(STANDALONE_PALETTE.dark)};color-scheme:dark}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]):not([data-theme="dark"]){${vars(STANDALONE_PALETTE.dark)};color-scheme:dark}}
`;

export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
}) {
  // React does not run a script it inserts in the browser, which is how this screen usually appears.
  useLayoutEffect(applyStoredTheme, []);
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  const reference = opaqueDigest(error);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          background: "var(--ge-canvas)",
          color: "var(--ge-ink)",
          fontFamily:
            'Archivo, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "32px",
        }}
      >
        <script dangerouslySetInnerHTML={{ __html: GLOBAL_ERROR_SCRIPT }} />
        <style dangerouslySetInnerHTML={{ __html: palette }} />
        <div style={{ maxWidth: "420px" }}>
          <h1
            style={{
              fontFamily:
                '"Bodoni Moda", Didot, Georgia, "Times New Roman", serif',
              fontSize: "28px",
              fontWeight: 500,
              margin: "0 0 12px",
              letterSpacing: "-0.01em",
            }}
          >
            Something went wrong.
          </h1>
          <p
            style={{
              fontSize: "15px",
              lineHeight: 1.5,
              color: "var(--ge-grey)",
              margin: "0 0 24px",
            }}
          >
            Terroir could not open this page. Go back home and try again. If
            this keeps happening, tell whoever looks after Terroir for you what
            you were doing{reference ? " and give them the reference below" : ""}.
          </p>
          {reference ? (
            <p
              style={{
                fontSize: "11px",
                letterSpacing: "0.18em",
                textTransform: "uppercase",
                color: "var(--ge-grey)",
                fontFamily:
                  '"Courier Prime", ui-monospace, SFMono-Regular, monospace',
                margin: "0 0 24px",
              }}
            >
              Reference: {reference}
            </p>
          ) : null}
          {/* global-error.tsx runs when the root layout has crashed.
              A full reload (plain <a>, not next/link) is the right
              recovery path — we explicitly want to throw away the
              broken client state. Next's no-html-link rule is for
              normal page navigation and doesn't apply here. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a
            href="/"
            style={{
              display: "inline-block",
              background: "var(--ge-primary)",
              color: "var(--ge-primary-ink)",
              padding: "12px 24px",
              borderRadius: "999px",
              fontSize: "14px",
              fontWeight: 500,
              textDecoration: "none",
            }}
          >
            Back to home
          </a>
        </div>
      </body>
    </html>
  );
}
