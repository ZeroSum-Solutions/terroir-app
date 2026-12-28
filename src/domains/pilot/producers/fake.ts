import { MEDIA_MAX_PER_ITEM } from "@/domains/pilot/media/port";
import { canContact, reviewRefusal } from "@/domains/pilot/safety/port";
import { byName, byTime, compare } from "./fake-lists";
import { HeldWorld, refuse, settle, type Account, type Claim, type Invite, type Page } from "./fake-world";
import {
  PAGES_PER_WINE, PRODUCER_HOURLY_ALLOWANCES, producerNameKey, producerQuerySchema, producerRequestSchema, producerSearchWords,
  TEAM_MAX, TEAMS_PER_PERSON, WAITING_CLAIMS_MAX,
  type ClaimState, type PageName, type ProducerCard, type ProducerCommand, type ProducerQuery, type ProducerRead, type ProducerRefusalCode,
  type ProducerResult, type ProducersPort,
} from "./port";

export type { ProducersWorld } from "./fake-world";

type Command<K extends ProducerCommand["kind"]> = Extract<ProducerCommand, { kind: K }>;
type Done = { pageId: string } & Partial<Pick<ProducerResult, "claimId" | "pageVersion" | "outcome">>;

const HOUR = 3_600_000_000;

/**
 * The producers port in memory, for screens and tests until its migration lands. It is not a permission boundary, and it
 * forgets everything when the process ends. `fake-world.ts` holds the invented people, pages and teams.
 */
export class FakeProducers extends HeldWorld {
  as(accountId: string | null): ProducersPort {
    return {
      run: (request) => settle(() => this.run(accountId, request)),
      read: <Q extends ProducerQuery>(query: Q) => settle(() => this.read(accountId, query) as ProducerRead<Q["view"]>),
    };
  }

  /* ---------------------------------------------------------------- Commands */

  private run(accountId: string | null, sent: unknown): ProducerResult {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    const { data: request } = producerRequestSchema.safeParse(sent);
    if (!request) return refuse("PRODUCER_REQUEST_INVALID");
    if (request.accountId !== accountId) return refuse("ACCOUNT_CHANGED");
    const { account, memberId } = this.joined(accountId);
    const { command, operationKey } = request;
    const asked = JSON.stringify(command);
    const earlier = account.answers.get(operationKey);
    if (earlier) return earlier.asked === asked ? { ...earlier.result, replayed: true } : refuse("PRODUCER_KEY_CONFLICT");
    const uses = account.uses.length;
    try {
      const done = this.carryOut(account, memberId, command);
      const result: ProducerResult = { version: 1, operationKey, replayed: false, kind: command.kind, claimId: null, pageVersion: null, outcome: "done", ...done };
      account.answers.set(operationKey, { asked, result });
      return result;
    } catch (error) {
      // What is refused writes nothing, not even that it was tried.
      account.uses.length = uses;
      throw error;
    }
  }

  private carryOut(account: Account, me: string, command: ProducerCommand): Done {
    switch (command.kind) {
      case "add_page": return this.addPage(account, command);
      case "claim": return this.claim(account, me, command);
      case "withdraw_claim":
        this.settleClaim(this.waiting(me).find(({ claimId, pageId }) => claimId === command.claimId && pageId === command.pageId) ?? refuse("PRODUCER_GONE"), "withdrawn");
        return { pageId: command.pageId, claimId: command.claimId };
      case "save_page": return this.savePage(account, me, command);
      case "invite": return this.invite(account, me, command);
      case "withdraw_invite": return this.withdrawInvite(account, me, command);
      case "answer_invite": return this.answerInvite(account, me, command);
      case "set_role": case "remove_member": return this.changeMember(account, me, command);
      case "leave": return this.leave(account, me, command);
      case "decide_claim": return this.decideClaim(account, command);
      case "end_team": return this.endTeamOf(account, command);
    }
  }

  /** `assert_can_act`. */
  private spend(account: Account, action: keyof typeof PRODUCER_HOURLY_ALLOWANCES): void {
    const at = this.micros();
    this.standing(account, account.uses.filter((use) => use.action === action && use.at > at - HOUR).length < PRODUCER_HOURLY_ALLOWANCES[action]);
    account.uses.push({ action, at });
  }
  private waiting(memberId: string): Claim[] { return this.claims.filter((claim) => claim.memberId === memberId && claim.state === "waiting"); }
  private inviteOf(memberId: string, pageId: string): Invite | undefined {
    return this.invites.find((invite) => invite.memberId === memberId && invite.pageId === pageId);
  }
  /** The invitation that a screen showed, and never a newer one. */
  private shownInvite(memberId: string, { pageId, inviteId }: { pageId: string; inviteId: string }): Invite {
    const invite = this.inviteOf(memberId, pageId);
    return invite?.inviteId === inviteId ? invite : refuse("PRODUCER_GONE");
  }

  private addPage(account: Account, { name, country }: Command<"add_page">): Done {
    this.spend(account, "producer_add");
    const key = producerNameKey(name);
    if ([...this.pages.values()].some((page) => page.hiddenFor === null && page.country === country && producerNameKey(page.name) === key)) return refuse("PRODUCER_EXISTS");
    const pageId = crypto.randomUUID();
    const saves = [{ part: "name", value: name, by: null }, { part: "region", value: null, by: null }, { part: "about", value: null, by: null }] satisfies Page["saves"];
    this.pages.set(pageId, { pageId, name, country, region: null, about: null, version: 1, hiddenFor: null, photos: [], saves });
    return { pageId };
  }

  private claim(account: Account, memberId: string, { pageId, statement }: Command<"claim">): Done {
    this.spend(account, "producer_claim");
    this.pageFor(account.id, pageId);
    if (this.teamOf(pageId)) return refuse("PRODUCER_CLAIMED");
    const waiting = this.waiting(memberId);
    const earlier = waiting.find((claim) => claim.pageId === pageId);
    if (earlier) return { pageId, claimId: earlier.claimId, outcome: "unchanged" };
    if (waiting.length >= WAITING_CLAIMS_MAX) return refuse("PRODUCER_FULL");
    const [claimId, at] = [crypto.randomUUID(), this.now()];
    this.claims.push({ claimId, pageId, memberId, statement, state: "waiting", at, decidedAt: null, note: null, since: at });
    return { pageId, claimId };
  }

  private savePage(account: Account, me: string, { pageId, placeId, expectedVersion, name, region, about, photos }: Command<"save_page">): Done {
    this.spend(account, "producer_edit");
    const { page, team } = this.acting(account, pageId, "edit");
    if (this.placeOf(account.id, pageId)!.placeId !== placeId || page.version !== expectedVersion) return refuse("PRODUCER_STALE");
    if (producerNameKey(name) !== producerNameKey(page.name)) return refuse("PRODUCER_REQUEST_INVALID");
    const moved = photos !== undefined && this.setPhotos(page, this.attached(account, page, photos, team.claimId));
    const wrote = this.write(page, { name, region, about }, team.claimId);
    if (!moved && !wrote) return { pageId, pageVersion: page.version, outcome: "unchanged" };
    page.version += 1;
    this.note(team.claimId, "page_saved", me);
    return { pageId, pageVersion: page.version };
  }

  /** What `attach_media` leaves on the page, without its rule for making room among photos that the person can't see. */
  private attached(account: Account, page: Page, { photos, shown }: NonNullable<Command<"save_page">["photos"]>, teamId: string): Page["photos"] {
    const added = photos.map(({ mediaId, description }) => {
      const [photo, earlier] = [this.photos.get(mediaId), page.photos.find((one) => one.mediaId === mediaId)];
      if (!earlier && (photo?.owner !== account.id || photo.usedOn !== null)) return refuse("MEDIA_NOT_FOUND");
      return earlier?.description === description ? earlier : { mediaId, description, by: teamId };
    });
    const kept = [...added, ...page.photos.filter(({ mediaId }) => !shown.includes(mediaId) && !photos.some((photo) => photo.mediaId === mediaId))];
    return kept.length > MEDIA_MAX_PER_ITEM ? refuse("MEDIA_ITEM_FULL") : kept;
  }

  private invite(account: Account, me: string, { pageId, memberId, role }: Command<"invite">): Done {
    this.spend(account, "producer_invite");
    const { team } = this.acting(account, pageId, "invite");
    const members = this.placesOn(team.claimId);
    if (members.some((place) => place.memberId === memberId)) return { pageId, outcome: "unchanged" };
    const profile = this.profiles.get(memberId) ?? refuse("PEOPLE_NOT_FOUND");
    const { id, consented, disabled, findable, profileHidden } = this.accounts.get(profile.accountId)!;
    const mayAsk = canContact({ same: id === account.id, blocked: this.blocked(account.id, id), bothMembers: !profile.closed && !disabled && consented });
    if (!findable || profileHidden || !mayAsk) return refuse("PEOPLE_NOT_FOUND");
    const earlier = this.inviteOf(memberId, pageId);
    if (earlier?.role === role && earlier.by === me) return { pageId, outcome: "unchanged" };
    const others = this.invites.filter((invite) => invite !== earlier);
    if (members.length + others.filter((invite) => invite.pageId === pageId).length >= TEAM_MAX) return refuse("PRODUCER_FULL");
    this.invites = [...others, { inviteId: crypto.randomUUID(), pageId, memberId, role, by: me, at: this.now() }];
    this.note(team.claimId, "invited", me, { about: memberId, role });
    return { pageId };
  }

  private withdrawInvite(account: Account, me: string, command: Command<"withdraw_invite">): Done {
    const { pageId, memberId } = command;
    const { team } = this.acting(account, pageId, "team", true);
    if (account.suspended) return refuse("SAFETY_SUSPENDED");
    const invite = this.shownInvite(memberId, command);
    this.invites = this.invites.filter((one) => one !== invite);
    this.note(team.claimId, "invite_withdrawn", me, { about: memberId, role: invite.role });
    return { pageId };
  }

  private answerInvite(account: Account, me: string, command: Command<"answer_invite">): Done {
    const { pageId, accept } = command;
    if (accept) this.spend(account, "producer_join");
    const invite = this.shownInvite(me, command);
    if (accept) {
      if (this.pages.get(pageId)!.hiddenFor) return refuse("PRODUCER_HIDDEN");
      if (this.teamsOf(account.id).length >= TEAMS_PER_PERSON) return refuse("PRODUCER_FULL");
      const teamId = this.teamOf(pageId)!.claimId;
      this.places.push({ placeId: crypto.randomUUID(), teamId, memberId: me, role: invite.role, since: this.now(), until: null });
      this.note(teamId, "joined", me, { role: invite.role });
    }
    this.invites = this.invites.filter((one) => one !== invite);
    return { pageId };
  }

  private changeMember(account: Account, me: string, command: Command<"set_role" | "remove_member">): Done {
    this.spend(account, "producer_edit");
    const { pageId, memberId } = command;
    const { team } = this.acting(account, pageId, "team");
    const place = this.placesOn(team.claimId).find((one) => one.memberId === memberId) ?? refuse("PEOPLE_NOT_FOUND");
    if (place.placeId !== command.placeId) return refuse("PRODUCER_STALE");
    if (command.kind === "remove_member") {
      if (memberId === me) return refuse("PRODUCER_SELF");
      this.endPlace(place, "removed", me);
      return { pageId };
    }
    if (place.role === command.role) return { pageId, outcome: "unchanged" };
    if (this.isOnlyManager(place)) return refuse("PRODUCER_LAST_MANAGER");
    place.role = command.role;
    if (command.role !== "manager") this.endInvitesBy(place);
    this.note(team.claimId, "role_changed", me, { about: memberId, role: command.role });
    return { pageId };
  }

  private leave(account: Account, me: string, { pageId, placeId, endTeam }: Command<"leave">): Done {
    const place = this.placeOf(account.id, pageId) ?? (this.pageFor(account.id, pageId), refuse("PRODUCER_NOT_ON_TEAM"));
    if (place.placeId !== placeId) return refuse("PRODUCER_STALE");
    if (this.isOnlyManager(place) && !endTeam) return refuse("PRODUCER_LAST_MANAGER");
    this.endPlace(place, "left", me);
    return { pageId };
  }

  /** What the desk asks. */
  private judge({ ageConfirmed, moderator, suspended }: Account): void {
    const refusal = reviewRefusal({ joined: true, ageConfirmed, moderator, suspended, reported: true, party: false });
    if (refusal) refuse(refusal as ProducerRefusalCode);
  }
  /** A party to the page gets the answer for a claim that isn't there. */
  private claimToJudge(account: Account, claimId: string, states: readonly ClaimState[]): Claim {
    this.judge(account);
    const claim = this.claimBy(claimId);
    return states.includes(claim.state) && !this.isParty(account.id, claim.pageId) ? claim : refuse("PRODUCER_GONE");
  }

  private decideClaim(account: Account, { claimId, accept, note, claimsSeen }: Command<"decide_claim">): Done {
    const claim = this.claimToJudge(account, claimId, ["waiting"]);
    const { pageId, memberId } = claim;
    if (accept) {
      const onPage = this.claims.filter((one) => one.pageId === pageId);
      if (onPage.length !== claimsSeen) return refuse("PRODUCER_STALE");
      if (this.pages.get(pageId)!.hiddenFor) return refuse("PRODUCER_HIDDEN");
      const claimant = this.accounts.get(this.accountOf(memberId))!;
      if (!this.canJoinTeam(claimant)) return refuse("PRODUCER_PERSON_UNAVAILABLE");
      for (const other of onPage) if (other !== claim && other.state === "waiting") this.settleClaim(other, "closed");
    }
    this.settleClaim(claim, accept ? "accepted" : "declined");
    Object.assign(claim, { note, decidedAt: claim.since });
    if (accept) {
      this.places.push({ placeId: crypto.randomUUID(), teamId: claimId, memberId, role: "manager", since: claim.since, until: null });
      this.note(claimId, "team_started", null, { about: memberId, role: "manager" });
    }
    return { pageId, claimId };
  }

  private endTeamOf(account: Account, { claimId, falseClaim, note }: Command<"end_team">): Done {
    const claim = this.claimToJudge(account, claimId, ["accepted", "ended", "taken_away"]);
    const done = { pageId: claim.pageId, claimId };
    if (claim.state === "taken_away" || (claim.state === "ended" && !falseClaim)) return { ...done, outcome: "unchanged" };
    this.endTeam(claim, falseClaim ? "taken_away" : "ended");
    claim.note = note;
    if (falseClaim) this.takeBack(this.pages.get(claim.pageId)!, claimId);
    return done;
  }

  /* ---------------------------------------------------------------- Reads */

  private canJoinTeam(account: Account): boolean { return this.canActNow(account) && this.teamsOf(account.id).length < TEAMS_PER_PERSON; }
  private card({ pageId, name, country, region }: Page): ProducerCard { return { pageId, name, country, region, claimed: this.teamOf(pageId) !== undefined }; }
  private named(pageId: string): PageName {
    const { name, hiddenFor } = this.pages.get(pageId)!;
    return hiddenFor ? { state: "hidden_page", pageId } : { state: "page", pageId, name };
  }

  private read(accountId: string | null, sent: unknown): ProducerRead<ProducerQuery["view"]> {
    const { data: query } = producerQuerySchema.safeParse(sent);
    if (!query) return refuse("PRODUCER_REQUEST_INVALID");
    // An account that is turned off reads what is for everyone as a visitor does. The other views refuse it themselves.
    const account = [...this.accounts.values()].find(({ id, disabled }) => id === accountId && !disabled);
    const me = account && this.profileOf(account.id)?.memberId;
    if (me && !account.ageConfirmed && !["mine", "my_claims", "my_invites"].includes(query.view)) return refuse("PEOPLE_AGE_NEEDED");
    switch (query.view) {
      case "directory": return this.directory(query);
      case "page": {
        const page = this.pageFor(account?.id ?? null, query.id);
        const photos = page.photos.filter(({ mediaId }) => this.accounts.get(this.photos.get(mediaId)!.owner)!.consented);
        return {
          page: { ...this.card(page), about: page.about, photos: photos.map(({ mediaId, description }) => ({ mediaId, description, width: 1200, height: 900 })), pageVersion: page.version },
          me: account && me ? {
            role: this.placeOf(account.id, query.id)?.role ?? null, placeId: this.placeOf(account.id, query.id)?.placeId ?? null, hiddenFor: page.hiddenFor,
            invitedAs: this.inviteOf(me, query.id)?.role ?? null, inviteId: this.inviteOf(me, query.id)?.inviteId ?? null,
            claimId: this.waiting(me).find((claim) => claim.pageId === query.id)?.claimId ?? null, iFollow: this.follows.has(`${me} ${query.id}`) ? "yes" : "no",
          } : null,
        };
      }
      case "wines": {
        const page = this.pageFor(null, query.id);
        const wines = [...this.wines.values()].filter((wine) => !wine.hidden && wine.into === null && this.belong(page, wine));
        return byName(wines.map(({ wineId, name }) => ({ name, id: wineId, row: { wineId, name } })), query.after);
      }
      case "of_wine": {
        const wine = this.standingWine(query.id);
        const pages = [...this.pages.values()].filter((page) => wine && !wine.hidden && page.hiddenFor === null && this.belong(page, wine)).map((page) => this.card(page));
        return { pages: pages.sort((one, other) => Number(other.claimed) - Number(one.claimed) || compare(one.pageId, other.pageId)).slice(0, PAGES_PER_WINE) };
      }
      case "mine": return this.mine(accountId);
      case "my_invites": {
        const { memberId } = this.joined(accountId);
        return byTime(this.invites.filter((invite) => invite.memberId === memberId).map(({ inviteId, pageId, role, by, at }) => (
          { at, id: inviteId, row: { inviteId, page: this.named(pageId), role, by: this.person(by), at } })), query.after, "highest");
      }
      case "my_claims": {
        const { memberId } = this.joined(accountId);
        return byTime(this.claims.filter((claim) => claim.memberId === memberId).map(({ claimId, pageId, statement, state, at, decidedAt }) => (
          { at, id: claimId, row: { claimId, page: this.named(pageId), statement, state, at, decidedAt } })), query.after, "highest");
      }
      case "team": return this.team(accountId, query.id);
      case "history": {
        const { place } = this.onTeam(accountId, query.id);
        return byTime(this.rows.filter((row) => row.teamId === place.teamId).map(({ id, act, by, about, role, itemId, at }) => (
          { at, id, row: { id, act, by: by === null ? { state: "moderator" as const } : this.person(by), about: about === null ? null : this.person(about), role, itemId, at } }
        )), query.after, "highest");
      }
      case "claims": return this.claimsToJudge(accountId, query);
    }
  }

  private directory({ name, after }: Extract<ProducerQuery, { view: "directory" }>): ProducerRead<"directory"> {
    const wanted = name === undefined ? null : producerNameKey(name).split(" ").filter(Boolean);
    const found = [...this.pages.values()].filter((page) => {
      const starts = producerSearchWords(page.name);
      return page.hiddenFor === null && (wanted === null || (wanted.length > 0 && wanted.every((word) => starts.some((start) => start.startsWith(word)))));
    });
    return byName(found.map((page) => ({ name: producerNameKey(page.name), id: page.pageId, row: this.card(page) })), after);
  }

  private mine(accountId: string | null): ProducerRead<"mine"> {
    const { account } = this.joined(accountId);
    const teams = this.teamsOf(account.id).map((place) => {
      const { pageId, name, hiddenFor } = this.pages.get(this.claimBy(place.teamId).pageId)!;
      return { pageId, placeId: place.placeId, name, role: place.role, since: place.since, hiddenFor, onlyManager: this.isOnlyManager(place) };
    });
    return { teams: teams.sort((one, other) => compare(producerNameKey(one.name), producerNameKey(other.name)) || compare(one.pageId, other.pageId)) };
  }

  private onTeam(accountId: string | null, pageId: string) {
    const { account, memberId } = this.joined(accountId);
    if (account.suspended) return refuse("SAFETY_SUSPENDED");
    const page = this.pageFor(account.id, pageId);
    return { page, me: memberId, place: this.placeOf(account.id, pageId) ?? refuse("PRODUCER_NOT_ON_TEAM") };
  }

  private team(accountId: string | null, pageId: string): ProducerRead<"team"> {
    const { page, me, place } = this.onTeam(accountId, pageId);
    const members = this.placesOn(place.teamId).sort((one, other) => compare(one.role, other.role) || compare(one.since, other.since));
    const invites = this.invites.filter((invite) => invite.pageId === pageId).sort((one, other) => compare(other.at, one.at));
    return {
      page: this.card(page), hiddenFor: page.hiddenFor, role: place.role,
      members: members.map(({ memberId, placeId, role, since }) => ({ memberId, placeId, person: this.person(memberId), isMe: memberId === me, role, since })),
      invites: invites.map(({ memberId, inviteId, role, at }) => ({ memberId, inviteId, person: this.person(memberId), role, at })),
    };
  }

  private claimsToJudge(accountId: string | null, { state, pageId, after }: Extract<ProducerQuery, { view: "claims" }>): ProducerRead<"claims"> {
    const { account } = this.joined(accountId);
    this.judge(account);
    const states: readonly ClaimState[] = state === "past" ? ["declined", "ended", "taken_away"] : [state];
    const claims = this.claims.filter((claim) => states.includes(claim.state) && (pageId === undefined || claim.pageId === pageId) && !this.isParty(account.id, claim.pageId));
    return byTime(claims.map((claim) => {
      const { claimId, memberId, statement, note, at, decidedAt } = claim;
      const [page, person, onPage] = [this.pages.get(claim.pageId)!, this.person(memberId), this.claims.filter((one) => one.pageId === claim.pageId)];
      const [places, theirs] = [this.placesOn(claimId), this.claims.filter((one) => one !== claim && this.accountOf(one.memberId) === this.accountOf(memberId))];
      const team = claim.state !== "accepted" ? null : {
        claimantRole: places.find((place) => place.memberId === memberId)?.role ?? null,
        managed: places.some((place) => place.role === "manager" && this.canActNow(this.accounts.get(this.accountOf(place.memberId))!)),
      };
      return {
        at: state === "waiting" ? at : claim.since, id: claimId,
        row: {
          claimId, page: this.card(page), hidden: page.hiddenFor !== null, person, state: claim.state, at, decidedAt, team, note, statement: this.wordsShow(memberId) ? statement : null,
          eligible: this.canJoinTeam(this.accounts.get(this.accountOf(memberId))!), refusedBefore: theirs.filter((one) => one.state === "declined" || one.state === "taken_away").length,
          claimsMade: onPage.length, othersWaiting: onPage.filter((one) => one !== claim && one.state === "waiting").length,
        },
      };
    }), after, state === "waiting" ? "lowest" : "highest");
  }
}
