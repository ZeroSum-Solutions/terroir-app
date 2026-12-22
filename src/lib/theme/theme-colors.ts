/**
 * The one copy of the theme colours that must exist outside CSS: browser and
 * PWA chrome (theme-color metas, the web manifest), the pre-paint theme script
 * and the two pages that render without the app stylesheet (the root error
 * boundary and the proxy's not-found document). Values are the DESIGN.md
 * tokens; theme-colors.test.ts fails when either side drifts.
 */
export const THEME_COLORS = { light: "#edf0f5", dark: "#0b0e14" } as const;

export type StandalonePalette = {
  canvas: string; surface: string; ink: string; grey: string; rule: string;
  primary: string; primaryInk: string; focus: string;
};

/** DESIGN.md tokens for pages that cannot load globals.css. */
export const STANDALONE_PALETTE: { light: StandalonePalette; dark: StandalonePalette } = {
  light: {
    canvas: THEME_COLORS.light, surface: "#f9fafc", ink: "#101520", grey: "#5a6478", rule: "#d7dde7",
    primary: "#151922", primaryInk: "#f9fafc", focus: "#881532",
  },
  dark: {
    canvas: THEME_COLORS.dark, surface: "#121620", ink: "#f1f4f9", grey: "#919cb0", rule: "#232a3a",
    primary: "#f3f5f9", primaryInk: "#0b0e14", focus: "#e87893",
  },
};

/** DESIGN.md token name for each standalone palette entry (dark adds the `dark-` prefix). */
export const STANDALONE_TOKEN_NAMES: Record<keyof StandalonePalette, string> = {
  canvas: "canvas", surface: "surface", ink: "ink", grey: "grey", rule: "rule",
  primary: "primary", primaryInk: "seal-ink", focus: "focus",
};
