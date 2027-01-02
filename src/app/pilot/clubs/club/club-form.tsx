"use client";

import { useState } from "react";

import { CLUB_ABOUT_MAX, CLUB_AREA_MAX, clubAccessSchema, clubsCommandSchema, type ClubAccess, type ClubsRead } from "@/domains/pilot/clubs/port";
import type { AttachedPhotos } from "@/domains/pilot/media/port";
import { DISPLAY_NAME_MAX, NAME_FORBIDDEN } from "@/domains/pilot/people/port";

import { PhotoPicker } from "../../media/photo-picker";
import { RISK_NOTICE, TextField, type Problems } from "../../people/form-parts";
import { ACCESS_WORDS } from "../clubs-words";
import { ChoiceField, HIDDEN_CHARACTER, TextArea } from "../form-fields";
import { SentForm, type FormFrame } from "../sent-form";
import { isClubChange, type ClubChange } from "../use-clubs-command";
import { cleanWords, keptWords } from "./kept-words";

const ACCESS_ABOUT: Record<ClubAccess, string> = {
  public: "Anyone can find it, and every member of Terroir can join at once.",
  request: "Anyone can find it. An organiser says yes or no to each person.",
  private: "Only the people in it and the people you invite see it. Once somebody joins while it’s private, it can’t be opened up as long as they’re in it.",
};
const WRONG_NAME = `Use up to ${DISPLAY_NAME_MAX} characters with a letter or a number in them, without an @, and not a name of Terroir’s own.`;

type Club = ClubsRead<"club">;
/** What is stored, as the form shows it. A new club has nothing yet. */
const storedWords = (club: Club | null) => ({ name: club?.name ?? "", area: club?.area ?? "", about: club?.about ?? "", access: club?.access ?? ("request" as ClubAccess) });
const slotOf = (clubId: string | null) => `club:${clubId ?? "new"}`;
/** Whether words were typed in this form before, and not saved. */
export const hasKeptClub = (accountId: string, clubId: string) => keptWords(accountId, slotOf(clubId), Object.keys(storedWords(null))) !== null;

/** Starts a club or changes one. */
export function ClubForm({ accountId, opened, ...frame }: FormFrame<ClubChange> & { accountId: string; /** The club as it was opened, or null for a new one. */ opened: Club | null }) {
  const clubId = opened?.clubId ?? null, version = opened?.clubVersion ?? null, stored = storedWords(opened);
  const [problems, setProblems] = useState<Problems>({}), [photos, setPhotos] = useState<AttachedPhotos | null>(null);

  function read(words: typeof stored): ClubChange | null {
    const { name, area, about, access } = cleanWords(words), details = { name, area: area || null, about: about || null, access, photos };
    const { success, data: command, error } = clubsCommandSchema.safeParse(
      opened ? { kind: "save_club", clubId, expectedVersion: version, ...details } : { kind: "start_club", ...details },
    );
    const wrong = new Set(error?.issues.map(({ path }) => path[0]));
    setProblems({
      name: !wrong.has("name") ? null : name === "" ? "Give the club a name." : NAME_FORBIDDEN.test(name) ? HIDDEN_CHARACTER : WRONG_NAME,
      area: wrong.has("area") ? HIDDEN_CHARACTER : null, about: wrong.has("about") ? HIDDEN_CHARACTER : null,
      photos: wrong.has("photos") ? "A photo isn’t ready yet. Wait for it, or remove it." : null,
    });
    return success && isClubChange(command) ? command : null;
  }

  return (
    <SentForm
      {...frame} accountId={accountId} slot={slotOf(clubId)} stored={stored} version={version} noun="club" start="Start the club"
      read={read} problems={problems} spoken={["name", "area", "about"]} hasOtherPhotos={() => hasOtherPhotos(photos, opened)}
    >
      {(locked) => (
        <>
          <TextField id="club" name="name" label="Name of the club" maxLength={DISPLAY_NAME_MAX} defaultValue={stored.name} disabled={locked} dir="auto" autoCapitalize="words" autoComplete="off" problems={problems} />
          <TextField id="club" name="area" label="Town or region (optional)" hint="Everyone who sees the club sees this. Don’t write a street address." maxLength={CLUB_AREA_MAX} defaultValue={stored.area} disabled={locked} dir="auto" autoCapitalize="words" autoComplete="off" problems={problems} />
          <TextArea id="club" name="about" label="What is it about? (optional)" maxLength={CLUB_ABOUT_MAX} defaultValue={stored.about} disabled={locked} problems={problems} />
          <ChoiceField name="access" legend="Who can join?" options={clubAccessSchema.options} chosen={stored.access} disabled={locked}>
            {(access) => [ACCESS_WORDS[access], `${ACCESS_ABOUT[access]}${access === "private" && opened && opened.access !== "private" ? " People who are asking to join now lose their request, so answer them first." : ""}`]}
          </ChoiceField>
          <PhotoPicker accountId={accountId} opened={opened?.photos ?? []} onChange={setPhotos} disabled={locked} />
          {problems.photos && photos === null ? <p role="alert" className={RISK_NOTICE}>{problems.photos}</p> : null}
        </>
      )}
    </SentForm>
  );
}

/** Whether the photos or their descriptions are others than when the form was opened. One that isn't ready yet counts too. */
function hasOtherPhotos(photos: AttachedPhotos | null, opened: Club | null): boolean {
  const before = (opened?.photos ?? []).map(({ mediaId, description }) => ({ mediaId, description }));
  return photos === null || JSON.stringify(photos.photos) !== JSON.stringify(before);
}
