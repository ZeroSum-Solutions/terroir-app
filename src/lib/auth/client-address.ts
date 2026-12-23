import { isIP } from "node:net";

/**
 * Names the one header that carries the caller's address. Set it to a header
 * the public edge overwrites on every request: `x-real-ip` on Railway,
 * `x-forwarded-for` behind `tailscale serve`.
 */
export const CLIENT_ADDRESS_HEADER_VARIABLE = "TERROIR_CLIENT_ADDRESS_HEADER";
const SUPPORTED_HEADERS = new Set(["x-real-ip", "x-forwarded-for", "cf-connecting-ip"]);
const MAX_ADDRESS_LENGTH = 64;

/** The eight groups of an IPv6 address, however it was spelled. */
function ipv6Groups(address: string): string[] | null {
  let canonical: string;
  try {
    canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return null; // A zone suffix such as "%eth0" names no address on the internet.
  }
  const [head, tail] = canonical.split("::");
  const left = head ? head.split(":") : [];
  if (tail === undefined) return left;
  const right = tail ? tail.split(":") : [];
  return [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
}

/**
 * One key for one caller. A single IPv6 customer holds at least a /64, so the
 * rest of the address is theirs to change and does not count.
 */
function addressKey(raw: string): string | null {
  const address = raw.trim();
  if (address.length > MAX_ADDRESS_LENGTH) return null;
  const version = isIP(address);
  if (version === 4) return address;
  const groups = version === 6 ? ipv6Groups(address) : null;
  if (!groups) return null;
  if (groups[5] === "ffff" && groups.slice(0, 5).every((group) => group === "0")) {
    return groups.slice(6).flatMap((group) => {
      const value = parseInt(group, 16);
      return [value >> 8, value & 255];
    }).join(".");
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/**
 * The caller's address from the configured header only, or null when it cannot
 * be known. No other header is ever consulted: a client can send all of them,
 * and Next keeps a client's own `x-forwarded-for`. In a list, the last entry is
 * the one that the nearest proxy wrote.
 */
export function trustedClientAddress(headers: Headers): string | null {
  const name = process.env[CLIENT_ADDRESS_HEADER_VARIABLE]?.trim().toLowerCase();
  if (!name || !SUPPORTED_HEADERS.has(name)) return null;
  const value = headers.get(name);
  return value ? addressKey(value.slice(value.lastIndexOf(",") + 1)) : null;
}
