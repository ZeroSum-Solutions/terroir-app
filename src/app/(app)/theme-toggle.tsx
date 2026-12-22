"use client";

import { useEffect, useId, useState } from "react";
import { THEME_COLORS } from "@/lib/theme/theme-colors";

const STORAGE_KEY = "terroir-theme";

type ThemeChoice = "light" | "dark" | "system";

function readStoredChoice(): ThemeChoice {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // storage unavailable (private mode) — fall through to system
  }
  return "system";
}

function applyChoice(choice: ThemeChoice) {
  try {
    if (choice === "system") localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // persisting is best-effort; the DOM attribute still applies this session
  }
  if (choice === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
  syncBrowserChrome(choice);
}

/**
 * Next's viewport.themeColor metas only track the system scheme, so an
 * explicit choice would leave browser/PWA chrome (status bar, tab strip)
 * in the other mode's color. Force both metas to the chosen canvas; on
 * "system", restore each meta to its own media query's color.
 */
function syncBrowserChrome(choice: ThemeChoice) {
  const metas = document.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  for (const meta of metas) {
    const systemColor = meta.media.includes("dark")
      ? THEME_COLORS.dark
      : THEME_COLORS.light;
    meta.content = choice === "system" ? systemColor : THEME_COLORS[choice];
  }
}

// Visible text labels, not icon guessing — the three unlabeled 28px icon
// buttons were undiscoverable (Kimi audit 2026-08-26). "Cellar" is the dark
// room's contract name; aria-labels stay descriptive for screen readers.
const OPTIONS: Array<{
  value: ThemeChoice;
  label: string;
  short: string;
}> = [
  { value: "light", label: "Light theme", short: "Light" },
  { value: "dark", label: "Dark theme", short: "Cellar" },
  { value: "system", label: "Match device theme", short: "Auto" },
];

/**
 * Three equal segments that never shrink below their words: the group fills
 * its container, and each option keeps a 44px target at every width.
 */
export function ThemeToggle({ className = "px-md py-sm" }: { className?: string }) {
  const labelId = useId();
  const [choice, setChoice] = useState<ThemeChoice>("system");
  // The stored choice is only knowable on the client; render the neutral
  // default first so server and client markup agree.
  // The post-hydration correction is intentional and covered by the mount test.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setChoice(readStoredChoice()), []);

  return (
    <div role="group" aria-labelledby={labelId} className={className}>
      <span id={labelId} className="block text-caption uppercase text-grey">
        Theme
      </span>
      <div className="mt-xs grid w-full grid-cols-3 gap-2xs rounded-pill border border-rule p-2xs">
        {OPTIONS.map(({ value, label, short }) => (
          <button
            key={value}
            type="button"
            aria-label={label}
            aria-pressed={choice === value}
            onClick={() => {
              setChoice(value);
              applyChoice(value);
            }}
            className={`min-h-11 min-w-0 whitespace-nowrap rounded-pill px-xs text-body-sm font-medium transition-colors focus-ring ${
              choice === value
                ? "bg-surface-inverse text-on-inverse"
                : "text-ink-soft hover:bg-wash hover:text-ink"
            }`}
          >
            {short}
          </button>
        ))}
      </div>
    </div>
  );
}
