import { MEDIA_MAX_PER_ITEM, type AttachedPhotos, type ShownPhotos } from "@/domains/pilot/media/port";

/** A photo on a page. `by`: the team that added it or last changed its description. */
export type PagePhoto = { mediaId: string; description: string | null; by: string };
type Refusal = "MEDIA_NOT_FOUND" | "MEDIA_ITEM_FULL";

const SIZE = { width: 1200, height: 900 };
const words = (photos: readonly { mediaId: string; description: string | null }[]) => JSON.stringify(photos.map(({ mediaId, description }) => [mediaId, description]));

/** What Media keeps, as far as a page asks it: whose each photo is, and whether anything uses it. One that was deleted is not here. */
export class HeldPhotos {
  private readonly kept = new Map<string, { owner: string; used: boolean }>();
  constructor(private readonly withdrew: (accountId: string) => boolean) {}

  /** `used`: for something else already. */
  add(owner: string, used: boolean): string {
    const mediaId = crypto.randomUUID();
    this.kept.set(mediaId, { owner, used });
    return mediaId;
  }
  ownerOf(mediaId: string): string | undefined { return this.kept.get(mediaId)?.owner; }

  /** Its owner withdrew consent, so nobody else sees it. */
  private unseenBy(reader: string | null, mediaId: string): boolean {
    const owner = this.ownerOf(mediaId)!;
    return owner !== reader && this.withdrew(owner);
  }
  /** `item_photos`. */
  shown(reader: string | null, photos: readonly PagePhoto[]): ShownPhotos {
    return photos.filter(({ mediaId }) => !this.unseenBy(reader, mediaId)).map(({ mediaId, description }) => ({ mediaId, description, ...SIZE }));
  }
  /**
   * A form that lists what this person sees already, and that took nothing away. It never asks what the page itself holds, or it
   * would tell them that there is a photo which they don't see. One that they took away can be such a photo by now, and it goes too.
   */
  isSame(reader: string, now: readonly PagePhoto[], { photos, shown }: AttachedPhotos): boolean {
    return words(this.shown(reader, now)) === words(photos) && shown.every((mediaId) => photos.some((photo) => photo.mediaId === mediaId));
  }

  /** `attach_media`: what is on the page after a save, or why it can't be. */
  attached(account: string, now: readonly PagePhoto[], { photos, shown }: AttachedPhotos, teamId: string): PagePhoto[] | Refusal {
    const isListed = (mediaId: string) => photos.some((photo) => photo.mediaId === mediaId);
    const added = photos.map(({ mediaId, description }) => {
      const earlier = now.find((photo) => photo.mediaId === mediaId);
      return earlier?.description === description ? earlier : { mediaId, description, by: teamId };
    });
    const isTheirs = (mediaId: string) => this.ownerOf(mediaId) === account && !this.kept.get(mediaId)!.used;
    if (photos.some(({ mediaId }) => !now.some((photo) => photo.mediaId === mediaId) && !isTheirs(mediaId))) return "MEDIA_NOT_FOUND";
    // What they never saw stays, after the others. When there is no room, the last of those that they can't see go first.
    const unlisted = now.filter(({ mediaId }) => !isListed(mediaId) && !shown.includes(mediaId));
    let over = added.length + unlisted.length - MEDIA_MAX_PER_ITEM;
    const stay = unlisted.toReversed().filter(({ mediaId }) => !(this.unseenBy(account, mediaId) && over-- > 0)).toReversed();
    return added.length + stay.length > MEDIA_MAX_PER_ITEM ? "MEDIA_ITEM_FULL" : [...added, ...stay];
  }
  /** Puts a page's photos in place of those before. One that loses its last use is deleted. */
  put(page: { photos: PagePhoto[] }, photos: PagePhoto[]): void {
    for (const { mediaId } of page.photos) if (!photos.some((photo) => photo.mediaId === mediaId)) this.kept.delete(mediaId);
    for (const { mediaId } of photos) this.kept.get(mediaId)!.used = true;
    page.photos = photos;
  }
  /** Its owner deletes a photo, or the account with all of theirs. Each leaves every page, and nothing can take it up again. */
  delete(pages: Iterable<{ photos: PagePhoto[] }>, goes: (mediaId: string, owner: string) => boolean): void {
    for (const page of pages) this.put(page, page.photos.filter(({ mediaId }) => !goes(mediaId, this.ownerOf(mediaId)!)));
    for (const [mediaId, { owner }] of this.kept) if (goes(mediaId, owner)) this.kept.delete(mediaId);
  }
}
