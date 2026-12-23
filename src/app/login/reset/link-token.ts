const TOKEN_HASH = /^[A-Za-z0-9_-]{16,256}$/;
const ADDRESS = "/login/reset";

/**
 * Takes the link's one-time token out of the address, at once, and returns it. The email puts it in the fragment, which
 * no server receives. An old link has it in the query, where a server has seen it already: using it up is then the
 * safest end for it. Null when the address holds no usable token, or more than one.
 */
export function takeLinkToken(): string | null {
  const { hash, search } = window.location;
  if (!hash && !search) return null;
  const found = [hash, search].flatMap((part) => new URLSearchParams(part.slice(1)).getAll("token_hash"));
  // With the state it has, or Next no longer knows this history entry as its own.
  window.history.replaceState(window.history.state, "", ADDRESS);
  // Next's router remembers the first address and may write it again. It listens only after this page's first effects.
  // Another link may have been pasted by then, and that one stays.
  // Null, because by now Next wraps this call: it takes over an address that comes without its own state, and adds that state.
  window.setTimeout(() => { if (!window.location.hash || window.location.hash === hash) window.history.replaceState(null, "", ADDRESS); }, 0);
  return found.length === 1 && TOKEN_HASH.test(found[0]) ? found[0] : null;
}
