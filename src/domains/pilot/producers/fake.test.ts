import { describe, expect, it } from "vitest";

import { FakeProducers, type ProducersWorld } from "./fake";
import type { ProducerRole } from "./port";
import { nobody, refused, stage, type Hands, type Said } from "./fake-stage";

/** Pages, claims, moderators and teams. The adapter runs the same rules on the local database. */
function teamRules(createWorld: () => ProducersWorld | Promise<ProducersWorld>) {
  const { world, visitor, mod, own, member, add, claim, decide, endTeam, joinTeam, withTeam, page, save, photo, team, acts, invite, post } = stage(createWorld);
  const EMPTY = { region: null, about: null, photos: [] };
  /** The page as the first manager of a new team gets it. Nobody but a manager learns its version. */
  const nextOn = async (pageId: string) => {
    const who = await member(`next${crypto.randomUUID().slice(0, 4)}`);
    await decide(await claim(who, pageId));
    return (await page(who, pageId)).page;
  };

  describe("pages", () => {
    it("lets any member add one, that nobody speaks for and everybody can read", async () => {
      const ana = await member("ana");
      const pageId = await add(ana, "Château d’Exemple", "FR");
      const card = { pageId, name: own("Château d’Exemple"), country: "FR", region: null, claimed: false };
      expect(await page(visitor(), pageId)).toEqual({ page: { ...card, ...EMPTY, pageVersion: null }, me: null });
      expect((await page(ana, pageId)).me).toEqual({ role: null, placeId: null, hiddenFor: null, invitedAs: null, inviteId: null, claimId: null, iFollow: "no" });
      await world().follow(ana.accountId, pageId);
      expect((await page(ana, pageId)).me).toMatchObject({ iFollow: "yes" });
      expect(await visitor().read({ view: "directory", name: own("chateau") })).toEqual({ rows: [card], next: null });
      await refused(save(ana, pageId, { about: "Mine", expectedVersion: 1 }), "PRODUCER_NOT_ON_TEAM");
      await refused(page(ana, nobody), "PRODUCER_NOT_FOUND");
    });

    it("refuses the same name in the same country, however it is written, unless the other page is hidden", async () => {
      const ana = await member("ana");
      const first = await add(ana, "Domaine de l'Étang");
      await refused(add(ana, "DOMAINE de l’Etang"), "PRODUCER_EXISTS");
      await add(ana, "Domaine de l'Étang", "CH");
      await world().setHidden(first, true);
      const second = await add(ana, "Domaine de l'Etang");
      await world().setHidden(first, false);
      const { rows } = await visitor().read({ view: "directory", name: own("etang") });
      expect(rows.filter(({ country }) => country === "FR").map(({ pageId }) => pageId).sort()).toEqual([first, second].sort());
    });

    it("finds a page by the start of each word, and leaves out what a moderator hid", async () => {
      const ana = await member("ana");
      const [clos, bodega] = [await add(ana, "Clos Mogador Test"), await add(ana, "Bodega Test")];
      const found = async (name: string) => (await visitor().read({ view: "directory", name })).rows.map(({ pageId }) => pageId);
      expect(await found(own("te"))).toEqual([bodega, clos]);
      expect(await found(own("mog CLO"))).toEqual([clos]);
      expect(await found(own("ogador"))).toEqual([]);
      expect(await found("…")).toEqual([]);
      await world().setHidden(clos, true);
      expect(await found(own("te"))).toEqual([bodega]);
      await refused(page(ana, clos), "PRODUCER_NOT_FOUND");
      await refused(claim(ana, clos), "PRODUCER_NOT_FOUND");
      await refused(ana.read({ view: "wines", id: clos }), "PRODUCER_NOT_FOUND");
    });
  });

  describe("claims", () => {
    it("gives nothing while it waits, and no mark that others could see", async () => {
      const [ana, ben] = [await member("ana"), await member("ben")];
      const pageId = await add(ana);
      const claimId = await claim(ana, pageId);
      expect(await page(ana, pageId)).toMatchObject({ page: { claimed: false }, me: { role: null, claimId: expect.any(String) } });
      expect(await page(ben, pageId)).toMatchObject({ page: { claimed: false }, me: { claimId: null } });
      await refused(save(ana, pageId, { about: "Mine", expectedVersion: 1 }), "PRODUCER_NOT_ON_TEAM");
      await refused(post(ana, pageId), "PRODUCER_NOT_ON_TEAM");
      await refused(ana.read({ view: "team", id: pageId }), "PRODUCER_NOT_ON_TEAM");
      expect(await ana.run({ kind: "claim", pageId, statement: "Again." })).toMatchObject({ claimId, outcome: "unchanged" });
      expect((await ana.read({ view: "my_claims" })).rows).toMatchObject([{ claimId, statement: "I make the wine here.", state: "waiting", decidedAt: null }]);
    });

    it("gives the page to one of two claimants, and closes the other", async () => {
      const [ana, ben] = [await member("ana"), await member("ben")];
      const pageId = await add(ana);
      const [anas, bens] = [await claim(ana, pageId), await claim(ben, pageId)];
      const { rows } = await mod().read({ view: "claims", state: "waiting", pageId });
      expect(rows).toMatchObject([
        { claimId: anas, person: { memberId: ana.memberId }, claimsMade: 2, othersWaiting: 1, refusedBefore: 0, note: null },
        { claimId: bens, person: { memberId: ben.memberId }, claimsMade: 2, othersWaiting: 1 },
      ]);
      expect(await decide(bens)).toMatchObject({ claimId: bens, pageId, outcome: "done" });
      expect(await page(ben, pageId)).toMatchObject({ page: { claimed: true }, me: { role: "manager", claimId: null } });
      expect(await page(ana, pageId)).toMatchObject({ page: { claimed: true }, me: { role: null, claimId: null } });
      expect((await ana.read({ view: "my_claims" })).rows).toMatchObject([{ state: "closed", decidedAt: null }]);
      expect((await ben.read({ view: "my_claims" })).rows).toMatchObject([{ state: "accepted", decidedAt: expect.any(String) }]);
      await refused(decide(anas), "PRODUCER_GONE");
      await refused(claim(ana, pageId), "PRODUCER_CLAIMED");
      expect((await mod().read({ view: "claims", state: "accepted", pageId })).rows).toMatchObject([{ claimId: bens, note: "The mail address fits.", othersWaiting: 0 }]);
    });

    it("refuses a yes to somebody who didn't see the newest claim, never a no", async () => {
      const [ana, ben] = [await member("ana"), await member("ben")];
      const pageId = await add(ana);
      const claimId = await claim(ana, pageId);
      await claim(ben, pageId);
      const judged = { kind: "decide_claim" as const, claimId, note: "Fine.", claimsSeen: 1 };
      await refused(mod().run({ ...judged, accept: true }), "PRODUCER_STALE");
      expect(await mod().run({ ...judged, accept: false })).toMatchObject({ outcome: "done" });
      expect((await ana.read({ view: "my_claims" })).rows).toMatchObject([{ state: "declined", decidedAt: expect.any(String) }]);
      // Nobody but moderators reads the reason, and the next claim shows them that there was a no.
      expect(JSON.stringify(await ana.read({ view: "my_claims" }))).not.toContain("Fine.");
      const again = await claim(ana, pageId);
      expect((await mod().read({ view: "claims", state: "waiting", pageId })).rows.find((row) => row.claimId === again)).toMatchObject({ refusedBefore: 1, claimsMade: 3 });
      expect((await mod().read({ view: "claims", state: "past", pageId })).rows).toMatchObject([{ claimId, note: "Fine.", refusedBefore: 0 }]);
    });

    it.each([
      ["age", { ageConfirmed: false }], ["consent", { consented: false }], ["a suspension", { suspended: true }], ["a closed account", { disabled: true }],
    ])("refuses a yes to somebody who couldn't act now: %s", async (_, standing) => {
      const ana = await member("ana");
      const claimId = await claim(ana, await add(ana));
      await world().setStanding(ana.accountId, standing);
      await refused(decide(claimId), "PRODUCER_PERSON_UNAVAILABLE");
      expect(await decide(claimId, false)).toMatchObject({ outcome: "done" });
    });

    it("shows the words of somebody whose profile a moderator hid, who can still get a yes", async () => {
      const ana = await member("ana");
      const pageId = await add(ana), claimId = await claim(ana, pageId);
      await world().setStanding(ana.accountId, { profileHidden: true });
      expect((await mod().read({ view: "claims", state: "waiting", pageId })).rows).toMatchObject([{ person: { state: "hidden" }, statement: "I make the wine here.", eligible: true }]);
      expect(await decide(claimId)).toMatchObject({ outcome: "done" });
    });

    it("waits while the page is hidden, but can be taken back or declined", async () => {
      const [ana, ben, cleo] = [await member("ana"), await member("ben"), await member("cleo")];
      const pageId = await add(ana);
      const claimId = await claim(ana, pageId);
      const bens = await claim(ben, pageId);
      await claim(cleo, pageId);
      await world().setHidden(pageId, true);
      expect((await ana.read({ view: "my_claims" })).rows).toMatchObject([{ page: { state: "hidden_page", pageId }, state: "waiting" }]);
      expect((await mod().read({ view: "claims", state: "waiting", pageId })).rows).toMatchObject(Array(3).fill({ hidden: true, page: { name: own("Estate") } }));
      await refused(decide(claimId), "PRODUCER_HIDDEN");
      expect(await decide(bens, false)).toMatchObject({ outcome: "done" });
      expect(await cleo.run({ kind: "withdraw_claim", pageId })).toMatchObject({ outcome: "done" });
      await world().setHidden(pageId, false);
      expect(await decide(claimId)).toMatchObject({ outcome: "done" });
    });

    it("can be taken back, by the claimant and by leaving Terroir, which wipes its words", async () => {
      const [ana, ben] = [await member("ana"), await member("ben")];
      const pageId = await add(ana);
      const claimId = await claim(ana, pageId);
      await refused(ben.run({ kind: "withdraw_claim", pageId }), "PRODUCER_GONE");
      expect(await ana.run({ kind: "withdraw_claim", pageId })).toMatchObject({ pageId, claimId: expect.any(String) });
      await refused(ana.run({ kind: "withdraw_claim", pageId }), "PRODUCER_GONE");
      await refused(decide(claimId), "PRODUCER_GONE");
      const [bens, anas] = [await claim(ben, pageId), await claim(ana, pageId)];
      await decide(bens, false);
      const past = async () => (await mod().read({ view: "claims", state: "past", pageId })).rows;
      expect(await past()).toMatchObject([{ claimId: bens, statement: "I make the wine here.", person: { state: "member" } }]);
      await world().setStanding(ben.accountId, { consented: false });
      expect(await past()).toMatchObject([{ statement: null, person: { state: "hidden" } }]);
      await world().setStanding(ben.accountId, { consented: true, disabled: true });
      expect(await past()).toMatchObject([{ statement: null, person: { state: "former" } }]);
      await world().setStanding(ben.accountId, { disabled: false });
      expect(await world().claimWords(bens)).toBe("I make the wine here.");
      await world().closeProfile(ben.accountId);
      expect(await world().claimWords(bens)).toBe("");
      expect(await past()).toMatchObject([{ claimId: bens, statement: null, note: "Nothing shows it.", person: { state: "former" } }]);
      await world().closeProfile(ana.accountId);
      await refused(decide(anas), "PRODUCER_GONE");
      const back = await member("back", ben.accountId);
      expect((await back.read({ view: "my_claims" })).rows).toEqual([]);
      const third = await claim(back, pageId);
      expect((await mod().read({ view: "claims", state: "waiting", pageId })).rows).toMatchObject([{ claimId: third, refusedBefore: 1 }]);
    });
  });

  describe("moderators", () => {
    it("alone see claims, and only as the desk lets them", async () => {
      const { mia, claimId } = await withTeam();
      for (const work of [() => mia.read({ view: "claims", state: "waiting" }), () => decide(claimId, true, mia), () => endTeam(claimId, true, mia)]) {
        await refused(work(), "SAFETY_NOT_MODERATOR");
      }
      await world().setStanding(mod().accountId, { suspended: true });
      await refused(endTeam(claimId, true), "SAFETY_SUSPENDED");
      await world().setStanding(mod().accountId, { suspended: false, ageConfirmed: false });
      await refused(mod().read({ view: "claims", state: "accepted" }), "PEOPLE_AGE_NEEDED");
      // A decision shares nothing of theirs, so it asks for no consent, and the switch of the kind doesn't stop it.
      await world().setStanding(mod().accountId, { ageConfirmed: true, consented: false });
      await world().setSwitch(false);
      expect(await endTeam(claimId, false)).toMatchObject({ outcome: "done" });
    });

    it("never judge a page that they claimed or worked for, also under an earlier profile", async () => {
      const { mia, will, pageId, claimId } = await withTeam();
      await will.run({ kind: "leave", pageId, endTeam: false });
      await world().closeProfile(will.accountId);
      const back = await member("back", will.accountId);
      await world().setStanding(will.accountId, { moderator: true });
      expect((await back.read({ view: "claims", state: "accepted", pageId })).rows).toEqual([]);
      await refused(endTeam(claimId, true, back), "PRODUCER_GONE");
      const other = await add(mia, "Other");
      const [mias, wills] = [await claim(mia, other), await claim(back, other)];
      expect((await back.read({ view: "claims", state: "waiting", pageId: other })).rows).toEqual([]);
      for (const one of [mias, wills]) await refused(back.run({ kind: "decide_claim", claimId: one, accept: true, note: "Me.", claimsSeen: 2 }), "PRODUCER_GONE");
    });

    it("are not chosen by a block", async () => {
      const ana = await member("ana");
      const claimId = await claim(ana, await add(ana));
      await world().block(ana.accountId, mod().accountId);
      expect(await decide(claimId, false)).toMatchObject({ outcome: "done" });
    });

    it("see whether the claimant still has a place, and whether anybody can run the team", async () => {
      const { mia, will, pageId, claimId } = await withTeam();
      const row = async (state: "waiting" | "accepted" | "past") => (await mod().read({ view: "claims", state, pageId })).rows.map((one) => one.team);
      expect(await row("accepted")).toEqual([{ claimantRole: "manager", managed: true }]);
      await mia.run({ kind: "set_role", pageId, memberId: will.memberId, role: "manager" });
      await will.run({ kind: "set_role", pageId, memberId: mia.memberId, role: "writer" });
      expect(await row("accepted")).toEqual([{ claimantRole: "writer", managed: true }]);
      await will.run({ kind: "remove_member", pageId, memberId: mia.memberId });
      expect(await row("accepted")).toEqual([{ claimantRole: null, managed: true }]);
      const states = [{ ageConfirmed: false }, { consented: false }, { suspended: true }, { disabled: true }];
      for (const standing of states) {
        await world().setStanding(will.accountId, standing);
        expect(await row("accepted")).toEqual([{ claimantRole: null, managed: false }]);
        await world().setStanding(will.accountId, { ageConfirmed: true, consented: true, suspended: false, disabled: false });
      }
      await endTeam(claimId, false);
      await claim(mia, pageId);
      expect([await row("accepted"), await row("past"), await row("waiting")]).toEqual([[], [null], [null]]);
    });

    it("take a false team away with all it wrote, and leave a page that can be claimed", async () => {
      const { mia, will, pageId, claimId } = await withTeam();
      const photo = await world().addPhoto(mia.accountId);
      await save(mia, pageId, { region: "Nowhere", about: "Send us money.", photos: { photos: [{ mediaId: photo, description: null }], shown: [] } });
      const written = await post(will, pageId);
      const friend = await member("friend");
      await mia.run({ kind: "invite", pageId, memberId: friend.memberId, role: "manager" });
      expect(await endTeam(claimId, true)).toMatchObject({ pageId, claimId, outcome: "done" });
      expect(await page(visitor(), pageId)).toMatchObject({ page: { claimed: false, ...EMPTY, name: own("Estate") } });
      expect(await world().postShows(written)).toBe(false);
      for (const who of [mia, will]) {
        await refused(post(who, pageId), "PRODUCER_NOT_ON_TEAM");
        expect(await who.read({ view: "mine" })).toEqual({ teams: [] });
      }
      await refused(friend.run({ kind: "answer_invite", pageId, accept: true }), "PRODUCER_GONE");
      for (const again of [true, false]) expect(await endTeam(claimId, again)).toMatchObject({ outcome: "unchanged" });
      expect((await mod().read({ view: "claims", state: "past", pageId })).rows).toMatchObject([{ claimId, state: "taken_away", note: "Somebody else runs it." }]);
      expect(await nextOn(pageId)).toMatchObject({ pageVersion: 3 });
      expect(await world().postShows(written)).toBe(false);
    });

    it("end a team that was hijacked and keep its words, also find it false later, and never touch the next team's", async () => {
      const { mia, will, pageId, claimId } = await withTeam();
      await save(mia, pageId, { about: "Our words." });
      const written = await post(will, pageId);
      expect(await endTeam(claimId, false)).toMatchObject({ outcome: "done" });
      expect(await page(visitor(), pageId)).toMatchObject({ page: { claimed: false, about: "Our words." } });
      expect(await world().postShows(written)).toBe(true);
      expect(await endTeam(claimId, false)).toMatchObject({ outcome: "unchanged" });
      const next = await member("next");
      const nexts = await claim(next, pageId);
      await decide(nexts);
      await save(next, pageId, { about: "Next words." });
      const [kept, friend] = [await post(next, pageId), await member("friend")];
      await next.run({ kind: "invite", pageId, memberId: friend.memberId, role: "writer" });
      expect(await endTeam(claimId, true)).toMatchObject({ outcome: "done" });
      expect(await page(next, pageId)).toMatchObject({ page: { claimed: true, about: "Next words." }, me: { role: "manager" } });
      expect([await world().postShows(written), await world().postShows(kept)]).toEqual([false, true]);
      expect(await friend.run({ kind: "answer_invite", pageId, accept: true })).toMatchObject({ outcome: "done" });
    });

    it("take away each part that the false team saved, and what stood before it stands again", async () => {
      const { mia, pageId, claimId: first } = await withTeam();
      const [honest, late] = [await photo(mia, "The gate"), await photo(mia, "The cellar")];
      await save(mia, pageId, { name: own("ESTATE"), region: "Priorat", about: "Our words.", photos: { photos: [honest, late], shown: [] } });
      await endTeam(first, false);
      const liar = await member("liar");
      const second = await claim(liar, pageId);
      await decide(second);
      const [fraud, seen] = [await photo(liar, "Buy here"), (await page(liar, pageId)).page.photos.map(({ mediaId }) => mediaId)];
      await save(liar, pageId, { name: own("(((estate)))"), about: "Send money.", photos: { photos: [honest, { ...late, description: "Buy here" }, fraud], shown: seen } });
      // The next team saves too. What it leaves as it was stays the false team's.
      await endTeam(second, false);
      const next = await member("next");
      await decide(await claim(next, pageId));
      await save(next, pageId, { region: "Montsant" });
      const { pageVersion } = (await page(next, pageId)).page;
      expect(await endTeam(second, true)).toMatchObject({ outcome: "done" });
      const isNow = { name: own("ESTATE"), region: "Montsant", about: "Our words.", photos: [honest], claimed: true };
      expect([await page(visitor(), pageId), await page(next, pageId)]).toMatchObject([{ page: isNow }, { page: { ...isNow, pageVersion: pageVersion! + 1 } }]);
      expect((await page(visitor(), pageId)).page.photos).toHaveLength(1);
      // Nothing of the first team is left by now but the photo and the words, and they go with it as well.
      await endTeam(first, true);
      expect(await page(next, pageId)).toMatchObject({ page: { name: own("Estate"), region: "Montsant", about: null, photos: [], pageVersion: pageVersion! + 2 } });
    });

    it("change nothing on the page when the false team saved nothing that is still there", async () => {
      const { mia, pageId, claimId } = await withTeam();
      await save(mia, pageId, { about: "Send money." });
      await save(mia, pageId, { about: null });
      await endTeam(claimId, false);
      const next = await member("next");
      await decide(await claim(next, pageId));
      const kept = await photo(next);
      await save(next, pageId, { photos: { photos: [kept], shown: [] } });
      const before = await page(next, pageId);
      expect(before.page.pageVersion).toBe(4);
      await endTeam(claimId, true);
      expect(await page(next, pageId)).toEqual(before);
      await refused(save(next, pageId, { photos: { photos: [kept, { ...kept, mediaId: nobody }], shown: [] } }), "MEDIA_NOT_FOUND");
    });

    it("are a party to every page they ever claimed, however that ended", async () => {
      const [judge, ana, rival] = [await member("judge"), await member("ana"), await member("rival")];
      await world().setStanding(judge.accountId, { moderator: true });
      const ways: [string, (claimId: string, pageId: string) => Promise<unknown>][] = [
        ["withdrawn", (_, pageId) => judge.run({ kind: "withdraw_claim", pageId })], ["declined", (claimId) => decide(claimId, false)],
        ["closed", async (_, pageId) => { const other = await claim(await member("other"), pageId); await decide(other); await endTeam(other, false); }],
        ["ended", async (claimId) => { await decide(claimId); await endTeam(claimId, false); }], ["taken away", async (claimId) => { await decide(claimId); await endTeam(claimId, true); }],
      ];
      for (const [how, finish] of ways) {
        const pageId = await add(ana, how);
        await finish(await claim(judge, pageId), pageId);
        const other = await claim(rival, pageId);
        expect((await judge.read({ view: "claims", state: "waiting", pageId })).rows, how).toEqual([]);
        await refused(judge.run({ kind: "decide_claim", claimId: other, accept: false, note: "Me.", claimsSeen: 1 }), "PRODUCER_GONE");
      }
    });

    it("are told what came before, on any page, and when it was decided", async () => {
      const ana = await member("ana");
      const [one, two, three] = [await add(ana, "One"), await add(ana, "Two"), await add(ana, "Three")];
      const [first, second] = [await claim(ana, one), await claim(ana, two)];
      await decide(first);
      const mine = (await ana.read({ view: "my_claims" })).rows;
      expect(mine.map(({ claimId }) => claimId)).toEqual([second, first]);
      const { decidedAt, at } = mine[1];
      expect(decidedAt! > at).toBe(true);
      expect((await ana.read({ view: "mine" })).teams[0].since >= decidedAt!).toBe(true);
      await decide(second, false);
      await endTeam(first, true);
      await claim(ana, three);
      await ana.run({ kind: "withdraw_claim", pageId: three });
      const last = await claim(ana, three);
      const list = async (state: "waiting" | "accepted" | "past", pageId?: string) => (await mod().read({ view: "claims", state, pageId })).rows;
      const newer = await claim(await member("ben"), one);
      expect(await list("waiting", three)).toMatchObject([{ claimId: last, refusedBefore: 2, claimsMade: 2, othersWaiting: 0 }]);
      expect((await list("past")).map(({ claimId }) => claimId)).toEqual(expect.arrayContaining([first, second]));
      expect(await list("past", one)).toMatchObject([{ claimId: first, decidedAt }]);
      const listed = async (state: "accepted" | "past", ids: string[]) => (await list(state)).map(({ claimId }) => claimId).filter((id) => ids.includes(id));
      expect(await listed("past", [first, second])).toEqual([first, second]);
      await decide(newer);
      await decide(last);
      expect(await listed("accepted", [newer, last])).toEqual([last, newer]);
    });

    it("clear the words of a false team that ended first, also under a next team that saved nothing", async () => {
      for (const withNext of [false, true]) {
        const { mia, pageId, claimId } = await withTeam(withNext ? "One" : "Two");
        await save(mia, pageId, { region: "Nowhere", about: "Send us money.", photos: { photos: [await photo(mia)], shown: [] } });
        await mia.run({ kind: "leave", pageId, endTeam: true });
        if (withNext) await decide(await claim(await member("next"), pageId));
        await endTeam(claimId, true);
        expect(await page(visitor(), pageId)).toMatchObject({ page: { ...EMPTY, claimed: withNext } });
      }
    });

    it("can't end a claim that never was a team", async () => {
      const ana = await member("ana");
      const claimId = await claim(ana, await add(ana));
      await refused(endTeam(claimId, true), "PRODUCER_GONE");
      await decide(claimId, false);
      await refused(endTeam(claimId, true), "PRODUCER_GONE");
      await refused(endTeam(nobody, true), "PRODUCER_GONE");
    });

    it("alone decide a claim, and only while the desk is open to them", async () => {
      const [ana, ben] = [await member("ana"), await member("ben")];
      const pageId = await add(ana);
      const claimId = await claim(ana, pageId);
      // Sent directly: `decide` reads the list first, and that read would refuse in its place.
      const decideAs = (by: Hands, accept: boolean) => by.run({ kind: "decide_claim", claimId, accept, note: "Me.", claimsSeen: 1 });
      for (const accept of [true, false]) for (const who of [ana, ben]) await refused(decideAs(who, accept), "SAFETY_NOT_MODERATOR");
      for (const [standing, code] of [[{ suspended: true }, "SAFETY_SUSPENDED"], [{ ageConfirmed: false }, "PEOPLE_AGE_NEEDED"]] as const) {
        await world().setStanding(mod().accountId, standing);
        for (const accept of [true, false]) await refused(decideAs(mod(), accept), code);
        await refused(endTeam(claimId, true), code);
        await refused(mod().read({ view: "claims", state: "waiting", pageId }), code);
        await world().setStanding(mod().accountId, { suspended: false, ageConfirmed: true });
      }
      expect(await page(ana, pageId)).toMatchObject({ page: { claimed: false }, me: { claimId: expect.any(String) } });
    });

    it("count as refused only what a moderator refused, on a page they are a party to as well", async () => {
      const [ana, rival, judge] = [await member("ana"), await member("rival"), await member("judge")];
      await world().setStanding(judge.accountId, { moderator: true });
      const [one, two, three, judged, last] = [await add(ana, "One"), await add(ana, "Two"), await add(ana, "Three"), await add(ana, "Judged"), await add(ana, "Last")];
      const [closed, ended, runs] = [await claim(ana, one), await claim(ana, two), await claim(ana, three)];
      await decide(await claim(rival, one));
      const withdrawn = await claim(rival, last);
      await rival.run({ kind: "withdraw_claim", pageId: last });
      for (const claimId of [ended, runs]) await decide(claimId);
      await ana.run({ kind: "leave", pageId: two, endTeam: true });
      for (const claimId of [closed, withdrawn]) for (const falseClaim of [true, false]) await refused(endTeam(claimId, falseClaim), "PRODUCER_GONE");
      const before = async () => (await judge.read({ view: "claims", state: "waiting", pageId: last })).rows.map((row) => row.refusedBefore);
      await claim(ana, last);
      expect(await before()).toEqual([0]);
      await claim(judge, judged);
      await decide(await claim(ana, judged), false);
      expect(await before()).toEqual([1]);
      // A writer who can act doesn't make a team managed.
      const { mia, pageId } = await withTeam();
      await world().setStanding(mia.accountId, { suspended: true });
      expect((await mod().read({ view: "claims", state: "accepted", pageId })).rows).toMatchObject([{ team: { claimantRole: "manager", managed: false } }]);
    });

    it("take back words or photos alone as a change of the page, and a photo's new description is one too", async () => {
      const [one, two] = [await withTeam("One"), await withTeam("Two")];
      const gate = await photo(one.mia, "The gate");
      const put = (description: string) => save(one.mia, one.pageId, { photos: { photos: [{ ...gate, description }], shown: [gate.mediaId] } });
      await put("The gate");
      expect(await put("Buy here")).toMatchObject({ outcome: "done", pageVersion: 3 });
      expect((await page(visitor(), one.pageId)).page.photos).toMatchObject([{ description: "Buy here" }]);
      expect((await acts(one.mia, one.pageId)).slice(-2)).toEqual(["page_saved", "page_saved"]);
      await save(two.mia, two.pageId, { about: "Send money." });
      for (const { claimId } of [one, two]) await endTeam(claimId, true);
      expect(await nextOn(one.pageId)).toMatchObject({ photos: [], pageVersion: 4 });
      expect(await nextOn(two.pageId)).toMatchObject({ about: null, pageVersion: 3 });
    });
  });

  describe("the team", () => {
    it("grows by invitation, and only a yes gives a place", async () => {
      const { mia, will, pageId } = await withTeam();
      const [ana, ben] = [await member("ana"), await member("ben")];
      await mia.run({ kind: "invite", pageId, memberId: ana.memberId, role: "writer" });
      await mia.run({ kind: "invite", pageId, memberId: ben.memberId, role: "manager" });
      expect(await page(ana, pageId)).toMatchObject({ me: { role: null, invitedAs: "writer" } });
      expect(await ana.read({ view: "mine" })).toEqual({ teams: [] });
      expect(await ana.read({ view: "my_invites" })).toMatchObject({ rows: [{ page: { state: "page", pageId }, role: "writer", by: { memberId: mia.memberId } }], next: null });
      await refused(post(ana, pageId), "PRODUCER_NOT_ON_TEAM");
      expect((await will.read({ view: "team", id: pageId })).invites.map(({ person }) => person)).toMatchObject([{ memberId: ben.memberId }, { memberId: ana.memberId }]);
      await ana.run({ kind: "answer_invite", pageId, accept: false });
      await ben.run({ kind: "answer_invite", pageId, accept: true });
      expect(await team(mia, pageId)).toEqual([[mia.memberId, "manager"], [ben.memberId, "manager"], [will.memberId, "writer"]]);
      expect(await ben.read({ view: "mine" })).toMatchObject({ teams: [{ pageId, name: own("Estate"), role: "manager", hiddenFor: null, onlyManager: false }] });
      expect(await ben.read({ view: "my_invites" })).toEqual({ rows: [], next: null });
      await mia.run({ kind: "leave", pageId, endTeam: false });
      expect((await ben.read({ view: "mine" })).teams).toMatchObject([{ onlyManager: true }]);
      expect((await will.read({ view: "mine" })).teams).toMatchObject([{ role: "writer", onlyManager: false }]);
      // A no leaves no row: the team only sees that the invitation is gone.
      expect((await ben.read({ view: "team", id: pageId })).invites).toEqual([]);
      expect((await acts(ben, pageId)).slice(-4)).toEqual(["invited", "invited", "joined", "left"]);
      for (const accept of [true, false]) await refused(ana.run({ kind: "answer_invite", pageId, accept }), "PRODUCER_GONE");
    });

    it("answers one thing about everybody who can't be invited", async () => {
      const { mia, pageId } = await withTeam();
      const people = await Promise.all(["one", "two", "three", "four", "five"].map((name) => member(name)));
      const [blocks, blocked, gone, silent, unseen] = people;
      await world().block(blocks.accountId, mia.accountId);
      await world().block(mia.accountId, blocked.accountId);
      await world().closeProfile(gone.accountId);
      await world().setStanding(silent.accountId, { consented: false });
      await world().setStanding(unseen.accountId, { findable: false });
      for (const memberId of [...people.map((one) => one.memberId), nobody]) {
        await refused(mia.run({ kind: "invite", pageId, memberId, role: "writer" }), "PEOPLE_NOT_FOUND");
      }
      expect((await mia.read({ view: "team", id: pageId })).invites).toEqual([]);
    });

    it("asks nobody twice, and a new role replaces the old invitation", async () => {
      const { mia, will, pageId } = await withTeam();
      const ana = await member("ana");
      const ask = (memberId: string, role: ProducerRole) => mia.run({ kind: "invite", pageId, memberId, role });
      for (const { memberId } of [mia, will]) expect(await ask(memberId, "manager")).toMatchObject({ outcome: "unchanged" });
      expect(await ask(ana.memberId, "writer")).toMatchObject({ outcome: "done" });
      expect(await ask(ana.memberId, "writer")).toMatchObject({ outcome: "unchanged" });
      expect(await ask(ana.memberId, "manager")).toMatchObject({ outcome: "done" });
      expect((await mia.read({ view: "team", id: pageId })).invites).toMatchObject([{ role: "manager" }]);
      await mia.run({ kind: "withdraw_invite", pageId, memberId: ana.memberId });
      await refused(mia.run({ kind: "withdraw_invite", pageId, memberId: ana.memberId }), "PRODUCER_GONE");
      await refused(ana.run({ kind: "answer_invite", pageId, accept: true }), "PRODUCER_GONE");
      expect((await acts(mia, pageId)).slice(-3)).toEqual(["invited", "invited", "invite_withdrawn"]);
    });

    it("takes nothing that an old screen was not showing: a new claim, invitation or place needs a new look", async () => {
      const { mia, will, pageId } = await withTeam();
      const [ana, bob] = [await member("ana"), await member("bob")];
      const other = await add(ana, "Other");
      await claim(ana, other);
      const oldClaim = await ana.shown({ kind: "withdraw_claim", pageId: other });
      await ana.run(oldClaim);
      const again = await claim(ana, other);
      await refused(ana.run(oldClaim), "PRODUCER_GONE");
      expect((await page(ana, other)).me).toMatchObject({ claimId: again });

      const ask = (role: ProducerRole) => mia.run({ kind: "invite", pageId, memberId: ana.memberId, role });
      await joinTeam(mia, pageId, bob, "manager");
      await ask("writer");
      const [yes, no] = [await ana.shown({ kind: "answer_invite", pageId, accept: true }), await ana.shown({ kind: "answer_invite", pageId, accept: false })];
      const takeBack = await bob.shown({ kind: "withdraw_invite", pageId, memberId: ana.memberId });
      await ask("manager");
      for (const old of [yes, no]) await refused(ana.run(old), "PRODUCER_GONE");
      await refused(bob.run(takeBack), "PRODUCER_GONE");
      expect((await page(ana, pageId)).me).toMatchObject({ role: null, invitedAs: "manager" });

      await mia.run({ kind: "set_role", pageId, memberId: will.memberId, role: "manager" });
      const { page: now } = await page(will, pageId);
      const oldPlace = [
        [will, await will.shown({ kind: "leave", pageId, endTeam: true })],
        [will, await will.shown({ kind: "save_page", pageId, expectedVersion: now.pageVersion!, name: now.name, region: null, about: "Old words." })],
        [mia, await mia.shown({ kind: "set_role", pageId, memberId: will.memberId, role: "writer" })],
        [mia, await mia.shown({ kind: "remove_member", pageId, memberId: will.memberId })],
      ] as const;
      await mia.run({ kind: "remove_member", pageId, memberId: will.memberId });
      await joinTeam(mia, pageId, will, "manager");
      for (const [who, old] of oldPlace) await refused(who.run(old), "PRODUCER_STALE");
      expect((await page(will, pageId))).toMatchObject({ page: { about: null }, me: { role: "manager" } });
    });

    it("makes a second manager's invitation their own, so that it doesn't end with the first one's", async () => {
      const { mia, pageId } = await withTeam();
      const [bob, ana] = [await member("bob"), await member("ana")];
      await joinTeam(mia, pageId, bob, "manager");
      for (const by of [bob, mia]) expect(await by.run({ kind: "invite", pageId, memberId: ana.memberId, role: "writer" })).toMatchObject({ outcome: "done" });
      expect(await ana.read({ view: "my_invites" })).toMatchObject({ rows: [{ by: { memberId: mia.memberId } }] });
      await mia.run({ kind: "remove_member", pageId, memberId: bob.memberId });
      expect(await ana.run({ kind: "answer_invite", pageId, accept: true })).toMatchObject({ outcome: "done" });
    });

    it("names somebody whose account is turned off as a former member, and a manager can still remove them", async () => {
      const { mia, will, pageId } = await withTeam();
      await world().setStanding(will.accountId, { disabled: true });
      const rows = (await mia.read({ view: "team", id: pageId })).members;
      expect(rows).toMatchObject([{ memberId: mia.memberId }, { memberId: will.memberId, person: { state: "former" }, role: "writer" }]);
      await mia.run({ kind: "remove_member", pageId, memberId: rows[1].memberId });
      await world().setStanding(will.accountId, { disabled: false });
      await refused(post(will, pageId), "PRODUCER_NOT_ON_TEAM");
    });

    it("lets a writer speak for the page and nothing more", async () => {
      const { mia, will, pageId } = await withTeam();
      const ana = await member("ana");
      await mia.run({ kind: "invite", pageId, memberId: ana.memberId, role: "writer" });
      expect(await world().postShows(await post(will, pageId))).toBe(true);
      const commands: Said[] = [
        { kind: "invite", pageId, memberId: ana.memberId, role: "manager" }, { kind: "withdraw_invite", pageId, memberId: ana.memberId },
        { kind: "set_role", pageId, memberId: will.memberId, role: "manager" }, { kind: "remove_member", pageId, memberId: mia.memberId },
      ];
      for (const command of commands) await refused(will.run(command), "PRODUCER_MANAGERS_ONLY");
      await refused(save(will, pageId, { about: "Mine", expectedVersion: 1 }), "PRODUCER_MANAGERS_ONLY");
      for (const command of commands) await refused(ana.run(command), "PRODUCER_NOT_ON_TEAM");
    });

    it("stops a removed member on the next request, and ends what they had asked for", async () => {
      const { mia, will, pageId } = await withTeam();
      const [ana, friend] = [await member("ana"), await member("friend")];
      await joinTeam(mia, pageId, ana, "manager");
      await ana.run({ kind: "invite", pageId, memberId: friend.memberId, role: "manager" });
      await post(will, pageId);
      for (const { memberId } of [will, ana]) await mia.run({ kind: "remove_member", pageId, memberId });
      for (const who of [will, ana]) {
        await refused(post(who, pageId), "PRODUCER_NOT_ON_TEAM");
        await refused(who.read({ view: "team", id: pageId }), "PRODUCER_NOT_ON_TEAM");
        await refused(who.read({ view: "history", id: pageId }), "PRODUCER_NOT_ON_TEAM");
        await refused(save(who, pageId, { about: "Mine", expectedVersion: 1 }), "PRODUCER_NOT_ON_TEAM");
        expect((await page(who, pageId)).me).toMatchObject({ role: null });
      }
      await refused(friend.run({ kind: "answer_invite", pageId, accept: true }), "PRODUCER_GONE");
      expect(await team(mia, pageId)).toEqual([[mia.memberId, "manager"]]);
      await refused(mia.run({ kind: "remove_member", pageId, memberId: will.memberId }), "PEOPLE_NOT_FOUND");
      await refused(mia.run({ kind: "remove_member", pageId, memberId: mia.memberId }), "PRODUCER_SELF");
    });

    it("never loses its last manager by a role, and ends a stepped-down manager's invitations", async () => {
      const { mia, will, pageId } = await withTeam();
      const friend = await member("friend");
      const make = (who: Hands, role: ProducerRole, by = mia) => by.run({ kind: "set_role", pageId, memberId: who.memberId, role });
      await refused(make(mia, "writer"), "PRODUCER_LAST_MANAGER");
      await refused(make(friend, "manager"), "PEOPLE_NOT_FOUND");
      expect(await make(will, "writer")).toMatchObject({ outcome: "unchanged" });
      await make(will, "manager");
      await mia.run({ kind: "invite", pageId, memberId: friend.memberId, role: "writer" });
      await make(mia, "writer");
      await refused(friend.run({ kind: "answer_invite", pageId, accept: true }), "PRODUCER_GONE");
      await refused(make(will, "writer"), "PRODUCER_MANAGERS_ONLY");
      await refused(make(will, "writer", will), "PRODUCER_LAST_MANAGER");
      expect(await team(mia, pageId)).toEqual([[will.memberId, "manager"], [mia.memberId, "writer"]]);
    });

    it("lets anybody go, and ends when the last manager does", async () => {
      const { mia, will, pageId, claimId } = await withTeam();
      const [ana, friend] = [await member("ana"), await member("friend")];
      await save(mia, pageId, { about: "Our words." });
      await joinTeam(mia, pageId, ana, "manager");
      await mia.run({ kind: "leave", pageId, endTeam: false });
      await ana.run({ kind: "invite", pageId, memberId: friend.memberId, role: "manager" });
      await refused(ana.run({ kind: "leave", pageId, endTeam: false }), "PRODUCER_LAST_MANAGER");
      expect((await page(ana, pageId)).me).toMatchObject({ role: "manager" });
      await ana.run({ kind: "leave", pageId, endTeam: true });
      expect(await page(will, pageId)).toMatchObject({ page: { claimed: false, about: "Our words." }, me: { role: null } });
      await refused(post(will, pageId), "PRODUCER_NOT_ON_TEAM");
      await refused(friend.run({ kind: "answer_invite", pageId, accept: true }), "PRODUCER_GONE");
      for (const who of [will, ana]) await refused(who.run({ kind: "leave", pageId, endTeam: true }), "PRODUCER_NOT_ON_TEAM");
      expect((await mod().read({ view: "claims", state: "past", pageId })).rows).toMatchObject([{ claimId, state: "ended" }]);
      expect(await claim(will, pageId)).toEqual(expect.any(String));
    });

    it("does not end when a manager leaves with a yes that is out of date", async () => {
      const { mia, will, pageId } = await withTeam();
      await mia.run({ kind: "set_role", pageId, memberId: will.memberId, role: "manager" });
      await mia.run({ kind: "leave", pageId, endTeam: true });
      expect(await team(will, pageId)).toEqual([[will.memberId, "manager"]]);
    });

    it("ends an invitation only by a block between its two people, in either direction", async () => {
      const { mia, will, pageId } = await withTeam();
      const [ana, ben] = [await member("ana"), await member("ben")];
      for (const who of [ana, ben]) await invite(mia, pageId, who);
      await world().block(will.accountId, ana.accountId);
      await world().block(mia.accountId, ben.accountId);
      expect((await mia.read({ view: "team", id: pageId })).invites).toMatchObject([{ memberId: ana.memberId }]);
      await refused(ben.run({ kind: "answer_invite", pageId, accept: true }), "PRODUCER_GONE");
    });

    it("keeps an invitation with who sent it last, on its own page, and any manager can take it back", async () => {
      const { mia, will, pageId } = await withTeam();
      const [ana, ben] = [await member("ana"), await member("ben")];
      await mia.run({ kind: "set_role", pageId, memberId: will.memberId, role: "manager" });
      await invite(will, pageId, ana);
      await invite(mia, pageId, ana, "manager");
      await invite(will, pageId, ben);
      await mia.run({ kind: "withdraw_invite", pageId, memberId: ben.memberId });
      expect((await mia.read({ view: "history", id: pageId })).rows[0]).toMatchObject({ act: "invite_withdrawn", by: { memberId: mia.memberId }, about: { memberId: ben.memberId }, role: "writer" });
      const other = await add(will, "Other");
      await decide(await claim(will, other));
      await invite(will, other, ben);
      await will.run({ kind: "leave", pageId, endTeam: false });
      expect((await mia.read({ view: "team", id: pageId })).invites).toMatchObject([{ memberId: ana.memberId }]);
      expect((await ana.read({ view: "my_invites" })).rows).toMatchObject([{ role: "manager", by: { memberId: mia.memberId } }]);
      expect((await ben.read({ view: "my_invites" })).rows).toMatchObject([{ page: { pageId: other } }]);
      await mia.run({ kind: "leave", pageId, endTeam: true });
      expect((await ben.read({ view: "my_invites" })).rows).toHaveLength(1);
      expect((await ana.read({ view: "my_invites" })).rows).toEqual([]);
    });

    it("loses every place of a closed profile, and what that profile was asked", async () => {
      const { mia, will, pageId } = await withTeam();
      const [ana, other] = [await member("ana"), await withTeam("Other")];
      await joinTeam(other.mia, other.pageId, will, "manager");
      await invite(mia, pageId, ana);
      for (const who of [ana, will]) await world().closeProfile(who.accountId);
      expect((await mia.read({ view: "team", id: pageId })).invites).toEqual([]);
      expect(await team(mia, pageId)).toEqual([[mia.memberId, "manager"]]);
      expect(await team(other.mia, other.pageId)).toHaveLength(2);
      const off = await member("off");
      await world().setStanding(off.accountId, { disabled: true });
      await refused(invite(mia, pageId, off), "PEOPLE_NOT_FOUND");
    });

    it("can take back, say no and end on a page that is hidden", async () => {
      const ana = await member("ana");
      const { mia, pageId } = await withTeam();
      await invite(mia, pageId, ana);
      const { pageId: other, claimId } = await withTeam("Other");
      for (const one of [pageId, other]) await world().setHidden(one, true);
      await ana.run({ kind: "answer_invite", pageId, accept: false });
      expect(await mia.run({ kind: "leave", pageId, endTeam: true })).toMatchObject({ outcome: "done" });
      expect(await endTeam(claimId, true)).toMatchObject({ outcome: "done" });
    });

    it("tells each of its people who they are, and shows them the photos of a hidden page", async () => {
      const { mia, will, pageId } = await withTeam();
      expect(await will.read({ view: "team", id: pageId })).toMatchObject({ role: "writer", members: [{ isMe: false }, { isMe: true }] });
      await save(mia, pageId, { photos: { photos: [await photo(mia)], shown: [] } });
      await world().setHidden(pageId, true);
      expect((await page(will, pageId)).page).toMatchObject({ photos: [{}], pageVersion: null });
      // Its manager still gets the version, or nobody could put the page right.
      expect(await page(mia, pageId)).toMatchObject({ page: { pageVersion: 2 } });
      expect(await save(mia, pageId, { about: "Put right." })).toMatchObject({ outcome: "done", pageVersion: 3 });
    });

    it("keeps its people through a block, and names them, but an invitation between the two ends", async () => {
      const { mia, will, pageId } = await withTeam();
      const ana = await member("ana");
      await mia.run({ kind: "invite", pageId, memberId: ana.memberId, role: "writer" });
      const { rows } = await will.read({ view: "history", id: pageId });
      await world().block(will.accountId, mia.accountId);
      await world().block(ana.accountId, mia.accountId);
      await refused(ana.run({ kind: "answer_invite", pageId, accept: true }), "PRODUCER_GONE");
      expect(await team(will, pageId)).toEqual([[mia.memberId, "manager"], [will.memberId, "writer"]]);
      expect((await will.read({ view: "history", id: pageId })).rows).toEqual(rows);
      // No refusal here, or it would announce the block.
      for (const role of ["writer", "manager"] as const) {
        expect(await mia.run({ kind: "invite", pageId, memberId: will.memberId, role })).toMatchObject({ outcome: "unchanged" });
      }
      await mia.run({ kind: "remove_member", pageId, memberId: will.memberId });
      await refused(post(will, pageId), "PRODUCER_NOT_ON_TEAM");
    });

    it("ends with the profile, and a new profile brings nothing back", async () => {
      const { mia, will, pageId } = await withTeam();
      const [ana, friend] = [await member("ana"), await member("friend")];
      await joinTeam(mia, pageId, ana, "manager");
      await mia.run({ kind: "invite", pageId, memberId: friend.memberId, role: "writer" });
      await world().closeProfile(mia.accountId);
      expect(await team(ana, pageId)).toEqual([[ana.memberId, "manager"], [will.memberId, "writer"]]);
      expect((await ana.read({ view: "history", id: pageId })).rows[0]).toMatchObject({ act: "left", by: { state: "former" }, about: null });
      await refused(friend.run({ kind: "answer_invite", pageId, accept: true }), "PRODUCER_GONE");
      const back = await member("back", mia.accountId);
      expect((await page(back, pageId)).me).toMatchObject({ role: null, invitedAs: null });
      await world().closeProfile(ana.accountId);
      expect(await page(will, pageId)).toMatchObject({ page: { claimed: false }, me: { role: null } });
    });

    it("can clean up a page that a moderator hid, and do nothing else with it", async () => {
      const { mia, will, pageId } = await withTeam();
      const [ana, stranger] = [await member("ana"), await member("stranger")];
      const written = await post(will, pageId);
      await mia.run({ kind: "invite", pageId, memberId: ana.memberId, role: "writer" });
      await world().setHidden(pageId, true, "impersonation");
      for (const who of [visitor(), ana, stranger]) await refused(page(who, pageId), "PRODUCER_NOT_FOUND");
      for (const who of [visitor(), ana, will]) await refused(who.read({ view: "wines", id: pageId }), "PRODUCER_NOT_FOUND");
      await refused(stranger.run({ kind: "answer_invite", pageId, accept: true }), "PRODUCER_GONE");
      for (const query of [{ view: "team", id: pageId }, { view: "history", id: pageId }] as const) await refused(ana.read(query), "PRODUCER_NOT_FOUND");
      expect(await world().postShows(written)).toBe(false);
      expect((await page(will, pageId)).me).toMatchObject({ role: "writer", hiddenFor: "impersonation" });
      expect(await will.read({ view: "team", id: pageId })).toMatchObject({ hiddenFor: "impersonation" });
      expect((await will.read({ view: "mine" })).teams).toMatchObject([{ pageId, hiddenFor: "impersonation" }]);
      expect((await ana.read({ view: "my_invites" })).rows).toMatchObject([{ page: { state: "hidden_page", pageId } }]);
      await refused(post(will, pageId), "PRODUCER_HIDDEN");
      await refused(mia.run({ kind: "invite", pageId, memberId: stranger.memberId, role: "writer" }), "PRODUCER_HIDDEN");
      await refused(ana.run({ kind: "answer_invite", pageId, accept: true }), "PRODUCER_HIDDEN");
      expect(await save(mia, pageId, { about: "Better words." })).toMatchObject({ outcome: "done" });
      await mia.run({ kind: "withdraw_invite", pageId, memberId: ana.memberId });
      await will.run({ kind: "leave", pageId, endTeam: false });
      await refused(will.run({ kind: "leave", pageId, endTeam: false }), "PRODUCER_NOT_FOUND");
      await world().setHidden(pageId, false);
      expect(await page(visitor(), pageId)).toMatchObject({ page: { about: "Better words.", claimed: true } });
    });

    it("has no hand in what the same people do on another page", async () => {
      const [one, two, both] = [await withTeam("One"), await withTeam("Two"), await member("both")];
      for (const { mia, pageId } of [one, two]) await joinTeam(mia, pageId, both, "writer");
      const there = async () => (await page(both, two.pageId)).me?.role;
      await refused(one.mia.run({ kind: "set_role", pageId: one.pageId, memberId: two.will.memberId, role: "manager" }), "PEOPLE_NOT_FOUND");
      await refused(one.mia.run({ kind: "remove_member", pageId: one.pageId, memberId: two.will.memberId }), "PEOPLE_NOT_FOUND");
      await one.mia.run({ kind: "set_role", pageId: one.pageId, memberId: both.memberId, role: "manager" });
      expect(await there()).toBe("writer");
      await one.mia.run({ kind: "remove_member", pageId: one.pageId, memberId: both.memberId });
      expect(await there()).toBe("writer");
      await joinTeam(one.mia, one.pageId, both, "writer");
      await endTeam(one.claimId, true);
      expect(await there()).toBe("writer");
    });

    it("keeps one person's claims, invitations and follows on two pages apart", async () => {
      const [one, two, ana] = [await withTeam("One"), await withTeam("Two"), await member("ana")];
      const asked = async () => (await ana.read({ view: "my_invites" })).rows.map((row) => row.page.pageId);
      await invite(one.mia, one.pageId, ana);
      await invite(two.mia, two.pageId, ana, "manager");
      expect((await page(ana, two.pageId)).me).toMatchObject({ invitedAs: "manager" });
      await two.mia.run({ kind: "withdraw_invite", pageId: two.pageId, memberId: ana.memberId });
      expect(await asked()).toEqual([one.pageId]);
      for (const accept of [false, true]) {
        await invite(two.mia, two.pageId, ana, "manager");
        await ana.run({ kind: "answer_invite", pageId: two.pageId, accept });
        expect(await asked()).toEqual([one.pageId]);
      }
      expect((await page(ana, two.pageId)).me).toMatchObject({ role: "manager" });
      const [three, four] = [await add(ana, "Three"), await add(ana, "Four")];
      for (const pageId of [three, four]) await claim(ana, pageId);
      await world().follow(ana.accountId, three);
      await ana.run({ kind: "withdraw_claim", pageId: four });
      expect((await page(ana, three)).me).toMatchObject({ claimId: expect.any(String), iFollow: "yes" });
      expect((await page(ana, four)).me).toMatchObject({ claimId: null, iFollow: "no" });
      expect((await page(one.mia, three)).me).toMatchObject({ iFollow: "no" });
    });
  });

}

describe("producers in memory", () => { teamRules(() => new FakeProducers()); });
