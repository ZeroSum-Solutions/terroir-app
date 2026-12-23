import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import "./fonts.css";
import "./globals.css";
import "./shell.css";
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
  other: { "design-source": "Stash House: Vintry in motion, m_e8b2445765fc4bb28c4e54a07cd932ea, revision 2" },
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
      <body className="min-h-full">
        <script dangerouslySetInnerHTML={{ __html: LAYOUT_SCRIPT }} />
        {children}
      </body>
    </html>
  );
}
