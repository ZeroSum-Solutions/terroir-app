// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_ADDRESS_HEADER_VARIABLE, trustedClientAddress } from "./client-address";

const FORWARDING = ["x-vercel-forwarded-for", "cf-connecting-ip", "x-real-ip", "x-forwarded-for"];
const configure = (value: string) => vi.stubEnv(CLIENT_ADDRESS_HEADER_VARIABLE, value);
const read = (headers: Record<string, string>) => trustedClientAddress(new Headers(headers));

describe("trusted client address", () => {
  beforeEach(() => configure("x-real-ip"));
  afterEach(() => vi.unstubAllEnvs());

  it.each(["", "forwarded", "x-client-ip", "x-real-ip,x-forwarded-for"])("trusts no header when configured as %j", (value) => {
    configure(value);
    for (const name of FORWARDING) expect(read({ [name]: "203.0.113.9" })).toBeNull();
  });

  it("reads the configured header and never another one", () => {
    const forged = Object.fromEntries(FORWARDING.map((name) => [name, "198.51.100.7"]));
    expect(read({ ...forged, "x-real-ip": "203.0.113.9" })).toBe("203.0.113.9");
    delete forged["x-real-ip"];
    expect(read(forged)).toBeNull();
    expect(read({ ...forged, "x-real-ip": "not-an-address" })).toBeNull();
  });

  it("takes the entry that the nearest proxy wrote, and nothing further left", () => {
    configure("X-Forwarded-For");
    expect(read({ "x-forwarded-for": "198.51.100.7, 203.0.113.9" })).toBe("203.0.113.9");
    expect(read({ "x-forwarded-for": "198.51.100.7, unknown" })).toBeNull();
    expect(read({ "x-forwarded-for": "198.51.100.7," })).toBeNull();
  });

  it("counts every spelling and every address of one IPv6 network as one caller", () => {
    const network = read({ "x-real-ip": "2001:db8:0:1::1" });
    expect(network).toBe("2001:db8:0:1::/64");
    for (const same of ["2001:0DB8:0000:0001:0000:0000:0000:0001", "2001:db8:0:1:ffff:ffff:ffff:ffff"]) {
      expect(read({ "x-real-ip": same })).toBe(network);
    }
    expect(read({ "x-real-ip": "2001:db8:0:2::1" })).not.toBe(network);
    expect(read({ "x-real-ip": "::1" })).toBe("0:0:0:0::/64");
  });

  it("reads an IPv4 address written as IPv6 as that IPv4 address", () => {
    expect(read({ "x-real-ip": "::ffff:203.0.113.9" })).toBe("203.0.113.9");
    expect(read({ "x-real-ip": "::ffff:cb00:7109" })).toBe("203.0.113.9");
  });

  it.each(["x-real-ip", "cf-connecting-ip"])("refuses %s when it was sent twice or holds a list", (name) => {
    configure(name);
    const repeated = new Headers({ [name]: "203.0.113.9" });
    repeated.append(name, "198.51.100.7");
    expect(trustedClientAddress(repeated)).toBeNull();
    expect(read({ [name]: "203.0.113.9," })).toBeNull();
  });

  it("tells the devices of a Tailscale network apart, but no other private network's addresses", () => {
    const device = read({ "x-real-ip": "fd7a:115c:a1e0:ab12::1" });
    expect(read({ "x-real-ip": "fd7a:115c:a1e0:ab12::2" })).not.toBe(device);
    expect(read({ "x-real-ip": "FD7A:115C:A1E0:AB12:0:0:0:1" })).toBe(device);
    expect(read({ "x-real-ip": "fd7a:115c:a1e1:ab12::1" })).toBe(read({ "x-real-ip": "fd7a:115c:a1e1:ab12::2" }));
  });

  it("refuses a zone suffix and an oversized value", () => {
    expect(read({ "x-real-ip": "fe80::1%eth0" })).toBeNull();
    expect(read({ "x-real-ip": "1".repeat(500) })).toBeNull();
  });
});
