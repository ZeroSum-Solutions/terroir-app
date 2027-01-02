import type { Person } from "@/domains/pilot/people/port";
import { actRefusal, type Reason } from "@/domains/pilot/safety/port";
import {
  mayChange, pageActRefusal, producerNameKey,
  type ClaimState, type HistoryAct, type PageAct, type ProducerAnswer, type ProducerRefusalCode, type ProducerResult, type ProducerRole,
  type ProducersPort,
} from "./port";

/** What `fake.ts` holds: the invented people, pages and teams, who is who among them, and what ends when somebody goes. */
type Standing = {
  ageConfirmed: boolean; consented: boolean; suspended: boolean; moderator: boolean; /** Turned off. */ disabled: boolean; /** A moderator hid the profile. */ profileHidden: boolean;
  /** Others can open the profile page. */ findable: boolean;
};
export type Account = Standing & { id: string; uses: { action: string; at: number }[]; answers: Map<string, { asked: string; result: ProducerResult }> };
type Profile = { memberId: string; accountId: string; handle: string; displayName: string; closed: boolean };
export type Page = {
  pageId: string; name: string; country: string; region: string | null; about: string | null; version: number; hiddenFor: Reason | null;
  /** `by`: the team that added it or last changed its description. */
  photos: { mediaId: string; description: string | null; by: string }[];
  /** Every value that a part had, oldest first, with the team that saved it. Null is whoever added the page. */
  saves: { part: Part; value: string | null; by: string | null }[];
};
const PARTS = ["name", "region", "about"] as const;
type Part = (typeof PARTS)[number];
export type Claim = {
  claimId: string; pageId: string; memberId: string; statement: string; state: ClaimState; at: string; decidedAt: string | null; note: string | null;
  /** When it got the state it is in. */ since: string;
};
export type Place = { placeId: string; teamId: string; memberId: string; role: ProducerRole; since: string; until: string | null };
export type Invite = { inviteId: string; pageId: string; memberId: string; role: ProducerRole; by: string; at: string };
type Item = "post" | "lesson";
/** Who reads a post by a page, widest first. It is never for its writer alone. */
const SIZES = ["everyone", "members", "followers"] as const;
type Size = (typeof SIZES)[number];
type Wine = { wineId: string; producer: string; name: string; hidden: boolean; /** The page it was merged into. */ into: string | null };
type Row = {
  id: string; teamId: string; act: HistoryAct; /** Null is a moderator. */ by: string | null; about: string | null; role: ProducerRole | null;
  itemId: string | null; at: string;
};

/** What a test or a screen needs around the port. A live test builds the same one on the local database. */
export interface ProducersWorld {
  /** Somebody who has joined and may act. With `accountId`, the same person again after closing a profile. */
  join(handle: string, accountId?: string): Promise<{ accountId: string; memberId: string }>;
  setStanding(accountId: string, standing: Partial<Standing>): Promise<void>;
  /** `withAccount`: the account is deleted too, and all its photos with it. */
  closeProfile(accountId: string, withAccount?: boolean): Promise<void>;
  block(byAccount: string, ofAccount: string): Promise<void>;
  /** What a moderator does with a reported producer page or wine page, and the switch of the kind `producer_page`. */
  setHidden(id: string, hidden: boolean, rule?: Reason): Promise<void>;
  setSwitch(on: boolean): Promise<void>;
  /** What other lanes hold: a wine page, a stored photo (`used` for something else already). */
  addWine(producer: string, name: string): Promise<string>;
  mergeWines(goes: string, stays: string): Promise<void>;
  addPhoto(accountId: string, used?: boolean): Promise<string>;
  /** What Feed does for a reader. Its answer for a page that can't be opened is FEED_NOT_FOUND. */
  follow(accountId: string, pageId: string): Promise<ProducerAnswer<void>>;
  unfollow(accountId: string, pageId: string): Promise<ProducerAnswer<void>>;
  /** What Feed and Learn do with `assert_page_act`, `mayChange` and `page_shows`: write as the page, change, delete, and say whether a reader gets it. */
  writePost(accountId: string, pageId: string, size?: Size): Promise<ProducerAnswer<string>>;
  /** For fewer readers. Nothing else of a post changes yet. */
  narrowPost(accountId: string, postId: string, size: Size): Promise<ProducerAnswer<void>>;
  deletePost(accountId: string, postId: string): Promise<ProducerAnswer<void>>;
  writeLesson(accountId: string, pageId: string): Promise<ProducerAnswer<string>>;
  changeLesson(accountId: string, lessonId: string): Promise<ProducerAnswer<void>>;
  deleteLesson(accountId: string, lessonId: string): Promise<ProducerAnswer<void>>;
  /** To one account, or to a visitor. `forReport`: as `could_open`, which looks past a missing follow. Whether somebody may report it asks more. */
  postShows(postId: string, accountId?: string | null, forReport?: boolean): Promise<boolean>;
  onWineTeam(memberId: string, wineId: string, since: string): Promise<boolean>;
  /** The words of a claim as they are stored, to see that they were wiped. */
  claimWords(claimId: string): Promise<string>;
  /** The port for one signed-in account, or for a visitor whose age was checked. */
  as(accountId: string | null): ProducersPort;
}

class Refused extends Error {
  constructor(readonly code: ProducerRefusalCode) { super(code); }
}
export function refuse(code: ProducerRefusalCode): never { throw new Refused(code); }
/** Runs without a pause, so two calls never mix. It copies the answer, so a caller can't change what is held here. */
export async function settle<T>(work: () => T): Promise<ProducerAnswer<T>> {
  try {
    return { ok: true, value: structuredClone(work()) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.code };
    throw error;
  }
}
const moment = (micros: number) => `${new Date(Math.floor(micros / 1000)).toISOString().slice(0, -1)}${String(micros % 1000).padStart(3, "0")}Z`;

export abstract class HeldWorld implements ProducersWorld {
  protected readonly accounts = new Map<string, Account>();
  protected readonly profiles = new Map<string, Profile>();
  protected readonly pages = new Map<string, Page>();
  protected readonly claims: Claim[] = [];
  protected readonly places: Place[] = [];
  protected invites: Invite[] = [];
  protected readonly rows: Row[] = [];
  protected readonly wines = new Map<string, Wine>();
  /** Who uploaded each, and what uses it: a page's id, or something of the person's own. */
  protected readonly photos = new Map<string, { owner: string; usedOn: string | null }>();
  protected readonly follows = new Set<string>();
  private readonly blocks = new Set<string>();
  /** The posts and lessons, with the team and the person that wrote each. A deleted post leaves nothing, a deleted lesson leaves its row. */
  private readonly written = new Map<string, { item: Item; pageId: string; teamId: string; memberId: string; deleted: boolean; size: Size }>();
  private switchedOn = true;
  private last = 0;

  constructor(private readonly clock: () => number = Date.now) {}
  abstract as(accountId: string | null): ProducersPort;

  async join(handle: string, accountId: string = crypto.randomUUID()) {
    if (!this.accounts.has(accountId)) {
      const standing: Standing = { ageConfirmed: true, consented: true, suspended: false, moderator: false, disabled: false, profileHidden: false, findable: true };
      this.accounts.set(accountId, { id: accountId, ...standing, uses: [], answers: new Map() });
    }
    const memberId = crypto.randomUUID();
    this.profiles.set(memberId, { memberId, accountId, handle, displayName: `Name of ${handle}`, closed: false });
    return { accountId, memberId };
  }

  async closeProfile(accountId: string, withAccount = false) {
    const profile = this.profileOf(accountId)!;
    for (const place of this.teamsOf(accountId)) this.endPlace(place, "left", profile.memberId);
    for (const claim of this.claims.filter(({ memberId }) => memberId === profile.memberId)) {
      if (claim.state === "waiting") this.settleClaim(claim, "withdrawn");
      claim.statement = "";
    }
    this.invites = this.invites.filter(({ memberId }) => memberId !== profile.memberId);
    for (const follow of this.follows) if (follow.startsWith(`${profile.memberId} `)) this.follows.delete(follow);
    profile.closed = true;
    if (!withAccount) return;
    this.accounts.get(accountId)!.disabled = true;
    for (const page of this.pages.values()) this.setPhotos(page, page.photos.filter(({ mediaId }) => this.photos.get(mediaId)!.owner !== accountId));
  }

  async block(byAccount: string, ofAccount: string) {
    this.blocks.add(`${byAccount} ${ofAccount}`);
    this.invites = this.invites.filter((invite) => !this.blocked(this.accountOf(invite.by), this.accountOf(invite.memberId)));
  }

  async setStanding(accountId: string, standing: Partial<Standing>) { Object.assign(this.accounts.get(accountId)!, standing); }
  async setHidden(id: string, hidden: boolean, rule: Reason = "other") {
    const wine = this.wines.get(id);
    if (wine) wine.hidden = hidden;
    else this.pages.get(id)!.hiddenFor = hidden ? rule : null;
  }
  async setSwitch(on: boolean) { this.switchedOn = on; }
  async follow(accountId: string, pageId: string) {
    return settle(() => {
      const { account, memberId } = this.joined(accountId);
      // No kind, so the switch of the pages isn't asked.
      this.standing(account, true, true);
      this.pageFor(accountId, pageId);
      this.follows.add(`${memberId} ${pageId}`);
    });
  }
  /** By the person's own row alone, so any id gets the same answer, and nothing keeps somebody following. */
  async unfollow(accountId: string, pageId: string) { return settle(() => { this.follows.delete(`${this.joined(accountId).memberId} ${pageId}`); }); }
  async addWine(producer: string, name: string) {
    const wineId = crypto.randomUUID();
    this.wines.set(wineId, { wineId, producer, name, hidden: false, into: null });
    return wineId;
  }
  async mergeWines(goes: string, stays: string) { this.wines.get(goes)!.into = stays; }
  async addPhoto(accountId: string, used = false) {
    const mediaId = crypto.randomUUID();
    this.photos.set(mediaId, { owner: accountId, usedOn: used ? "own" : null });
    return mediaId;
  }

  async writePost(accountId: string, pageId: string, size: Size = "everyone") { return this.writeAs("post", accountId, pageId, size); }
  /** It only takes something back, so a suspension and a hidden page stop its writer no more than they stop a deletion. */
  async narrowPost(accountId: string, postId: string, size: Size) {
    return settle(() => {
      const { memberId } = this.joined(accountId);
      const post = this.changeable("post", "change", accountId, memberId, postId), step = SIZES.indexOf(size) - SIZES.indexOf(post.size);
      // Feed says FEED_AUDIENCE_FIXED.
      if (step < 0) return refuse("PRODUCER_REQUEST_INVALID");
      if (step === 0) return;
      post.size = size;
      this.note(post.teamId, "post_changed", memberId, { itemId: postId });
    });
  }
  async deletePost(accountId: string, postId: string) { return this.deleteAs("post", accountId, postId); }
  async postShows(postId: string, accountId: string | null = null, forReport = false) { return this.opens(postId, accountId, forReport); }
  private opens(postId: string, accountId: string | null, forReport = false): boolean {
    const post = this.written.get(postId);
    if (!post || this.claimBy(post.teamId).state === "taken_away") return false;
    const { pageId, teamId, memberId, size } = post, account = accountId === null ? undefined : this.accounts.get(accountId);
    // An account that is turned off reads as a visitor does.
    const me = account && !account.disabled ? this.profileOf(account.id)?.memberId : undefined, place = me ? this.placeOf(account!.id, pageId) : undefined;
    const reads = place !== undefined && !account!.suspended;
    if (this.pages.get(pageId)!.hiddenFor !== null && !reads) return false;
    if (size === "everyone" || (place && me === memberId && this.teamOf(pageId)?.claimId === teamId)) return true;
    return me !== undefined && account!.ageConfirmed && (size === "members" || forReport || reads || this.follows.has(`${me} ${pageId}`));
  }
  async writeLesson(accountId: string, pageId: string) { return this.writeAs("lesson", accountId, pageId); }
  async changeLesson(accountId: string, lessonId: string) {
    return settle(() => {
      const { account, memberId } = this.joined(accountId);
      const { pageId, teamId, deleted } = this.changeable("lesson", "change", accountId, memberId, lessonId);
      this.acting(account, pageId, "teach");
      this.standing(account, true);
      if (deleted) return refuse("PRODUCER_NOT_FOUND");
      this.note(teamId, "lesson_changed", memberId, { itemId: lessonId });
    });
  }
  async deleteLesson(accountId: string, lessonId: string) { return this.deleteAs("lesson", accountId, lessonId); }
  private writeAs(item: Item, accountId: string, pageId: string, size: Size = "everyone") {
    return settle(() => {
      const { account, memberId } = this.joined(accountId);
      const { team } = this.acting(account, pageId, item === "post" ? "announce" : "teach");
      this.standing(account, true);
      const itemId = crypto.randomUUID();
      this.written.set(itemId, { item, pageId, teamId: team.claimId, memberId, deleted: false, size });
      this.note(team.claimId, `${item}_written`, memberId, { itemId });
      return itemId;
    });
  }
  private deleteAs(item: Item, accountId: string, itemId: string) {
    return settle(() => {
      const { account, memberId } = this.joined(accountId);
      const it = this.changeable(item, "delete", accountId, memberId, itemId);
      // Nothing else is asked of whoever wrote it, or they could never take it back.
      if (it.memberId !== memberId && account.suspended) {
        // Nobody hears that there is a post which they can't read. Of a lesson they know it from Learn's own list.
        return refuse(item === "post" && !this.opens(itemId, accountId) ? "PRODUCER_NOT_FOUND" : "SAFETY_SUSPENDED");
      }
      if (it.deleted) return;
      if (item === "post") this.written.delete(itemId);
      it.deleted = true;
      this.note(it.teamId, `${item}_deleted`, memberId, { itemId });
    });
  }
  /** What this person may change or delete now. Anything else is as if it weren't there. */
  private changeable(item: Item, act: "change" | "delete", accountId: string, memberId: string, itemId: string) {
    const it = this.written.get(itemId), role = it ? this.placeOf(accountId, it.pageId)?.role ?? null : null;
    return it?.item === item && mayChange({ item, act, role, wroteIt: it.memberId === memberId, sameTeam: this.teamOf(it.pageId)?.claimId === it.teamId }) ? it : refuse("PRODUCER_NOT_FOUND");
  }
  async onWineTeam(memberId: string, wineId: string, since: string) {
    const standing = this.standingWine(wineId);
    const wines = [...this.wines.values()].filter((wine) => standing !== undefined && this.standingWine(wine.wineId) === standing);
    return this.places.some((place) => {
      const { pageId, state } = this.claimBy(place.teamId);
      return place.memberId === memberId && (place.until === null || place.until > since) && state !== "taken_away"
        && wines.some((wine) => this.belong(this.pages.get(pageId)!, wine));
    });
  }

  async claimWords(claimId: string) { return this.claimBy(claimId).statement; }

  /* ---------------------------------------------------------------- Who is who */

  protected micros(): number { return Math.max(this.clock() * 1000, this.last); }
  /** Later than every one before it, so that "newest first" is never a tie. */
  protected now(): string {
    this.last = Math.max(this.clock() * 1000, this.last + 1);
    return moment(this.last);
  }
  protected accountOf(memberId: string): string { return this.profiles.get(memberId)!.accountId; }
  protected profileOf(accountId: string): Profile | undefined {
    return [...this.profiles.values()].find((profile) => profile.accountId === accountId && !profile.closed);
  }
  protected joined(accountId: string | null): { account: Account; memberId: string } {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    const account = this.accounts.get(accountId) ?? refuse("PEOPLE_NOT_JOINED");
    if (account.disabled) return refuse("SETUP_ACTOR_DISABLED");
    return { account, memberId: (this.profileOf(accountId) ?? refuse("PEOPLE_NOT_JOINED")).memberId };
  }
  protected blocked(one: string, other: string): boolean { return this.blocks.has(`${one} ${other}`) || this.blocks.has(`${other} ${one}`); }
  protected person(memberId: string): Person {
    const { closed, accountId, handle, displayName } = this.profiles.get(memberId)!;
    const { disabled, consented, profileHidden } = this.accounts.get(accountId)!;
    if (closed || disabled) return { state: "former" };
    return consented && !profileHidden ? { state: "member", memberId, handle, displayName } : { state: "hidden", memberId };
  }
  /** What somebody wrote for the moderators. They judge a claim also while the profile of the claimant is hidden. */
  protected wordsShow(memberId: string): boolean {
    const { closed, accountId } = this.profiles.get(memberId)!, { disabled, consented } = this.accounts.get(accountId)!;
    return !closed && !disabled && consented;
  }

  protected claimBy(claimId: string): Claim { return this.claims.find((claim) => claim.claimId === claimId) ?? refuse("PRODUCER_GONE"); }
  protected teamOf(pageId: string): Claim | undefined { return this.claims.find((claim) => claim.pageId === pageId && claim.state === "accepted"); }
  protected placesOn(teamId: string): Place[] { return this.places.filter((place) => place.teamId === teamId && place.until === null); }
  protected teamsOf(accountId: string): Place[] {
    return this.places.filter((place) => place.until === null && this.accountOf(place.memberId) === accountId);
  }
  protected placeOf(accountId: string, pageId: string): Place | undefined {
    return this.teamsOf(accountId).find((place) => this.claimBy(place.teamId).pageId === pageId);
  }
  /** Is or ever was on a team of the page, or ever claimed it, under any member id. */
  protected isParty(accountId: string, pageId: string): boolean {
    return this.claims.some((claim) => claim.pageId === pageId
      && [claim, ...this.places.filter((place) => place.teamId === claim.claimId)].some(({ memberId }) => this.accountOf(memberId) === accountId));
  }
  /** The page, if this reader may open it. Somebody who is suspended reads a hidden page no more than anybody else. */
  protected pageFor(accountId: string | null, pageId: string): Page {
    const page = this.pages.get(pageId);
    return page && (page.hiddenFor === null || (accountId !== null && !this.accounts.get(accountId)?.suspended && this.placeOf(accountId, pageId))) ? page : refuse("PRODUCER_NOT_FOUND");
  }
  /** A wine page's producer can have an empty key, a page's name can't. So the two never meet by chance. */
  protected belong(page: Page, wine: Wine): boolean { return producerNameKey(wine.producer) === producerNameKey(page.name); }
  /** `wine_now`, for a hidden page too. */
  protected standingWine(wineId: string): Wine | undefined {
    const wine = this.wines.get(wineId);
    return wine?.into ? this.standingWine(wine.into) : wine;
  }

  /* ---------------------------------------------------------------- What is asked before anything is written */

  protected canActNow({ ageConfirmed, consented, suspended, disabled }: Account): boolean { return ageConfirmed && consented && !suspended && !disabled; }
  protected standing({ ageConfirmed, consented, suspended }: Account, underAllowance: boolean, switchedOn = this.switchedOn): void {
    const refusal = actRefusal({ signedIn: true, joined: true, ageConfirmed, consented, suspended, switchedOn, underAllowance });
    if (refusal) refuse(refusal as ProducerRefusalCode);
  }
  /** `assert_page_act`. What takes something back never asks for the switch. */
  protected acting(account: Account, pageId: string, act: PageAct, switchedOn = this.switchedOn) {
    const [page, place] = [this.pages.get(pageId), this.placeOf(account.id, pageId)];
    const refusal = pageActRefusal({ page: !page ? "missing" : page.hiddenFor ? "hidden" : "visible", switchedOn, role: place?.role ?? null, act });
    return refusal ? refuse(refusal) : { page: page!, team: this.teamOf(pageId)! };
  }
  protected note(teamId: string, act: HistoryAct, by: string | null, more: Partial<Pick<Row, "about" | "role" | "itemId">> = {}): void {
    this.rows.push({ id: crypto.randomUUID(), teamId, act, by, about: null, role: null, itemId: null, ...more, at: this.now() });
  }

  /* ---------------------------------------------------------------- What a team saved on its page */

  /** Writes what differs, and says whether anything did. */
  protected write(page: Page, words: Pick<Page, Part>, by: string): boolean {
    const saves = PARTS.filter((part) => page[part] !== words[part]).map((part) => ({ part, value: words[part], by }));
    page.saves = [...page.saves, ...saves];
    Object.assign(page, words);
    return saves.length > 0;
  }
  /** A photo that loses its last use is deleted. */
  protected setPhotos(page: Page, photos: Page["photos"]): boolean {
    const same = photos.length === page.photos.length
      && photos.every(({ mediaId, description }, i) => mediaId === page.photos[i].mediaId && description === page.photos[i].description);
    for (const { mediaId } of page.photos) if (!photos.some((photo) => photo.mediaId === mediaId)) this.photos.delete(mediaId);
    for (const { mediaId } of photos) this.photos.get(mediaId)!.usedOn = page.pageId;
    page.photos = photos;
    return !same;
  }
  /** All that one team saved goes, and what stood before it stands again. */
  protected takeBack(page: Page, teamId: string): void {
    const kept = page.saves.filter(({ by }) => by !== teamId);
    const newest = PARTS.map((part) => [part, kept.findLast((save) => save.part === part)!.value] as const);
    const words = newest.some(([part, value]) => page[part] !== value);
    Object.assign(page, Object.fromEntries(newest), { saves: kept });
    const photos = this.setPhotos(page, page.photos.filter(({ by }) => by !== teamId));
    if (words || photos) page.version += 1;
  }

  /* ---------------------------------------------------------------- What ends */

  protected settleClaim(claim: Claim, state: ClaimState): void { Object.assign(claim, { state, since: this.now() }); }
  protected endTeam(team: Claim, state: "ended" | "taken_away"): void {
    // The invitations on the page are this team's only while it runs the page.
    if (team.state === "accepted") this.invites = this.invites.filter((invite) => invite.pageId !== team.pageId);
    this.settleClaim(team, state);
    for (const place of this.placesOn(team.claimId)) place.until = team.since;
  }
  protected isOnlyManager({ role, teamId }: Place): boolean {
    return role === "manager" && this.placesOn(teamId).filter((one) => one.role === "manager").length === 1;
  }
  protected endInvitesBy({ memberId, teamId }: Place): void {
    this.invites = this.invites.filter((invite) => invite.by !== memberId || invite.pageId !== this.claimBy(teamId).pageId);
  }
  protected endPlace(place: Place, act: "left" | "removed", by: string): void {
    const last = this.isOnlyManager(place);
    this.note(place.teamId, act, by, act === "removed" ? { about: place.memberId } : {});
    place.until = this.now();
    this.endInvitesBy(place);
    if (last) this.endTeam(this.claimBy(place.teamId), "ended");
  }
}
