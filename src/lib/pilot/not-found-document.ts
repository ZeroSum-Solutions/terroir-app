import { STANDALONE_PALETTE, type StandalonePalette } from "@/lib/theme/theme-colors";

/**
 * The browser-facing body of the proxy's 404. It is one constant: the same
 * bytes for every denied address, with no path, no route names and no hint of
 * what exists. It links only to the root entrance, which sends a visitor to
 * sign-in or to their workspace.
 */
const vars = (p: StandalonePalette) =>
  `--c:${p.canvas};--s:${p.surface};--i:${p.ink};--g:${p.grey};--r:${p.rule};--p:${p.primary};--pi:${p.primaryInk};--f:${p.focus}`;

export const NOT_FOUND_DOCUMENT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Page not found · Terroir</title>
<style>
@font-face{font-family:Newsreader;src:url(/terroir-v3/fonts/newsreader-normal-latin.woff2) format("woff2");font-display:swap}
@font-face{font-family:Geist;src:url(/terroir-v3/fonts/geist-normal-latin.woff2) format("woff2");font-display:swap}
:root{${vars(STANDALONE_PALETTE.light)};color-scheme:light}
@media (prefers-color-scheme:dark){:root{${vars(STANDALONE_PALETTE.dark)};color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px;background:var(--c);color:var(--i);font:16px/1.5 Geist,ui-sans-serif,system-ui,sans-serif}
main{width:100%;max-width:440px;padding:32px;border:1px solid var(--r);border-radius:24px;background:var(--s)}
.brand{color:var(--i);display:flex;align-items:center;gap:10px;margin:0 0 32px;font:500 24px/1 Newsreader,Georgia,serif;letter-spacing:-.025em}
.brand img{width:32px;height:32px;border-radius:8px}
h1{margin:0 0 12px;font:500 32px/1.1 Newsreader,Georgia,serif;letter-spacing:-.02em}
p{margin:0 0 24px;color:var(--g)}
a{display:inline-flex;align-items:center;min-height:44px;padding:0 20px;border-radius:999px;background:var(--p);color:var(--pi);font-weight:500;text-decoration:none}
a:focus-visible{outline:2px solid var(--f);outline-offset:2px}
</style></head>
<body><main>
<p class="brand"><img src="/icon.png" alt="" width="32" height="32"><span>terroir</span></p>
<h1>This page isn't here</h1>
<p>The address may be mistyped, or the page may have moved. Your workspace is one step away.</p>
<a href="/">Go to Terroir</a>
</main></body></html>
`;

/** Restrictive policy for the static not-found document: its own styles, fonts and icon only. */
export const NOT_FOUND_DOCUMENT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
