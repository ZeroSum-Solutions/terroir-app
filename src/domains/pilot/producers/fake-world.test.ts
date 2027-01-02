import { describe, expect, it } from "vitest";

import { FakeProducers, type ProducersWorld } from "./fake";
import {
  PRODUCER_HOURLY_ALLOWANCES, PRODUCER_NAME_MAX, PRODUCER_PAGE_LIMIT, producerNameKey, TEAM_MAX, TEAMS_PER_PERSON, WAITING_CLAIMS_MAX,
  type ProducerQuery, type ProducerRequest, type ProducerRole,
} from "./port";
import { hands, nobody, refused, stage, type Hands, type Said } from "./fake-stage";

/** Standing, what the page says, who acted, wines, lists and requests. The adapter runs the same rules on the local database. */
function readingRules(createWorld: () => ProducersWorld | Promise<ProducersWorld>) {
  const { world, visitor, own, member, add, claim, decide, endTeam, joinTeam, withTeam, page, save, photo, team, acts, invite, post } = stage(createWorld);

  describe("standing", () => {
    it.each([
      ["PEOPLE_AGE_NEEDED", { ageConfirmed: false }], ["PEOPLE_CONSENT_NEEDED", { consented: false }], ["SAFETY_SUSPENDED", { suspended: true }], ["SAFETY_NOT_OPEN", null],
    ] as const)("refuses whatever adds or changes with %s, and never what takes back", async (code, standing) => {
      const { mia, will, pageId } = await withTeam();
      const ana = await member("ana");
      const [other, third] = [await add(ana, "Other"), await add(ana, "Third")];
      const make = (who: Hands, role: ProducerRole) => mia.run({ kind: "set_role", pageId, memberId: who.memberId, role });
      await make(will, "manager");
      await claim(will, other);
      await will.run({ kind: "invite", pageId, memberId: ana.memberId, role: "writer" });
      const { mia: boss, pageId: second } = await withTeam("Second");
      await boss.run({ kind: "invite", pageId: second, memberId: will.memberId, role: "writer" });
      const unsaid = await will.shown({ kind: "withdraw_invite", pageId, memberId: ana.memberId });
      if (standing) await world().setStanding(will.accountId, standing);
      else await world().setSwitch(false);
      const commands: Said[] = [
        { kind: "add_page", name: own("New"), country: "FR" }, { kind: "claim", pageId: third, statement: "Mine." },
        { kind: "save_page", pageId, expectedVersion: 1, name: own("Estate"), region: null, about: null }, { kind: "invite", pageId, memberId: boss.memberId, role: "writer" },
        { kind: "set_role", pageId, memberId: mia.memberId, role: "writer" }, { kind: "remove_member", pageId, memberId: mia.memberId },
        { kind: "answer_invite", pageId: second, accept: true },
      ];
      for (const command of commands) await refused(will.run(command), code);
      await refused(post(will, pageId), code);
      expect((await will.read({ view: "mine" })).teams).toMatchObject([{ pageId }]);
      expect((await will.read({ view: "my_claims" })).rows).toMatchObject([{ state: "waiting" }]);
      // Its answer names the page's version and it writes in the page's history, so a suspended manager can't take back an invitation either.
      if (code === "SAFETY_SUSPENDED") await refused(will.run(unsaid), code);
      else await will.run(unsaid);
      await will.run({ kind: "answer_invite", pageId: second, accept: false });
      await will.run({ kind: "withdraw_claim", pageId: other });
      await will.run({ kind: "leave", pageId, endTeam: false });
      expect(await will.read({ view: "mine" })).toEqual({ teams: [] });
    });

    it("is asked before anything about the page", async () => {
      const ana = await member("ana");
      const { pageId } = await withTeam();
      await world().setStanding(ana.accountId, { suspended: true });
      const commands: Said[] = [
        { kind: "claim", pageId: nobody, statement: "Mine." }, { kind: "save_page", pageId, expectedVersion: 1, name: own("Estate"), region: null, about: null },
        { kind: "invite", pageId, memberId: nobody, role: "writer" }, { kind: "set_role", pageId, memberId: nobody, role: "writer" }, { kind: "answer_invite", pageId, accept: true },
      ];
      for (const command of commands) await refused(ana.run(command), "SAFETY_SUSPENDED");
    });

    it("needs a current age answer from a member to read pages, not from a visitor", async () => {
      const { mia, pageId } = await withTeam();
      await world().setStanding(mia.accountId, { ageConfirmed: false });
      const queries: ProducerQuery[] = [
        { view: "directory" }, { view: "page", id: pageId }, { view: "wines", id: pageId }, { view: "of_wine", id: nobody }, { view: "team", id: pageId }, { view: "history", id: pageId },
      ];
      for (const query of queries) await refused(mia.read(query), "PEOPLE_AGE_NEEDED");
      expect((await page(visitor(), pageId)).me).toBeNull();
    });

    it("lets nobody act or see what is theirs alone without a profile", async () => {
      const { pageId } = await withTeam();
      const stranger = hands(world(), { accountId: crypto.randomUUID(), memberId: nobody });
      const own: ProducerQuery[] = [{ view: "mine" }, { view: "my_invites" }, { view: "my_claims" }, { view: "team", id: pageId }, { view: "history", id: pageId }, { view: "claims", state: "waiting" }];
      for (const query of own) {
        await refused(visitor().read(query), "SETUP_AUTH_REQUIRED");
        await refused(stranger.read(query), "PEOPLE_NOT_JOINED");
      }
      expect((await page(stranger, pageId)).me).toBeNull();
      await refused(claim(stranger, pageId), "PEOPLE_NOT_JOINED");
      await refused(claim(visitor(), pageId), "SETUP_AUTH_REQUIRED");
      const off = await member("off");
      await world().setStanding(off.accountId, { disabled: true, ageConfirmed: false });
      await refused(claim(off, pageId), "SETUP_ACTOR_DISABLED");
      for (const query of own) await refused(off.read(query), "SETUP_ACTOR_DISABLED");
      // What is for everyone, an account that is turned off reads as a visitor does.
      for (const query of [{ view: "page", id: pageId }, { view: "wines", id: pageId }, { view: "of_wine", id: nobody }] as const) {
        expect(await off.read(query)).toEqual(await visitor().read(query));
      }
    });
  });

  describe("the page's own words and photos", () => {
    it("are saved over the version that was opened, and the name keeps meaning the same producer", async () => {
      const { mia, pageId } = await withTeam();
      expect(await save(mia, pageId, { name: own("ESTATE"), region: "Priorat", about: "One.\nTwo." })).toMatchObject({ pageVersion: 2, claimId: null });
      expect(await page(visitor(), pageId)).toMatchObject({ page: { name: own("ESTATE"), region: "Priorat", about: "One.\nTwo." } });
      await refused(save(mia, pageId, { expectedVersion: 1, about: "Late." }), "PRODUCER_STALE");
      await refused(save(mia, pageId, { name: own("Estate of Another") }), "PRODUCER_REQUEST_INVALID");
      // Nothing differs: no new version and no row in the history.
      const before = await acts(mia, pageId);
      expect(await save(mia, pageId)).toMatchObject({ pageVersion: 2, outcome: "unchanged" });
      await refused(save(mia, pageId, { expectedVersion: 1 }), "PRODUCER_STALE");
      expect(await acts(mia, pageId)).toEqual(before);
      expect(await save(mia, pageId, { region: null, about: null })).toMatchObject({ pageVersion: 3, outcome: "done" });
      expect(await page(visitor(), pageId)).toMatchObject({ page: { region: null, about: null } });
    });

    it("take a photo of the manager's own that nothing else uses, so no photo tells who is on the team", async () => {
      const { mia, will, pageId } = await withTeam();
      const upload = (who: Hands, used?: boolean) => world().addPhoto(who.accountId, used);
      const [mine, onMyPost, theirs] = [await upload(mia), await upload(mia, true), await upload(will)];
      const put = (by: Hands, to: string, ids: string[], shown: string[] = []) =>
        save(by, to, { photos: { photos: ids.map((mediaId) => ({ mediaId, description: "The cellar" })), shown } });
      for (const mediaId of [onMyPost, theirs, nobody]) await refused(put(mia, pageId, [mediaId]), "MEDIA_NOT_FOUND");
      await put(mia, pageId, [mine]);
      expect((await page(visitor(), pageId)).page.photos).toMatchObject([{ mediaId: mine, description: "The cellar" }]);
      const other = await add(mia, "Other");
      await decide(await claim(mia, other));
      await refused(put(mia, other, [mine]), "MEDIA_NOT_FOUND");
      // One that is on the page already may stay or move, whoever added it, and one that wasn't shown is never lost.
      await mia.run({ kind: "set_role", pageId, memberId: will.memberId, role: "manager" });
      await put(will, pageId, [theirs, mine], [mine]);
      expect(await put(will, pageId, [theirs, mine], [theirs, mine])).toMatchObject({ outcome: "unchanged" });
      expect(await put(will, pageId, [mine, theirs], [theirs, mine])).toMatchObject({ outcome: "done" });
      await put(will, pageId, [theirs, mine], [theirs, mine]);
      await world().setStanding(mia.accountId, { consented: false });
      expect((await page(will, pageId)).page.photos).toMatchObject([{ mediaId: theirs }]);
      await put(will, pageId, [theirs], [theirs]);
      await world().setStanding(mia.accountId, { consented: true });
      expect((await page(will, pageId)).page.photos).toMatchObject([{ mediaId: theirs }, { mediaId: mine }]);
      await save(will, pageId, { about: "Without a word about photos." });
      expect((await page(will, pageId)).page.photos).toHaveLength(2);
      await put(will, pageId, [], [theirs, mine]);
      expect((await page(will, pageId)).page.photos).toEqual([]);
      await refused(put(will, pageId, [theirs]), "MEDIA_NOT_FOUND");
    });

    it("lose a photo for good with its uploader's account, not when they only close their profile", async () => {
      const { mia, will, pageId } = await withTeam();
      await mia.run({ kind: "set_role", pageId, memberId: will.memberId, role: "manager" });
      await save(mia, pageId, { photos: { photos: [await photo(mia)], shown: [] } });
      await world().closeProfile(mia.accountId);
      expect((await page(visitor(), pageId)).page.photos).toHaveLength(1);
      const ana = await member("ana");
      await joinTeam(will, pageId, ana, "manager");
      const unused = await photo(will);
      await save(will, pageId, { photos: { photos: [await photo(will)], shown: [] } });
      const before = await page(ana, pageId);
      expect(before.page.photos).toHaveLength(2);
      await world().closeProfile(will.accountId, true);
      // The version stays, as it does when somebody deletes one photo.
      expect(await page(ana, pageId)).toMatchObject({ page: { photos: [{ mediaId: before.page.photos[1].mediaId }], pageVersion: before.page.pageVersion } });
      expect((await page(ana, pageId)).page.photos).toHaveLength(1);
      await refused(save(ana, pageId, { photos: { photos: [unused], shown: [] } }), "MEDIA_NOT_FOUND");
    });

    it("take no photo that its uploader deleted before it was on a page", async () => {
      const { mia, pageId } = await withTeam();
      const gone = await photo(mia);
      await world().deletePhoto(gone.mediaId);
      await refused(save(mia, pageId, { photos: { photos: [gone], shown: [] } }), "MEDIA_NOT_FOUND");
    });

    it("hold ten photos", async () => {
      const { mia, pageId } = await withTeam();
      const ids = await Promise.all(Array.from({ length: 11 }, () => world().addPhoto(mia.accountId)));
      const put = (some: string[], shown: string[]) => save(mia, pageId, { photos: { photos: some.map((mediaId) => ({ mediaId, description: null })), shown } });
      await put(ids.slice(0, 10), []);
      await refused(put(ids.slice(10), []), "MEDIA_ITEM_FULL");
      // It looks for the photos first. One that is listed is counted once, also when the form didn't say that it was shown.
      await refused(put([ids[10], nobody], []), "MEDIA_NOT_FOUND");
      expect(await put(ids.slice(0, 10).toReversed(), [])).toMatchObject({ pageVersion: 3 });
      await put(ids.slice(0, 10), []);
      expect(await page(mia, pageId)).toMatchObject({ page: { pageVersion: 4, photos: ids.slice(0, 10).map((mediaId) => ({ mediaId })) } });
      await put(ids.slice(10), ids.slice(0, 10));
      expect((await page(mia, pageId)).page.photos).toHaveLength(1);
    });

    /** Two managers with a photo each on the page: first Mia's, then Will's. */
    async function withTwoPhotos() {
      const { mia, will, pageId } = await withTeam();
      await mia.run({ kind: "set_role", pageId, memberId: will.memberId, role: "manager" });
      const [gate, cellar] = [await photo(mia, "The gate"), await photo(will, "The cellar")];
      await save(mia, pageId, { photos: { photos: [gate], shown: [] } });
      await save(will, pageId, { photos: { photos: [gate, cellar], shown: [gate.mediaId] } });
      return { mia, will, pageId, gate, cellar, photos: async (by: Hands) => (await page(by, pageId)).page.photos.map(({ mediaId }) => mediaId) };
    }

    it("give their version to who can save them alone, because it tells a photo that the team took off from one that went with a person", async () => {
      const { mia, will, pageId, gate, cellar, photos } = await withTwoPhotos();
      const versions = async () => Promise.all([mia, will, await member("reader"), visitor()].map(async (by) => (await page(by, pageId)).page.pageVersion));
      await mia.run({ kind: "set_role", pageId, memberId: will.memberId, role: "writer" });
      expect(await versions()).toEqual([3, null, null, null]);
      // A manager gets it also while something keeps them from saving.
      for (const standing of [{ suspended: true }, { suspended: false, consented: false }, { consented: true }]) {
        await world().setStanding(mia.accountId, standing);
        expect((await page(mia, pageId)).page.pageVersion, JSON.stringify(standing)).toBe(3);
      }
      await world().deletePhoto(cellar.mediaId);
      expect([await photos(visitor()), await versions()]).toEqual([[gate.mediaId], [3, null, null, null]]);
      // A form that still lists it can't bring it back.
      await refused(save(mia, pageId, { photos: { photos: [gate, cellar], shown: [gate.mediaId, cellar.mediaId] } }), "MEDIA_NOT_FOUND");
    });

    it("say nothing of a photo that its uploader alone still sees, also to a manager who saves the same form twice", async () => {
      const { mia, will, pageId, gate, cellar, photos } = await withTwoPhotos();
      await world().setStanding(mia.accountId, { consented: false });
      expect([await photos(mia), await photos(will), await photos(visitor())]).toEqual([[gate.mediaId, cellar.mediaId], [cellar.mediaId], [cellar.mediaId]]);
      const before = await acts(will, pageId);
      const same = { photos: { photos: [cellar], shown: [cellar.mediaId] } };
      for (const outcome of ["unchanged", "unchanged"]) expect(await save(will, pageId, same)).toMatchObject({ outcome, pageVersion: 3 });
      // With other words it is a save, and the photo that Will doesn't see stays where it was.
      expect(await save(will, pageId, { about: "Our words.", ...same })).toMatchObject({ outcome: "done", pageVersion: 4 });
      expect([(await acts(will, pageId)).length - before.length, await photos(mia)]).toEqual([1, [gate.mediaId, cellar.mediaId]]);
      // A form from before lists what the page holds and not what Will sees, so it is a save.
      const old = { photos: { photos: [gate, cellar], shown: [gate.mediaId, cellar.mediaId] } };
      expect(await save(will, pageId, { about: "Our words.", ...old })).toMatchObject({ outcome: "done", pageVersion: 5 });
      expect(await photos(mia)).toEqual([gate.mediaId, cellar.mediaId]);
      // And one that is older than the page is told so first, whatever became of its photos.
      await world().deletePhoto(gate.mediaId);
      await refused(save(will, pageId, { expectedVersion: 4, ...old }), "PRODUCER_STALE");
    });

    it.each(["hidden", "deleted"])("let go of a photo that the manager took away, with the same answer when it was %s meanwhile", async (how) => {
      const { mia, will, pageId, gate, cellar, photos } = await withTwoPhotos();
      await (how === "deleted" ? world().deletePhoto(gate.mediaId) : world().setStanding(mia.accountId, { consented: false }));
      const withoutGate = { photos: { photos: [cellar], shown: [gate.mediaId, cellar.mediaId] } };
      expect(await save(will, pageId, withoutGate)).toMatchObject({ outcome: "done", pageVersion: 4 });
      await world().setStanding(mia.accountId, { consented: true });
      expect([await photos(visitor()), await photos(mia)]).toEqual([[cellar.mediaId], [cellar.mediaId]]);
    });

    it("show a photo without its uploader's consent to them alone, and not once they closed their profile or the account is off", async () => {
      const { mia, will, gate, cellar, photos } = await withTwoPhotos();
      // Nothing but the consent hides it.
      for (const standing of [{ suspended: true }, { suspended: false, disabled: true }, { disabled: false }]) {
        await world().setStanding(mia.accountId, standing);
        expect(await photos(visitor()), JSON.stringify(standing)).toEqual([gate.mediaId, cellar.mediaId]);
      }
      await world().setStanding(mia.accountId, { consented: false });
      expect(await photos(mia)).toEqual([gate.mediaId, cellar.mediaId]);
      await world().setStanding(mia.accountId, { disabled: true });
      expect(await photos(mia)).toEqual([cellar.mediaId]);
      await world().setStanding(mia.accountId, { disabled: false });
      await world().closeProfile(mia.accountId);
      expect([await photos(mia), await photos(will)]).toEqual([[cellar.mediaId], [cellar.mediaId]]);
    });

    it("make room by letting go of the last ones that the manager can't see, and never of one that they can", async () => {
      const { mia, will, pageId, photos } = await withTwoPhotos();
      const many = (who: Hands, count: number) => Promise.all(Array.from({ length: count }, () => photo(who)));
      const ids = (some: { mediaId: string }[]) => some.map(({ mediaId }) => mediaId);
      const [mias, wills] = [await many(mia, 7), await many(will, 8)];
      await save(mia, pageId, { photos: { photos: mias, shown: await photos(mia) } });
      await refused(save(will, pageId, { photos: { photos: wills, shown: [] } }), "MEDIA_ITEM_FULL");
      await world().setStanding(mia.accountId, { consented: false });
      await save(will, pageId, { photos: { photos: wills, shown: [] } });
      await world().setStanding(mia.accountId, { consented: true });
      expect(await photos(visitor())).toEqual(ids([...wills, ...mias.slice(0, 2)]));
      // One that they can see and didn't list is no room that was made, wherever it stands.
      await save(mia, pageId, { photos: { photos: mias.slice(0, 2), shown: await photos(mia) } });
      const late = await photo(will);
      await save(will, pageId, { photos: { photos: [...mias.slice(0, 2), late], shown: await photos(mia) } });
      await world().setStanding(mia.accountId, { consented: false });
      const more = await many(will, 8);
      await save(will, pageId, { photos: { photos: more, shown: [] } });
      await world().setStanding(mia.accountId, { consented: true });
      expect(await photos(visitor())).toEqual(ids([...more, mias[0], late]));
    });
  });

  describe("who acted", () => {
    it("is known to the team for every act, with the person it was done to", async () => {
      const { mia, will, pageId } = await withTeam();
      await save(mia, pageId, { about: "Words." });
      const written = await post(will, pageId);
      await mia.run({ kind: "set_role", pageId, memberId: will.memberId, role: "manager" });
      await will.run({ kind: "remove_member", pageId, memberId: mia.memberId });
      const by = ({ memberId }: Hands) => ({ state: "member", memberId });
      expect((await will.read({ view: "history", id: pageId })).rows.reverse()).toMatchObject([
        { act: "team_started", by: { state: "moderator" }, about: by(mia), role: "manager" }, { act: "invited", by: by(mia), about: by(will), role: "writer" },
        { act: "joined", by: by(will), about: null, role: "writer" }, { act: "page_saved", by: by(mia), about: null, role: null, itemId: null },
        { act: "post_written", by: by(will), itemId: written }, { act: "role_changed", by: by(mia), about: by(will), role: "manager" },
        { act: "removed", by: by(will), about: by(mia) },
      ]);
    });

    it("is known for a post that is deleted too: by its writer also while they are suspended, by another manager only while they aren't", async () => {
      const { mia, will, pageId } = await withTeam();
      const gone = { ok: false, refusal: "PRODUCER_NOT_FOUND" }, done = { ok: true };
      const [first, second, managers] = [await post(will, pageId), await post(will, pageId), await post(mia, pageId)];
      const drop = (who: Hands, postId: string) => world().deletePost(who.accountId, postId);
      expect([await drop(await member("stranger"), first), await drop(will, managers)]).toEqual([gone, gone]);
      for (const { accountId } of [mia, will]) await world().setStanding(accountId, { suspended: true });
      expect(await drop(mia, first)).toEqual({ ok: false, refusal: "SAFETY_SUSPENDED" });
      // They read a hidden page no more than anybody else, so they don't hear that the post is there.
      await world().setHidden(pageId, true);
      expect(await drop(mia, first)).toEqual(gone);
      await world().setHidden(pageId, false);
      expect([await world().postShows(first), await drop(will, first), await drop(mia, managers)]).toMatchObject([true, done, done]);
      for (const { accountId } of [mia, will]) await world().setStanding(accountId, { suspended: false });
      expect([await drop(mia, second), await drop(mia, second), await world().postShows(second)]).toMatchObject([done, gone, false]);
      const by = ({ memberId }: Hands) => ({ state: "member", memberId });
      expect((await mia.read({ view: "history", id: pageId })).rows.slice(0, 3)).toMatchObject([
        { act: "post_deleted", by: by(mia), about: null, itemId: second }, { act: "post_deleted", by: by(mia), itemId: managers }, { act: "post_deleted", by: by(will), itemId: first },
      ]);
    });

    describe("for a lesson", () => {
      const gone = { ok: false, refusal: "PRODUCER_NOT_FOUND" }, done = { ok: true }, suspended = { ok: false, refusal: "SAFETY_SUSPENDED" };
      const teach = async (who: Hands, pageId: string) => {
        const lesson = await world().writeLesson(who.accountId, pageId);
        return lesson.ok ? lesson.value : lesson.refusal;
      };
      const change = (who: Hands, id: string) => world().changeLesson(who.accountId, id), drop = (who: Hands, id: string) => world().deleteLesson(who.accountId, id);
      const by = ({ memberId }: Hands) => ({ state: "member", memberId });

      it("is known to the team, and its writer and every manager change and delete it", async () => {
        const { mia, will, pageId } = await withTeam();
        const [wills, mias] = [await teach(will, pageId), await teach(mia, pageId)];
        for (const not of [change(await member("stranger"), wills), change(will, mias), drop(will, mias), world().deletePost(will.accountId, wills)]) expect(await not).toEqual(gone);
        expect([await change(will, wills), await change(mia, wills), await drop(mia, wills), await drop(mia, mias)]).toMatchObject([done, done, done, done]);
        // The row of a removed lesson stays. So removing it again is no news, and nobody can change it any more.
        expect([await drop(mia, wills), await drop(will, wills), await change(mia, wills)]).toMatchObject([done, done, gone]);
        expect((await will.read({ view: "history", id: pageId })).rows.slice(0, 7)).toMatchObject([
          { act: "lesson_deleted", by: by(mia), itemId: mias }, { act: "lesson_deleted", by: by(mia), itemId: wills },
          { act: "lesson_changed", by: by(mia), itemId: wills }, { act: "lesson_changed", by: by(will), itemId: wills },
          { act: "lesson_written", by: by(mia), itemId: mias }, { act: "lesson_written", by: by(will), about: null, itemId: wills }, { act: "joined" },
        ]);
      });

      it("asks for the page, the switch and the person to write or to change one, and only for a suspension to remove a colleague's", async () => {
        const { mia, will, pageId } = await withTeam();
        const [wills, mias] = [await teach(will, pageId), await teach(mia, pageId)];
        const refused = async (why: string) => expect([await teach(will, pageId), await change(will, wills)]).toEqual([why, { ok: false, refusal: why }]);
        for (const { accountId } of [mia, will]) await world().setStanding(accountId, { suspended: true });
        await refused("SAFETY_SUSPENDED");
        await world().setSwitch(false);
        await refused("SAFETY_NOT_OPEN");
        await world().setHidden(pageId, true);
        await refused("PRODUCER_HIDDEN");
        // Learn's own list still tells a manager of it, so it is said why they can't.
        expect([await drop(mia, wills), await drop(mia, mias), await drop(will, wills), await drop(mia, wills)]).toMatchObject([suspended, done, done, suspended]);
        await world().setSwitch(true);
      });

      it("is over with its team, also for somebody who leads the next one", async () => {
        const { will, pageId, claimId } = await withTeam();
        const [lesson, posted] = [await teach(will, pageId), await post(will, pageId)];
        await endTeam(claimId, false);
        await decide(await claim(will, pageId));
        expect([await change(will, lesson), await drop(will, lesson), await world().deletePost(will.accountId, posted)]).toEqual([gone, gone, gone]);
        expect(await acts(will, pageId)).toEqual(["team_started"]);
      });
    });

    it("is never told to anybody else, and not to the next team", async () => {
      const { mia, will, pageId, claimId } = await withTeam();
      await save(mia, pageId, { about: "Words." });
      await post(will, pageId);
      const wineId = await world().addWine(own("Estate"), "Red");
      const stranger = await member("stranger");
      const tells = async (who: Hands) => {
        const answers = await Promise.all([
          page(who, pageId), who.read({ view: "directory", name: own("estate") }), who.read({ view: "wines", id: pageId }), who.read({ view: "of_wine", id: wineId }),
        ]);
        return [mia, will].some(({ accountId, memberId }) => [accountId, memberId].some((one) => JSON.stringify(answers).includes(one)));
      };
      expect([await tells(visitor()), await tells(stranger), await tells(will)]).toEqual([false, false, false]);
      await endTeam(claimId, false);
      const next = await member("next");
      await decide(await claim(next, pageId));
      expect(await acts(next, pageId)).toEqual(["team_started"]);
      expect(await team(next, pageId)).toEqual([[next.memberId, "manager"]]);
      expect(JSON.stringify(await next.read({ view: "history", id: pageId }))).not.toContain(mia.memberId);
      expect((await next.read({ view: "my_claims" })).rows).toHaveLength(1);
    });
  });

  describe("following a page", () => {
    const refusal = (code: string) => ({ ok: false, refusal: code });
    const done = { ok: true }, follows = async (who: Hands, pageId: string) => (await page(who, pageId)).me?.iFollow;
    const write = async (who: Hands, pageId: string, size: "everyone" | "members" | "followers") => {
      const answer = await world().writePost(who.accountId, pageId, size);
      if (!answer.ok) throw new Error(answer.refusal);
      return answer.value;
    };

    it("is the reader's own, and nobody else is told, nor the team", async () => {
      const { mia, will, pageId } = await withTeam();
      const [fay, ana] = [await member("fay"), await member("ana")];
      const before = [await page(mia, pageId), await team(mia, pageId), await acts(mia, pageId), await page(visitor(), pageId)];
      expect([await world().follow(fay.accountId, pageId), await world().follow(fay.accountId, pageId)]).toMatchObject([done, done]);
      expect([await follows(fay, pageId), await follows(ana, pageId), await follows(will, pageId)]).toEqual(["yes", "no", "no"]);
      expect([await page(mia, pageId), await team(mia, pageId), await acts(mia, pageId), await page(visitor(), pageId)]).toEqual(before);
      expect([await world().unfollow(fay.accountId, pageId), await follows(fay, pageId)]).toMatchObject([done, "no"]);
    });

    it("begins only on a page that opens, for somebody who may act, and ends whatever stands in the way", async () => {
      const { mia, pageId } = await withTeam();
      const fay = await member("fay");
      const ways = [
        [{ ageConfirmed: false }, "PEOPLE_AGE_NEEDED"], [{ consented: false }, "PEOPLE_CONSENT_NEEDED"], [{ suspended: true }, "SAFETY_SUSPENDED"],
      ] as const;
      for (const [standing, code] of ways) {
        expect(await world().follow(fay.accountId, pageId)).toMatchObject(done);
        await world().setStanding(fay.accountId, standing);
        expect([await world().unfollow(fay.accountId, pageId), await world().follow(fay.accountId, pageId)]).toMatchObject([done, refusal(code)]);
        await world().setStanding(fay.accountId, { ageConfirmed: true, consented: true, suspended: false });
        expect(await follows(fay, pageId)).toBe("no");
      }
      await world().setStanding(fay.accountId, { disabled: true });
      expect([await world().follow(fay.accountId, pageId), await world().unfollow(fay.accountId, pageId)]).toEqual([refusal("SETUP_ACTOR_DISABLED"), refusal("SETUP_ACTOR_DISABLED")]);
      await world().setStanding(fay.accountId, { disabled: false, suspended: true });
      await world().setHidden(pageId, true);
      // What a person may do comes first, so this doesn't tell what became of the page.
      expect(await world().follow(fay.accountId, pageId)).toEqual(refusal("SAFETY_SUSPENDED"));
      await world().setStanding(fay.accountId, { suspended: false });
      // Its team still opens it.
      expect([await world().follow(fay.accountId, pageId), await world().follow(fay.accountId, nobody), await world().follow(mia.accountId, pageId)])
        .toMatchObject([refusal("PRODUCER_NOT_FOUND"), refusal("PRODUCER_NOT_FOUND"), done]);
      expect([await world().unfollow(fay.accountId, pageId), await world().unfollow(fay.accountId, nobody)]).toMatchObject([done, done]);
      await world().setSwitch(false);
      await world().setHidden(pageId, false);
      expect(await world().follow(fay.accountId, pageId)).toMatchObject(done);
    });

    it("outlives a hidden page, a team and a claim that was false, a block too, and goes with the profile", async () => {
      const { mia, pageId, claimId } = await withTeam();
      const [fay, guy] = [await member("fay"), await member("guy")];
      for (const who of [fay, guy]) await world().follow(who.accountId, pageId);
      await world().block(mia.accountId, fay.accountId);
      await world().setHidden(pageId, true);
      await world().setHidden(pageId, false);
      await endTeam(claimId, true);
      expect(await follows(fay, pageId)).toBe("yes");
      const next = await member("next");
      await decide(await claim(next, pageId));
      expect([await follows(fay, pageId), await world().postShows(await write(next, pageId, "followers"), fay.accountId)]).toEqual(["yes", true]);
      await world().closeProfile(fay.accountId);
      expect([await follows(await member("fay2", fay.accountId), pageId), await follows(guy, pageId)]).toEqual(["no", "yes"]);
    });

    it("opens a post for followers to them and to the team, as long as each of them may read it", async () => {
      const { mia, will, pageId, claimId } = await withTeam();
      const [fay, ana] = [await member("fay"), await member("ana")];
      await world().follow(fay.accountId, pageId);
      const [wide, members, post] = [await write(will, pageId, "everyone"), await write(will, pageId, "members"), await write(will, pageId, "followers")];
      const reads = async (who: Hands | null, forReport = false) => Promise.all([wide, members, post].map((one) => world().postShows(one, who?.accountId ?? null, forReport)));
      const [all, most, one, none] = [[true, true, true], [true, true, false], [true, false, false], [false, false, false]];
      expect([await reads(null), await reads(ana), await reads(fay), await reads(mia), await reads(will)]).toEqual([one, most, all, all, all]);
      // A report looks past the missing follow, and past nothing else.
      expect([await reads(ana, true), await reads(null, true)]).toEqual([all, one]);
      for (const who of [fay, mia, will]) await world().setStanding(who.accountId, { ageConfirmed: false });
      expect([await reads(fay), await reads(mia), await reads(will)]).toEqual([one, one, all]);
      for (const who of [fay, mia, will]) await world().setStanding(who.accountId, { ageConfirmed: true, suspended: true });
      expect([await reads(fay), await reads(mia), await reads(will)]).toEqual([all, most, all]);
      for (const who of [fay, mia, will]) await world().setStanding(who.accountId, { suspended: false });
      // Withdrawn consent closes nothing to its reader. Somebody whose account is turned off reads as a visitor.
      await world().setStanding(fay.accountId, { consented: false });
      expect(await reads(fay)).toEqual(all);
      await world().setStanding(fay.accountId, { consented: true, disabled: true });
      expect(await reads(fay)).toEqual(one);
      await world().setStanding(fay.accountId, { disabled: false });
      await world().setHidden(pageId, true);
      expect([await reads(fay), await reads(fay, true), await reads(mia)]).toEqual([none, none, all]);
      await world().setHidden(pageId, false);
      await mia.run({ kind: "remove_member", pageId, memberId: will.memberId });
      expect(await reads(will)).toEqual(most);
      await world().unfollow(fay.accountId, pageId);
      expect(await reads(fay)).toEqual(most);
      await endTeam(claimId, true);
      expect([await reads(mia), await reads(ana, true)]).toEqual([none, none]);
    });

    it("closes what a writer wrote for an earlier team as it does for everybody, also when they are on the next one", async () => {
      const { will, pageId, claimId } = await withTeam();
      const post = await write(will, pageId, "followers"), reads = () => world().postShows(post, will.accountId);
      await endTeam(claimId, false);
      await decide(await claim(will, pageId));
      expect(await reads()).toBe(true);
      await world().setStanding(will.accountId, { suspended: true });
      expect(await reads()).toBe(false);
      await world().setStanding(will.accountId, { suspended: false, ageConfirmed: false });
      expect(await reads()).toBe(false);
    });

    it("doesn't tell a suspended manager that there is a post which they can't read", async () => {
      const { mia, will, pageId } = await withTeam();
      const drop = (post: string) => world().deletePost(mia.accountId, post);
      const [wide, members, post] = [await write(will, pageId, "everyone"), await write(will, pageId, "members"), await write(will, pageId, "followers")];
      await world().setStanding(mia.accountId, { suspended: true });
      expect([await drop(wide), await drop(members), await drop(post)]).toEqual([refusal("SAFETY_SUSPENDED"), refusal("SAFETY_SUSPENDED"), refusal("PRODUCER_NOT_FOUND")]);
      await world().setStanding(mia.accountId, { ageConfirmed: false });
      expect([await drop(wide), await drop(members)]).toEqual([refusal("SAFETY_SUSPENDED"), refusal("PRODUCER_NOT_FOUND")]);
      await world().setStanding(mia.accountId, { ageConfirmed: true, suspended: false });
      await world().follow(mia.accountId, pageId);
      await world().setStanding(mia.accountId, { suspended: true });
      expect(await drop(post)).toEqual(refusal("SAFETY_SUSPENDED"));
    });

    it("lets a post's writer alone choose fewer readers, whatever stops them from writing, and the team sees that they did", async () => {
      const { mia, will, pageId } = await withTeam();
      const post = await write(will, pageId, "everyone"), gone = { ok: false, refusal: "PRODUCER_NOT_FOUND" };
      const narrow = (who: Hands, size: "everyone" | "members" | "followers") => world().narrowPost(who.accountId, post, size);
      expect([await narrow(mia, "members"), await narrow(await member("ana"), "members")]).toEqual([gone, gone]);
      await world().setStanding(will.accountId, { suspended: true, ageConfirmed: false, consented: false });
      await world().setHidden(pageId, true);
      await world().setSwitch(false);
      expect([await narrow(will, "members"), await narrow(will, "members")]).toMatchObject([done, done]);
      await world().setSwitch(true);
      await world().setHidden(pageId, false);
      await world().setStanding(will.accountId, { suspended: false, ageConfirmed: true, consented: true });
      expect([await narrow(will, "followers"), await narrow(will, "members")]).toMatchObject([done, { ok: false }]);
      expect((await mia.read({ view: "history", id: pageId })).rows.slice(0, 3).map(({ act, itemId }) => [act, itemId])).toEqual([["post_changed", post], ["post_changed", post], ["post_written", post]]);
      await mia.run({ kind: "remove_member", pageId, memberId: will.memberId });
      expect(await narrow(will, "followers")).toEqual(gone);
    });
  });

  describe("wines", () => {
    it("belong to every page that shows with the producer's name, a page with a team first", async () => {
      const ana = await member("ana");
      const { pageId } = await withTeam("Bodega Ñu");
      const twin = await add(ana, "Bodega Ñu", "AR");
      const [white, red] = [await world().addWine(own("bodega nu"), "White"), await world().addWine(own("BODEGA ÑU"), "Red")];
      await world().addWine(own("Bodega Nueva"), "Rosé");
      const unnamed = await world().addWine("…", "Unnamed");
      for (const id of [pageId, twin]) expect((await visitor().read({ view: "wines", id })).rows).toEqual([{ wineId: red, name: "Red" }, { wineId: white, name: "White" }]);
      const pages = async (id: string) => (await visitor().read({ view: "of_wine", id })).pages.map((one) => [one.pageId, one.claimed]);
      expect(await pages(white)).toEqual([[pageId, true], [twin, false]]);
      await world().setHidden(pageId, true);
      expect(await pages(white)).toEqual([[twin, false]]);
      expect([await pages(unnamed), await pages(nobody)]).toEqual([[], []]);
      await world().setHidden(white, true);
      expect(await pages(white)).toEqual([]);
      expect((await visitor().read({ view: "wines", id: twin })).rows).toEqual([{ wineId: red, name: "Red" }]);
    });

    it("come in order of name in parts, and one wine shows five pages", async () => {
      const ana = await member("ana");
      const pageId = await add(ana, "Many");
      const wines: string[] = [];
      for (let i = 0; i < 2 + PRODUCER_PAGE_LIMIT; i += 1) wines[i] = await world().addWine(own("many"), `Wine ${i + 10}`);
      const first = await visitor().read({ view: "wines", id: pageId });
      expect(first.rows.map(({ wineId }) => wineId)).toEqual(wines.slice(0, PRODUCER_PAGE_LIMIT));
      expect(await visitor().read({ view: "wines", id: pageId, after: first.next! })).toMatchObject({ rows: wines.slice(PRODUCER_PAGE_LIMIT).map((wineId) => ({ wineId })), next: null });
      const same = [pageId];
      for (const country of ["ES", "IT", "PT", "DE", "AT"]) same[same.length] = await add(ana, "Many", country);
      await decide(await claim(ana, same[5]));
      expect((await visitor().read({ view: "of_wine", id: wines[0] })).pages.map((one) => one.pageId)).toEqual([same[5], ...same.slice(0, 5).sort().slice(0, 4)]);
    });

    it("count a page that was merged as the one it was merged into", async () => {
      const { will, pageId } = await withTeam("Estate");
      const other = await add(will, "Another");
      const [goes, stays] = [await world().addWine(own("Estate"), "Red"), await world().addWine(own("Another"), "Red")];
      await world().mergeWines(goes, stays);
      for (const id of [goes, stays]) expect((await visitor().read({ view: "of_wine", id })).pages).toMatchObject([{ pageId: other }]);
      expect((await visitor().read({ view: "wines", id: pageId })).rows).toEqual([]);
      expect((await visitor().read({ view: "wines", id: other })).rows).toEqual([{ wineId: stays, name: "Red" }]);
      // A merge takes no label away, whichever of the two ids a review holds, and hiding the wine doesn't either.
      await world().setHidden(stays, true);
      for (const id of [goes, stays]) expect(await world().onWineTeam(will.memberId, id, "2000-01-01T00:00:00.000000Z")).toBe(true);
    });

    it("tell a review whether that member id worked with the producer at any moment since", async () => {
      const { mia, will, pageId } = await withTeam();
      const [wine, other] = [await world().addWine(own("estate"), "Red"), await world().addWine(own("Another"), "Red")];
      const start = "2000-01-01T00:00:00.000000Z";
      const works = (who: Hands, since = start, wineId = wine) => world().onWineTeam(who.memberId, wineId, since);
      expect([await works(will), await works(will, start, other), await works(await member("ana"))]).toEqual([true, false, false]);
      await world().setHidden(pageId, true);
      expect(await works(will)).toBe(true);
      await mia.run({ kind: "remove_member", pageId, memberId: will.memberId });
      const removed = (await mia.read({ view: "history", id: pageId })).rows[0].at;
      const later = removed.replace(/^\d{4}/, (year) => String(Number(year) + 1));
      expect([await works(will), await works(will, later), await works(mia, later)]).toEqual([true, false, true]);
      await world().closeProfile(will.accountId);
      const back = await member("back", will.accountId);
      expect(await works(back)).toBe(false);
    });

    it("tell a review of a team that ended, not of one that was taken away, nor of a claim", async () => {
      const { mia, will, pageId, claimId } = await withTeam();
      const wine = await world().addWine(own("Estate"), "Red");
      const works = () => Promise.all([mia, will].map(({ memberId }) => world().onWineTeam(memberId, wine, "2000-01-01T00:00:00.000000Z")));
      const since = (await will.read({ view: "team", id: pageId })).members.find(({ isMe }) => isMe)!.since;
      await endTeam(claimId, false);
      expect(await works()).toEqual([true, true]);
      expect(await world().onWineTeam(will.memberId, wine, since)).toBe(true);
      const ana = await member("ana");
      await claim(ana, pageId);
      expect(await world().onWineTeam(ana.memberId, wine, "2000-01-01T00:00:00.000000Z")).toBe(false);
      await endTeam(claimId, true);
      expect(await works()).toEqual([false, false]);
    });

    it("go on after a name that is longer than a mark holds", async () => {
      const pageId = await add(await member("ana"), "Long");
      const ids: string[] = [];
      for (let i = 0; i <= PRODUCER_PAGE_LIMIT; i += 1) ids[i] = await world().addWine(own("long"), `a${"𝔸".repeat(PRODUCER_NAME_MAX - 4)} ${i + 10}`);
      ids.sort();
      const first = await visitor().read({ view: "wines", id: pageId });
      expect(first.rows.map(({ wineId }) => wineId)).toEqual(ids.slice(0, PRODUCER_PAGE_LIMIT));
      expect(await visitor().read({ view: "wines", id: pageId, after: first.next! })).toMatchObject({ rows: [{ wineId: ids[PRODUCER_PAGE_LIMIT] }], next: null });
    });

    it("count a page that was merged twice as the last one", async () => {
      const { will } = await withTeam("Estate");
      const other = await add(will, "Another");
      const wines = [await world().addWine(own("Estate"), "Red"), await world().addWine(own("Another"), "Red"), await world().addWine(own("Another"), "Red 2")];
      await world().mergeWines(wines[0], wines[1]);
      await world().mergeWines(wines[1], wines[2]);
      for (const id of wines) {
        expect((await visitor().read({ view: "of_wine", id })).pages).toMatchObject([{ pageId: other }]);
        expect(await world().onWineTeam(will.memberId, id, "2000-01-01T00:00:00.000000Z")).toBe(true);
      }
    });
  });

  describe("a request", () => {
    it("is carried out once, however often it is sent", async () => {
      const ana = await member("ana");
      const [key, command] = [crypto.randomUUID(), { kind: "add_page", name: own("Once"), country: "FR" } as const];
      const first = await ana.run(command, key);
      expect(await ana.run(command, key)).toEqual({ ...first, replayed: true });
      await refused(ana.run({ ...command, country: "ES" }, key), "PRODUCER_KEY_CONFLICT");
      // Another person can use the same key, and a refused request leaves its key free.
      await refused((await member("ben")).run(command, key), "PRODUCER_EXISTS");
      const second = crypto.randomUUID();
      await refused(ana.run(command, second), "PRODUCER_EXISTS");
      expect(await ana.run({ ...command, country: "ES" }, second)).toMatchObject({ replayed: false });
    });

    it("is refused when another account is signed in, or when it doesn't fit", async () => {
      const [ana, ben] = [await member("ana"), await member("ben")];
      const request = { version: 1 as const, accountId: ben.accountId, operationKey: crypto.randomUUID(), command: { kind: "withdraw_claim" as const, pageId: nobody, claimId: nobody } };
      expect(await world().as(ana.accountId).run(request)).toEqual({ ok: false, refusal: "ACCOUNT_CHANGED" });
      expect(await world().as(ana.accountId).run({ ...request, actor: ana.accountId } as never)).toEqual({ ok: false, refusal: "PRODUCER_REQUEST_INVALID" });
      expect(await world().as(ana.accountId).read({ view: "everything" } as never)).toEqual({ ok: false, refusal: "PRODUCER_REQUEST_INVALID" });
      for (const query of [{ view: "directory", after: "made-up" }, { view: "my_claims", after: "made-up" }, { view: "my_invites", after: "made-up" }] as const) await refused(ana.read(query), "PRODUCER_REQUEST_INVALID");
    });

    it("goes on after a row that a moderator hid as after one that never was", async () => {
      const ana = await member("ana");
      const [first, hidden, last] = [await add(ana, "Alpha"), await add(ana, "Mystery"), await add(ana, "Zulu")];
      await world().setHidden(hidden, true);
      const from = async (id: string, name: string) => (await ana.read({ view: "directory", name: own(""), after: `${id} ${producerNameKey(own(name))}` })).rows.map(({ pageId }) => pageId);
      expect(await from(nobody, "")).toEqual([first, last]);
      for (const id of [hidden, nobody]) expect([await from(id, "Alpine"), await from(id, "Zz")]).toEqual([[last], []]);
      await refused(ana.read({ view: "directory", after: hidden }), "PRODUCER_REQUEST_INVALID");
    });
  });

  describe("lists", () => {
    it("show teams and pages in order of key, and invitations newest first", async () => {
      const ana = await member("ana");
      const ids: string[] = [];
      for (const name of ["Émile", "Zoe", "adele"]) {
        const pageId = await add(ana, name);
        await decide(await claim(ana, pageId));
        ids[ids.length] = pageId;
      }
      const inOrder = [ids[2], ids[0], ids[1]];
      expect((await ana.read({ view: "mine" })).teams.map(({ pageId }) => pageId)).toEqual(inOrder);
      expect((await visitor().read({ view: "directory", name: own("") })).rows.map(({ pageId }) => pageId)).toEqual(inOrder);
      const guest = await member("guest");
      for (const pageId of ids) await invite(ana, pageId, guest);
      expect((await guest.read({ view: "my_invites" })).rows.map((one) => one.page.pageId)).toEqual([...ids].reverse());
    });
  });
}

describe("producers in memory", () => {
  readingRules(() => new FakeProducers());

  describe("limits", () => {
    let time = Date.parse("2026-12-26T12:00:00Z");
    const { world, mod, own, member, add, claim, decide, withTeam, invite, post } = stage(() => new FakeProducers(() => time));
    const anHourLater = () => { time += 3_600_001; };

    it("holds each person to the hourly allowance, and lets them go on an hour after", async () => {
      const [ana, ben] = [await member("ana"), await member("ben")];
      for (let i = 0; i < PRODUCER_HOURLY_ALLOWANCES.producer_add; i += 1) {
        // What is refused for another reason uses nothing up.
        if (i > 0) await refused(add(ana, "House 0"), "PRODUCER_EXISTS");
        await add(ana, `House ${i}`);
      }
      await refused(add(ana, "One more"), "SAFETY_SLOW_DOWN");
      await add(ben, "One more");
      anHourLater();
      await add(ana, "Another");
    });

    it("takes each command from its own allowance, for a full hour", async () => {
      const { mia, will, pageId } = await withTeam();
      const other = await add(mia, "Other");
      const [ana, bens] = [await member("ana"), await withTeam("Bens")];
      const joinAndLeave = async () => {
        await invite(bens.mia, bens.pageId, mia);
        await mia.run({ kind: "answer_invite", pageId: bens.pageId, accept: true });
        await mia.run({ kind: "leave", pageId: bens.pageId, endTeam: false });
      };
      const saveNow = () => mia.run({ kind: "save_page", pageId, expectedVersion: 1, name: own("Estate"), region: null, about: null });
      const tries: [keyof typeof PRODUCER_HOURLY_ALLOWANCES, (i: number) => Promise<unknown>][] = [
        ["producer_claim", () => mia.run({ kind: "claim", pageId: other, statement: "Mine." })],
        ["producer_edit", (i) => (i % 2 ? mia.run({ kind: "set_role", pageId, memberId: will.memberId, role: "writer" }) : saveNow())],
        ["producer_invite", () => invite(mia, pageId, ana)], ["producer_join", joinAndLeave],
      ];
      anHourLater();
      for (const [action, work] of tries) for (let i = 0; i < PRODUCER_HOURLY_ALLOWANCES[action]; i += 1) await work(i);
      time += 3_599_000;
      await invite(bens.mia, bens.pageId, mia);
      for (const [, work] of tries.slice(0, 3)) await refused(work(1), "SAFETY_SLOW_DOWN");
      await refused(saveNow(), "SAFETY_SLOW_DOWN");
      await refused(mia.run({ kind: "remove_member", pageId, memberId: will.memberId }), "SAFETY_SLOW_DOWN");
      await refused(mia.run({ kind: "answer_invite", pageId: bens.pageId, accept: true }), "SAFETY_SLOW_DOWN");
    });

    it("lets five claims of one person wait", async () => {
      const ana = await member("ana");
      const pages = await Promise.all(Array.from({ length: WAITING_CLAIMS_MAX + 1 }, (_, i) => add(ana, `House ${i}`)));
      for (const pageId of pages.slice(0, -1)) await claim(ana, pageId);
      anHourLater();
      await refused(claim(ana, pages[WAITING_CLAIMS_MAX]), "PRODUCER_FULL");
      expect(await ana.run({ kind: "claim", pageId: pages[0], statement: "Again." })).toMatchObject({ outcome: "unchanged" });
      await ana.run({ kind: "withdraw_claim", pageId: pages[0] });
      await claim(ana, pages[WAITING_CLAIMS_MAX]);
    });

    it("lets one person be on twenty teams", async () => {
      const { mia, pageId } = await withTeam("Last");
      const ana = await member("ana");
      for (let i = 0; i < TEAMS_PER_PERSON; i += 1) {
        anHourLater();
        await decide(await claim(ana, await add(ana, `House ${i}`)));
      }
      await mia.run({ kind: "invite", pageId, memberId: ana.memberId, role: "writer" });
      await refused(ana.run({ kind: "answer_invite", pageId, accept: true }), "PRODUCER_FULL");
      anHourLater();
      const claimId = await claim(ana, await add(ana, "Too many"));
      await refused(decide(claimId), "PRODUCER_PERSON_UNAVAILABLE");
      expect((await ana.read({ view: "mine" })).teams).toHaveLength(TEAMS_PER_PERSON);
    });

    it("counts people and waiting invitations together on a team", async () => {
      const { mia, pageId } = await withTeam();
      const people = await Promise.all(Array.from({ length: TEAM_MAX - 1 }, (_, i) => member(`p${i}`)));
      const ask = (who: Hands, role: ProducerRole = "writer") => { anHourLater(); return mia.run({ kind: "invite", pageId, memberId: who.memberId, role }); };
      for (const who of people.slice(0, -1)) await ask(who);
      await refused(ask(people[TEAM_MAX - 2]), "PRODUCER_FULL");
      expect(await ask(people[0], "manager")).toMatchObject({ outcome: "done" });
      await people[0].run({ kind: "answer_invite", pageId, accept: true });
      await refused(ask(people[TEAM_MAX - 2]), "PRODUCER_FULL");
      await people[1].run({ kind: "answer_invite", pageId, accept: false });
      expect(await ask(people[TEAM_MAX - 2])).toMatchObject({ outcome: "done" });
    });

    it("hands out long lists in pages, without a gap when a row goes", async () => {
      const ana = await member("ana");
      const ids: string[] = [];
      for (let i = 10; i < 12 + PRODUCER_PAGE_LIMIT; i += 1) {
        anHourLater();
        ids.push(await add(ana, `House ${i}`));
      }
      const first = await ana.read({ view: "directory", name: own("house") });
      expect([first.rows.map(({ pageId }) => pageId), first.next]).toEqual([ids.slice(0, PRODUCER_PAGE_LIMIT), expect.stringContaining(ids[PRODUCER_PAGE_LIMIT - 1])]);
      await world().setHidden(ids[PRODUCER_PAGE_LIMIT - 1], true);
      expect(await ana.read({ view: "directory", name: own("house"), after: first.next! })).toMatchObject({ rows: ids.slice(PRODUCER_PAGE_LIMIT).map((pageId) => ({ pageId })), next: null });
      const { will, mia, pageId } = await withTeam();
      for (let i = 0; i < PRODUCER_PAGE_LIMIT; i += 1) await post(will, pageId);
      const newest = await mia.read({ view: "history", id: pageId });
      const rest = await mia.read({ view: "history", id: pageId, after: newest.next! });
      expect([newest.rows.length, rest.rows.map(({ act }) => act), rest.next]).toEqual([PRODUCER_PAGE_LIMIT, ["joined", "invited", "team_started"], null]);
    });

    it("counts no other page's invitations", async () => {
      const [one, two] = [await withTeam("One"), await withTeam("Two")];
      const people = await Promise.all(Array.from({ length: TEAM_MAX - 2 }, (_, i) => member(`p${i}`)));
      for (const who of people) { anHourLater(); await invite(one.mia, one.pageId, who); }
      expect(await invite(two.mia, two.pageId, people[0])).toMatchObject({ outcome: "done" });
    });

    it("ends a list of exactly fifty, and goes on with claims after the first fifty", async () => {
      const { mia, will, pageId } = await withTeam();
      for (let i = 3; i < PRODUCER_PAGE_LIMIT; i += 1) await post(will, pageId);
      expect(await mia.read({ view: "history", id: pageId })).toMatchObject({ rows: { length: PRODUCER_PAGE_LIMIT }, next: null });
      const other = await add(mia, "Other");
      const claims: string[] = [];
      for (let i = 0; i <= PRODUCER_PAGE_LIMIT; i += 1) claims[i] = await claim(await member(`c${i}`), other);
      const read = (after?: string) => mod().read({ view: "claims", state: "waiting", pageId: other, after });
      const first = await read();
      expect(first.rows.map(({ claimId }) => claimId)).toEqual(claims.slice(0, PRODUCER_PAGE_LIMIT));
      expect(await read(first.next!)).toMatchObject({ rows: [{ claimId: claims[PRODUCER_PAGE_LIMIT] }], next: null });
    });

    it("shows the newest fifty invitations", async () => {
      const guest = await member("guest");
      const ids: string[] = [];
      let boss = await member("boss");
      for (let i = 0; i <= PRODUCER_PAGE_LIMIT; i += 1) {
        anHourLater();
        if (i % 20 === 0) boss = await member(`boss${i}`);
        ids[i] = await add(boss, `House ${i}`);
        await decide(await claim(boss, ids[i]));
        await invite(boss, ids[i], guest);
      }
      expect((await guest.read({ view: "my_invites" })).rows.map((one) => one.page.pageId)).toEqual(ids.slice(1).reverse());
    });

    it("never hands out the answer it keeps", async () => {
      const ana = await member("ana");
      const request: ProducerRequest = { version: 1, accountId: ana.accountId, operationKey: crypto.randomUUID(), command: { kind: "add_page", name: own("Once"), country: "FR" } };
      const first = await world().as(ana.accountId).run(request);
      if (!first.ok) throw new Error(first.refusal);
      const { pageId } = first.value;
      first.value.pageId = nobody;
      expect(await world().as(ana.accountId).run(request)).toMatchObject({ value: { pageId, replayed: true } });
    });
  });
});
