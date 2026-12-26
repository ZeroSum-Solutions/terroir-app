import { AGE_NEEDED } from "./age-contract";
import { requestWorkspaceNavigation } from "./navigation-events";
import { classifyPilotRoute } from "./route-policy";

const AGE_PAGE = "/pilot/age";

/**
 * Where the age page goes next: a registered pilot page with its query and hash as they were, and never the age page
 * again. Only the path is judged, after the parser has settled it. Nothing in a query can lead off this site.
 */
export function ageReturnPath(next: unknown): string {
  if (typeof next !== "string" || !next.startsWith("/pilot")) return "/pilot";
  const url = new URL(next, "https://terroir.invalid");
  const opens = /^\/pilot(?:\/|$)/u.test(url.pathname) && url.pathname !== AGE_PAGE && classifyPilotRoute(url.pathname, "GET") === "candidate-page";
  return opens ? url.pathname + url.search + url.hash : "/pilot";
}

/**
 * For the main read of a consumer page, never for a panel. True when the refusal was about age and the age page is
 * opening; it comes back to this exact address. False for any other refusal, and when the screen holds unsaved work:
 * then show the refusal's own words, and for PEOPLE_AGE_NEEDED a link to `/pilot/people/me`, where a member confirms.
 */
export function askForAge(code: unknown, router: { replace: (href: string) => void }): boolean {
  if (code !== AGE_NEEDED) return false;
  const { pathname, search, hash } = window.location;
  const href = `${AGE_PAGE}?${new URLSearchParams({ next: pathname + search + hash })}`;
  if (!requestWorkspaceNavigation(href)) return false;
  // This page leaves the history, so Back from the next one doesn't land on a refusal. The router keeps what the shell holds, such as a typed question.
  router.replace(href);
  return true;
}
