"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { guarded } from "@/lib/pilot/guarded-link";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import { signInTo } from "./people-api";

const JOIN = "/pilot/people/join";

/** In place of a page that is only for someone signed in. It comes back to `page` after signing in. */
export function SignedOutCard({ page, children }: { page: string; children: ReactNode }) {
  return (
    <section className={CARD}>
      <h2 className="font-serif text-subheading">You&apos;re signed out</h2>
      <p className="mt-xs text-control text-ink-soft">{children}</p>
      {/* Plain link: /login is a document-only entrance. */}
      <a href={signInTo(page)} className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
    </section>
  );
}

/** In place of a page that needs a profile. */
export function NotJoinedCard({ children }: { children: ReactNode }) {
  return (
    <section className={CARD}>
      <h2 className="font-serif text-subheading">You don&apos;t have a profile</h2>
      <p className="mt-xs text-control text-ink-soft">{children}</p>
      <Link href={JOIN} onClick={guarded(JOIN)} className={`mt-md ${PRIMARY_LINK}`}>Join Terroir</Link>
    </section>
  );
}
