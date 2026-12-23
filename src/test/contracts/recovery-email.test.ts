// @vitest-environment node
// The password email: it opens the app's own page, and nothing in it spends the token.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { RESET_LINK_MINUTES } from "@/app/api/pilot/session/recovery/recovery-messages";

import { CANDIDATE } from "../../../scripts/local/candidate-target.mjs";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const template = read("supabase/templates/recovery.html");

describe("the password recovery email", () => {
  it("links once, to the app's reset page, with the token where no server sees it", () => {
    expect([...template.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual(["{{ .SiteURL }}/login/reset#token_hash={{ .TokenHash }}"]);
  });

  it("carries no Auth link that a mail scanner could spend, no code and no outside file", () => {
    expect(template).not.toMatch(/ConfirmationURL|RedirectTo|\{\{ \.Token \}\}|src=|@import|url\(/);
  });

  it("says how long the link works, as Auth is set and as the page says", () => {
    const email = read("supabase/config.toml").split(/^\[auth\.email\]$/m)[1].split(/^\[/m)[0];
    expect(email).toMatch(new RegExp(`^otp_expiry = ${RESET_LINK_MINUTES * 60}$`, "m"));
    // Auth takes 6 to 10 and falls back to 6 without a word.
    expect(email).toMatch(/^otp_length = 10$/m);
    expect(template).toContain(`It works once, for ${RESET_LINK_MINUTES} minutes.`);
    const runbook = read("docs/runbooks/rebuild-release.md");
    expect(runbook).toContain(`length to 10 and its expiry to ${RESET_LINK_MINUTES * 60} seconds`);
  });

  it("opens the same address as the operator command's link", () => {
    expect(read("supabase/config.toml").match(/^site_url = "(.+)"$/m)?.[1]).toBe(CANDIDATE.app);
  });

  it("is the template that the local Auth settings name", () => {
    expect(read("supabase/config.toml")).toMatch(/^\[auth\.email\.template\.recovery\]\nsubject = ".+"\ncontent_path = "\.\/supabase\/templates\/recovery\.html"$/m);
  });
});
