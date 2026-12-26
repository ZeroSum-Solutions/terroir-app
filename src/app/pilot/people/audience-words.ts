import type { Audience } from "@/domains/pilot/people/port";

/** The four levels in a person's words, for a profile. Each line says what the choice does, and what it doesn't. */
export const PROFILE_AUDIENCE_WORDS: Record<Audience, { name: string; line: string }> = {
  everyone: { name: "Everyone", line: "Also people without an account, once they say they are old enough. Any member can follow you at once." },
  members: { name: "Members", line: "Anyone who has joined Terroir. Any member can follow you at once." },
  followers: { name: "Followers", line: "People who follow you. Other members see only your name, such as when they look up your whole handle, and can ask to follow you." },
  only_me: { name: "Only me", line: "Nobody else can find or open your profile. Your name still shows on anything you share." },
};
