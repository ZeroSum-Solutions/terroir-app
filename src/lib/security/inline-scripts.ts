import { THEME_COLORS } from "@/lib/theme/theme-colors";

/**
 * The two inline scripts Terroir writes itself. The page policy allows each by
 * the hash of these exact bytes (content-policy.ts), so a script is changed
 * here and nowhere else. This module stays free of Node imports because the
 * global error screen is a client component.
 */

/**
 * Zod tests once whether it may build code from strings. The page policy
 * forbids that and records the attempt as a violation, so real ones would be
 * lost among them. This is Zod's `jitless` setting, stored where its config
 * lives, before any bundle runs. A test checks that Zod still reads it.
 */
const ZOD_WITHOUT_EVAL = `(globalThis.__zod_globalConfig=globalThis.__zod_globalConfig||{}).jitless=true;`;

/**
 * Applies the stored theme choice before first paint so neither mode
 * flashes. "light" | "dark" set data-theme explicitly; anything else
 * (or no storage access) leaves the system preference in charge via
 * the prefers-color-scheme blocks in globals.css. An explicit choice
 * also overrides both theme-color metas so browser/PWA chrome matches
 * the page rather than the system scheme (ThemeToggle keeps them in
 * sync on later changes). Colours come from the shared theme module.
 */
export const LAYOUT_SCRIPT = `${ZOD_WITHOUT_EVAL}try{var t=localStorage.getItem("terroir-theme");if(t==="light"||t==="dark"){document.documentElement.dataset.theme=t;var c=t==="dark"?${JSON.stringify(THEME_COLORS.dark)}:${JSON.stringify(THEME_COLORS.light)};document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.setAttribute("content",c)})}}catch(e){}`;

/** The global error screen has no theme-color metas, so it only sets the mode. */
export const GLOBAL_ERROR_SCRIPT = `try{var t=localStorage.getItem("terroir-theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

/** What GLOBAL_ERROR_SCRIPT does, for when that screen is drawn by the browser instead of sent as HTML. */
export function applyStoredTheme(): void {
  try {
    const theme = localStorage.getItem("terroir-theme");
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  } catch {
    // No storage access: the system preference stays in charge.
  }
}
