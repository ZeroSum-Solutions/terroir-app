import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import "./lit-rack-fonts.css";
import "./globals.css";
import "./lit-rack.css";
import { LAYOUT_SCRIPT } from "@/lib/security/inline-scripts";
import { THEME_COLORS } from "@/lib/theme/theme-colors";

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
    { media: "(prefers-color-scheme: dark)", color: THEME_COLORS.dark },
    { media: "(prefers-color-scheme: light)", color: THEME_COLORS.light },
  ],
  viewportFit: "cover",
};

/**
 * Rendered for each request: the page policy's nonce exists only then, and a
 * prerendered page would have Next's own inline scripts blocked.
 */
export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  await connection();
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
        <script dangerouslySetInnerHTML={{ __html: LAYOUT_SCRIPT }} />
        {children}
      </body>
    </html>
  );
}
