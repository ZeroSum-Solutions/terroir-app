/**
 * The one copy of the theme colours that must exist outside CSS: browser and
 * PWA chrome (theme-color metas, the web manifest), the pre-paint theme script
 * and the two pages that render without the app stylesheet (the root error
 * boundary and the proxy's not-found document). Values are the DESIGN.md
 * tokens; theme-colors.test.ts fails when either side drifts.
 */
export const THEME_COLORS = { light: "#e5e5e2", dark: "#0e0d0d" } as const;

export type StandalonePalette = {
  canvas: string; surface: string; ink: string; grey: string; rule: string;
  primary: string; primaryInk: string; focus: string;
};

/** DESIGN.md tokens for pages that cannot load globals.css. */
export const STANDALONE_PALETTE: { light: StandalonePalette; dark: StandalonePalette } = {
  light: {
    canvas: THEME_COLORS.light, surface: "#ffffff", ink: "#000000", grey: "#5a5856", rule: "#d2d2ce",
    primary: "#e4290f", primaryInk: "#ffffff", focus: "#000000",
  },
  dark: {
    canvas: THEME_COLORS.dark, surface: "#1a1918", ink: "#f7f7f4", grey: "#a8a6a2", rule: "#2e2d2b",
    primary: "#e4290f", primaryInk: "#000000", focus: "#ffffff",
  },
};

/** DESIGN.md token name for each standalone palette entry (dark adds the `dark-` prefix). */
export const STANDALONE_TOKEN_NAMES: Record<keyof StandalonePalette, string> = {
  canvas: "canvas", surface: "surface", ink: "ink", grey: "grey", rule: "rule",
  primary: "primary", primaryInk: "seal-ink", focus: "focus",
};
