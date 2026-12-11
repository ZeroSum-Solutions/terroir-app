import type { Metadata, Viewport } from "next";
import "./lit-rack-fonts.css";
import "./globals.css";
import "./lit-rack.css";

export const metadata: Metadata = {
  title: {
    template: "%s · Terroir",
    default: "Terroir",
  },
  description: "Wine management for upscale restaurants.",
  appleWebApp: {
    capable: true,
    title: "Terroir",
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0A0C11" },
    { media: "(prefers-color-scheme: light)", color: "#F4F5F8" },
  ],
  viewportFit: "cover",
};

/**
 * Applies the stored theme choice before first paint so neither mode
 * flashes. "light" | "dark" set data-theme explicitly; anything else
 * (or no storage access) leaves the system preference in charge via
 * the prefers-color-scheme blocks in globals.css. An explicit choice
 * also overrides both theme-color metas so browser/PWA chrome matches
 * the page rather than the system scheme (ThemeToggle keeps them in
 * sync on later changes; hexes hand-synced with viewport.themeColor).
 */
const themeInitScript = `try{var t=localStorage.getItem("terroir-theme");if(t==="light"||t==="dark"){document.documentElement.dataset.theme=t;var c=t==="dark"?"#0A0C11":"#F4F5F8";document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.setAttribute("content",c)})}}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className="h-full overflow-x-clip"
      suppressHydrationWarning
    >
      <head>
        {["geist-normal-latin.woff2", "newsreader-normal-latin.woff2", "geist-mono-normal-latin.woff2"].map((font) => <link key={font} rel="preload" href={`/terroir-v3/fonts/${font}`} as="font" type="font/woff2" crossOrigin="anonymous" />)}
      </head>
      <body className="min-h-full">
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        {children}
      </body>
    </html>
  );
}
