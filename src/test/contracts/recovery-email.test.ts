// @vitest-environment node
// The password email: it opens the app's own page, and nothing in it spends the token.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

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

  it("opens the same address as the operator command's link", () => {
    expect(read("supabase/config.toml").match(/^site_url = "(.+)"$/m)?.[1]).toBe(CANDIDATE.app);
  });

  it("is the template that the local Auth settings name", () => {
    expect(read("supabase/config.toml")).toMatch(/^\[auth\.email\.template\.recovery\]\nsubject = ".+"\ncontent_path = "\.\/supabase\/templates\/recovery\.html"$/m);
  });
});

// Auth exempts a session that began with an emailed link from the current password, so a reset still works.
it("makes an ordinary session prove itself before Auth changes its password", () => {
  const email = read("supabase/config.toml").split("[auth.email]\n")[1].split("\n[")[0];
  expect(email).toMatch(/^require_current_password = true$/m);
  expect(email).toMatch(/^secure_password_change = true$/m);
});
