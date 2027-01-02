import { COUNT_PROPOSAL_KIND, type AnyProposalKind, type ProposalKind } from "@/domains/agents/proposal";

/** The source of truth for docs/agent/action-map.md. The document is rendered from this file. */

export type WriteMethod = "POST" | "PUT" | "PATCH" | "DELETE" | "server action";
export type Change = "stock" | "money" | "permissions" | "catalog" | "other";

export type ActionRow = Readonly<{
  action: string;
  handler: string;
  method: WriteMethod;
  changes: readonly Change[];
  domainFunction: string;
  pages: string;
  assistantCanPropose: boolean;
  /** Typed from ALL_PROPOSAL_KINDS, the kinds the proposal domain accepts. Empty exactly when assistantCanPropose is false. */
  kinds: readonly AnyProposalKind[];
  note: string;
}>;

export type TransportUser = Readonly<{ file: string; reason: string }>;

/** A folder (path under src/ ending in "/") or one file (path under src/ without it) whose write files are outside the map on purpose, with the reason. */
export type OutsideEntry = Readonly<{ prefix: string; reason: string }>;

const ASSISTANT_BOTH: readonly ProposalKind[] = ["receive.commit", "receive.commit_prepared_cost"];

export const actionRows: readonly ActionRow[] = [
  { action: "Receive a delivery", handler: "src/app/api/pilot/receiving/route.ts", method: "POST", changes: ["stock", "money"],
    domainFunction: "`receive`, `createStockLedgerAdapter` (`pilot_commit_receipt`); `commitPreparedCost` (`pilot_commit_prepared_receiving_cost`)",
    pages: "`/pilot/receiving`", assistantCanPropose: false, kinds: [],
    note: "A person's direct commit. The assistant proposes the same two kinds through `agent/proposals`." },
  { action: "Correct or replace a receipt", handler: "src/app/api/pilot/receiving/correction/route.ts", method: "POST", changes: ["stock"],
    domainFunction: "`correct`, `replaceReceipt`", pages: "`/pilot/receiving`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Suggest wines for a delivery list", handler: "src/app/api/pilot/receiving/match/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`matchDeliveryRows`", pages: "`/pilot/receiving`", assistantCanPropose: false, kinds: [], note: "Read in effect; no database write seen." },
  { action: "Save a private cost draft", handler: "src/app/api/pilot/receiving/cost-draft/route.ts", method: "POST", changes: ["money"],
    domainFunction: "`writeCostRecord` (`pilot_write_receiving_cost_draft`)", pages: "`/pilot/receiving`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Begin or commit a count", handler: "src/app/api/pilot/count/route.ts", method: "POST", changes: ["stock"],
    domainFunction: "`physicalPost`, `commitPhysicalRequest`", pages: "`/pilot/count`, `/pilot/service`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Record service or materialize", handler: "src/app/api/pilot/service/route.ts", method: "POST", changes: ["stock"],
    domainFunction: "`physicalPost`, `commitPhysicalRequest`", pages: "`/pilot/service`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Create or move a place", handler: "src/app/api/pilot/places/route.ts", method: "POST", changes: ["catalog", "stock"],
    domainFunction: "`commitVenuePlace` (`pilot_commit_venue_place`)", pages: "`/pilot/service`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Add, move or identify a bottle", handler: "src/app/api/pilot/collection/route.ts", method: "POST", changes: ["catalog", "stock"],
    domainFunction: "`commitCollection` (`pilot_commit_collection`)", pages: "`/pilot/collection`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Save a bottle photo", handler: "src/app/api/pilot/collection/photo/route.ts", method: "POST", changes: ["catalog"],
    domainFunction: "`prepareCollectionPhoto`, `commitCollection`", pages: "`/pilot/collection`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Post POS depletion", handler: "src/app/api/pilot/pos/route.ts", method: "POST", changes: ["stock"],
    domainFunction: "`commitPos` (`pilot_commit_pos`)", pages: "`/pilot/count`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Import POS sales", handler: "src/app/api/pilot/pos/import/route.ts", method: "POST", changes: ["stock", "catalog"],
    domainFunction: "`commitPosImport`, `commitPosImportV2` (`pilot_commit_pos_import`)", pages: "`/pilot/count`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Map a POS item to a wine", handler: "src/app/api/pilot/pos/mappings/route.ts", method: "POST", changes: ["catalog"],
    domainFunction: "`commitPosMapping` (`pilot_commit_pos_mapping`)", pages: "`/pilot/count`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Assert wine facts", handler: "src/app/api/pilot/discovery/facts/route.ts", method: "POST", changes: ["catalog"],
    domainFunction: "`commitWineAssertion` (`pilot_assert_wine_facts`)", pages: "`/pilot/discovery`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Ask for stock advice", handler: "src/app/api/pilot/discovery/advice/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`evaluateStockAdvice`", pages: "`/pilot/discovery`", assistantCanPropose: false, kinds: [], note: "Read in effect; no database write seen." },
  { action: "Recheck advice candidates", handler: "src/app/api/pilot/discovery/recheck/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`readAdviceCandidates`", pages: "`/pilot/discovery`", assistantCanPropose: false, kinds: [], note: "Read in effect; no database write seen." },
  { action: "Sign in", handler: "src/app/api/pilot/session/route.ts", method: "POST", changes: ["permissions"],
    domainFunction: "Supabase `createClient`", pages: "`/login` (`src/app/login/password-form.tsx`), `/pilot`", assistantCanPropose: false, kinds: [], note: "Sets the session cookie." },
  { action: "Sign out", handler: "src/app/api/pilot/session/route.ts", method: "DELETE", changes: ["permissions"],
    domainFunction: "`endSessions`, `clearSessionCookies`", pages: "`/pilot`, `/pilot/account`, and the settings menu on every `/pilot` page", assistantCanPropose: false, kinds: [],
    note: "Ends this device's session, or with `scope=everywhere` every session of the account, then clears the session cookie." },
  { action: "Change your password", handler: "src/app/api/pilot/account/password/route.ts", method: "POST", changes: ["permissions"],
    domainFunction: "`setPassword`, `endSessions`", pages: "`/pilot/account`", assistantCanPropose: false, kinds: [],
    note: "The signed-in person's own password only, after checking the current one. Signs out their other devices." },
  { action: "Ask for a password link", handler: "src/app/api/pilot/session/recovery/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`recoveryRequestRoute` (Supabase `resetPasswordForEmail`)", pages: "`/login/forgot`", assistantCanPropose: false, kinds: [], note: "Signed-out person; the same answer for every address." },
  { action: "Set a new password", handler: "src/app/api/pilot/session/recovery/password/route.ts", method: "POST", changes: ["permissions"],
    domainFunction: "Supabase `verifyOtp`, `setPassword`, `endSessions`", pages: "`/login/reset`", assistantCanPropose: false, kinds: [], note: "Uses up the link and sets the password in one request; keeps nothing, signs the account out everywhere and this browser out." },
  { action: "Create a restaurant", handler: "src/app/api/pilot/setup/route.ts", method: "POST", changes: ["permissions", "other"],
    domainFunction: "`createRestaurant` (`pilot_setup_create_restaurant`)", pages: "`/pilot/setup`", assistantCanPropose: false, kinds: [],
    note: "Person action; one business, its first venue and places, and the creator's owner access. Keyed for retries." },
  { action: "Add or rename a venue", handler: "src/app/api/pilot/setup/venues/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`addVenue`, `updateVenue` (`pilot_setup_add_venue`, `pilot_setup_update_venue`)", pages: "`/pilot/setup`", assistantCanPropose: false, kinds: [], note: "Owner only." },
  { action: "Add wines to the list", handler: "src/app/api/pilot/setup/wines/route.ts", method: "POST", changes: ["catalog"],
    domainFunction: "`addWines` (`pilot_setup_add_wines`)", pages: "`/pilot/setup`", assistantCanPropose: false, kinds: [], note: "Owner only; up to 200 wines, approved at one venue." },
  { action: "Bring in a cellar from a file", handler: "src/app/api/pilot/setup/cellar-import/route.ts", method: "POST", changes: ["stock", "money", "catalog"],
    domainFunction: "`importCellar` (`pilot_import_cellar`)", pages: "`/pilot/setup`", assistantCanPropose: false, kinds: [], note: "Owner only; up to 200 rows a send, each a listed wine and one delivery. A row sent again adds nothing." },
  { action: "Change a venue's settings", handler: "src/app/api/pilot/setup/venue-settings/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`saveVenueSettings` (`pilot_setup_save_venue_settings`)", pages: "`/pilot/setup/venue`", assistantCanPropose: false, kinds: [], note: "Owner only; time zone, start of day and currency." },
  { action: "Give or change access", handler: "src/app/api/pilot/team/route.ts", method: "POST", changes: ["permissions"],
    domainFunction: "`setTeamAccess` (`pilot_team_set_access`)", pages: "`/pilot/team`", assistantCanPropose: false, kinds: [], note: "Owner only; existing accounts by email." },
  { action: "Remove access", handler: "src/app/api/pilot/team/revoke/route.ts", method: "POST", changes: ["permissions"],
    domainFunction: "`revokeTeamAccess` (`pilot_team_revoke`)", pages: "`/pilot/team`", assistantCanPropose: false, kinds: [], note: "Owner only; never the last owner." },
  { action: "Make a member account, join, change one's own profile, follow someone, or leave", handler: "src/app/api/pilot/people/route.ts", method: "POST", changes: ["permissions", "other"],
    domainFunction: "`createDoor` (`open_member_signup`, Supabase `admin.createUser`, `join_terroir`); `createMember` (`join_terroir`, `save_member_profile`, `confirm_member_age`, `set_member_consent`, `follow_member`, `unfollow_member`, `answer_follow`, `remove_follower`); `leaveTerroir` (`close_membership`, Supabase `admin.deleteUser`); `clearSessionCookies`",
    pages: "`/pilot/people/join`, `/pilot/people/me`, `/pilot/people`", assistantCanPropose: false, kinds: [],
    note: "Person action. `create_account` writes the announced account id and an Auth account without a restaurant, then joins it in a session that it ends itself. `join` writes the signed-in person's profile, age answer, agreement to the member terms, personal cellar and their own access to it. `save_profile` writes their name and who can see it, `confirm_age` and `set_consent` add one answer. `follow`, `unfollow`, `answer_follow` and `remove_follower` write only the follow between that person and one other. `delete_account` checks the current password, closes the profile, with which the name, the follows, the requests and the stored answers of earlier commands go, soft-deletes an account that joining made and no restaurant uses, and signs this browser out." },
  { action: "Block, mute or report someone, or decide a report as a moderator", handler: "src/app/api/pilot/safety/route.ts", method: "POST", changes: ["permissions", "other"],
    domainFunction: "`createContact` (`set_member_contact`, `report_content`, `decide_case`)", pages: "`/pilot/people`, `/pilot/safety`, `/pilot/safety/desk`, and the block and report buttons on other consumer pages", assistantCanPropose: false, kinds: [],
    note: "Person action. `block`, `unblock`, `mute` and `unmute` write only the signed-in person's own list, and a block also ends follows and waiting requests between the two. `report` adds one report with a copy of the reported words. `decide` is for a moderator alone: it adds one decision to a case, which can hide what was reported, or warn or suspend the person who wrote it, and tells them." },
  { action: "Add a wine page or a vintage, link one's own wine to a page, ask to join two pages of one wine, or decide that or check a page as a moderator", handler: "src/app/api/pilot/wines/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createWineCommands` (`add_wine_page`, `add_wine_vintage`, `link_own_wine`, `unlink_own_wine`, `suggest_wine_merge`, `decide_wine_merge`, `check_wine_page`)", pages: "`/pilot/wines`", assistantCanPropose: false, kinds: [],
    note: "Person action. `add_wine` and `add_vintage` add a page that everyone can read, or a vintage to one, and need a joined member. `link` and `unlink` write only which page one of the person's own wines, or of a restaurant whose stock they manage, belongs to. `add_wine` can take an entry of the X-Wines catalog, whose names, facts and vintages the page then gets. `suggest_merge` is a joined member's word that two pages are the same wine. `decide_merge` and `check_wine` are for a moderator alone. A yes points the page that goes at the one that stays, which gets the vintages it lacks, and nothing takes that back. A check keeps the facts of a page that were right and takes away those that were wrong. Adding a wine from LWIN answers 503 until there is a catalog to add it from." },
  { action: "Have the photo of a label read into words", handler: "src/app/api/pilot/label/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`readLabelPhoto` (`start_label_reading`)", pages: "`/pilot/label` (no camera while no reader is set up)", assistantCanPropose: false, kinds: [],
    note: "Person action. No reader is set up, so it refuses every photo with LABEL_READER_OFF and writes nothing. With one it would write one row for the hourly limit: the signed-in member, `read_label` and the time. The photo and its words are kept nowhere." },
  { action: "Start, change or close a club, join or leave one, or say who is in it and who runs it", handler: "src/app/api/pilot/clubs/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createClubsCommands` (`write_club`)", pages: "`/pilot/clubs`, `/pilot/clubs/club`, `/pilot/people`", assistantCanPropose: false, kinds: [],
    note: "Person action. `start_club` adds a club with its words, its photos and the person as its first organiser. `save_club` changes the words, the photos and who may open the club, and is an organiser's; a club that turns private loses its waiting requests. `close_club` ends a club for good, with its requests, invites and offers of the role, and is for the organiser who took the role first. `join_club` writes one's own place, or a request for one where an organiser decides, and `leave_club` takes it away. `admit_person` lets in or invites one person. `remove_person` puts one out, also one who left in the last 30 days, or turns a request down, and both last until that person says yes to a new invite; or it takes an invite back. The two commands are an organiser's. `set_role` offers the role of organiser or takes it back, and is also one's own yes or no to an offer and the way to give the role up. Starting, changing, joining, letting in, inviting, and offering or accepting the role need a joined member and are refused while a moderator's switch for clubs is off. A place that ended is kept for 30 days, for reports. An invite, an offer, a request or a yes to one can give the person it is for a notice. Each command also keeps its answer, so that a repeated request gets the same one. Closing a club also cancels its tastings that haven't ended and shows the covered wines of those that have started, and whoever leaves or is put out loses their seat in the ones that haven't. Everything else about tastings has a route of its own. Every command answers 503 until the database has `write_club`." },
  { action: "Plan, change or cancel a tasting, say who comes, list and show its wines, or write a note about one", handler: "src/app/api/pilot/clubs/events/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createEventsCommands` (`write_club_event`)", pages: "`/pilot/clubs`, `/pilot/clubs/event`", assistantCanPropose: false, kinds: [],
    note: "Person action. `plan_event` adds a tasting to a club, `save_event` changes it until it starts, and `cancel_event` ends it for good and shows the covered wines of one that has started. `save_wines` writes which wines are on its list and in which order, and `show_wines` shows covered ones. `keep_out` keeps one member out of a tasting, with the seat they had, or lets them answer again; after the start that gives the seat back. All six are an organiser's. `answer_event` takes one's own seat, waits for one or gives it up. Whenever a seat comes free before the start, it goes to whoever waited longest and whose account isn't turned off. `save_note` and `delete_note` write and take away one's own note about one wine, which counts in no average. Planning, changing, listing and showing wines, saying yes and writing a note need a joined member and are refused while a moderator's switch for tastings or for notes is off. A new time or place, a cancelled tasting and a seat that came free can give the people it is for a notice. Each command also keeps its answer, so that a repeated request gets the same one. A wine on the list is a page of the catalog, so none of this touches a cellar or a stock record." },
  { action: "Write a post or a comment, take one's own back, or close a post to fewer readers", handler: "src/app/api/pilot/feed/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createFeedCommands` (`create_post`, `delete_post`, `change_audience`, `add_comment`, `delete_comment`)", pages: "`/pilot/feed`, `/pilot/feed/post`, `/pilot/producers`", assistantCanPropose: false, kinds: [],
    note: "Person action. `create_post` adds one post with its photos and the wines it names, for the readers its author chose, and `add_comment` one comment below a post that its writer can see. Both need a joined member and are refused while a moderator's switch for posts or comments is off. `delete_post` and `delete_comment` take away one's own words and photos. `change_audience` can only choose fewer readers. Whoever is on the team of a producer's page can also post as the page, and its managers can delete such a post. Each of the two writes a row of the team's history. A page's post has no photos, and its readers can't be changed yet. Each command also keeps its answer, so that a repeated request gets the same one. Changing a post's words, photos or wines, likes, and following a producer's page are refused until they have a database function." },
  { action: "Write a private message, answer or leave a chat, take one's own message back, or mark notices as seen", handler: "src/app/api/pilot/inbox/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createInboxCommands` (`send_message`, `accept_chat`, `leave_chat`, `delete_message`, `mark_chat_seen`, `mark_notices_seen`)", pages: "`/pilot/inbox`, `/pilot/inbox/chat`", assistantCanPropose: false, kinds: [],
    note: "Person action. `send` adds one message with its photos to the chat between two members, and opens that chat when there is none. To somebody who doesn't follow the writer it is a request: one message until they say yes. It needs a joined member and is refused while a moderator's switch for messages is off. `accept` says yes to a request. `leave` says no, or ends the chat for the person who leaves. `delete` takes away one's own words and photos. `seen` and `notices_seen` move the mark of how far the person has read a chat or their notices. Each of the others also keeps its answer, so that a repeated request gets the same one." },
  { action: "Mark a lesson as done or not done, or write, change or remove a lesson as a moderator or for a producer's page", handler: "src/app/api/pilot/learn/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createLearnCommands` (`save_lesson_progress`, `write_lesson`)", pages: "`/pilot/learn`, `/pilot/learn/lesson`", assistantCanPropose: false, kinds: [],
    note: "Person action. `finish` and `unfinish` write only which lessons the signed-in person finished, which nobody else can see. `publish`, `revise` and `remove` are a new lesson, a new version of one, or the end of one with the words of all its versions. A moderator writes for Terroir. The team that runs a producer's page writes for that page, and changes or removes what each of them wrote, a manager also what a colleague wrote; migration 0243 adds this, and before it `write_lesson` refuses a lesson by a page. The first two are refused while the switch for lessons is off, and for a page also while the one for producer pages is off or a moderator hides the page. Whatever changes a page's lessons also writes a row of its team's history. Each command also keeps its answer, so that a repeated request gets the same one." },
  { action: "Add a producer's page, claim it, run its team and change its words, or decide a claim as a moderator", handler: "src/app/api/pilot/producers/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createProducerCommands` (`write_producer`)", pages: "`/pilot/producers`, `/pilot/producers/manage`", assistantCanPropose: false, kinds: [],
    note: "Person action. `add_page` adds a page that everyone can read, with a name and a country. `claim` and `withdraw_claim` write or take back one's own claim on a page. `save_page` changes the words of a page for its managers. `invite`, `withdraw_invite`, `set_role` and `remove_member` are a manager's. `answer_invite` and `leave` are a person's own, and when the last manager leaves, the team ends. `decide_claim` and `end_team` are for a moderator alone, who is no party to the page: a yes starts a team, and a claim found false takes away what its team wrote on the page. Adding, claiming, changing and inviting are refused while the switch for producer pages is off. Each act for a page also writes a row of its team's history, and each command keeps its answer, so that a repeated request gets the same one. Photos on a page are refused, and nobody can answer messages as a page yet. Posting as a page is a command of the feed." },
  { action: "Write, change or delete one's own review of a wine, or add or delete a price one saw", handler: "src/app/api/pilot/reviews/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createReviewsCommands` (`write_wine_review`, `write_wine_price`)", pages: "`/pilot/wines`", assistantCanPropose: false, kinds: [],
    note: "Person action. `write_review` writes one's own stars and words about a wine or one of its vintages, for the readers one chose, and a change keeps the version before it for its writer. `add_price` adds what one bottle cost, where and on which day; readers are not told who added it. Both need a joined member and are refused while a moderator's switch for reviews or prices is off. `delete_review` and `delete_price` take away one's own, with every earlier version. Each command also keeps its answer, so that a repeated request gets the same one. None of it touches a cellar, a stock record or a price in a restaurant." },
  { action: "Watch a wine, stop watching it, or mark its story as read", handler: "src/app/api/pilot/story/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createStoryCommands` (`set_wine_watch`, `mark_story_read`)", pages: "`/pilot/story`, `/pilot/wines`", assistantCanPropose: false, kinds: [],
    note: "Person action. `watch` and `unwatch` write only which wines the signed-in person watches, and `mark_read` how far they have read the story of one of them. Nobody else can see any of it, and the story itself is only read. Each needs a joined member. Each command but `mark_read` also keeps its answer, so that a repeated request gets the same one." },
  { action: "List one of one's own sealed bottles, ask about a listing, or make, take back or answer an offer", handler: "src/app/api/pilot/market/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createMarketCommands` (`save_listing`, `end_listing`, `send_enquiry`, `answer_enquiry`, `make_offer`, `settle_offer`)", pages: "`/pilot/market`, `/pilot/market/listing`", assistantCanPropose: false, kinds: [],
    note: "Person action. `create_listing`, `change_listing`, `end_listing` and `reopen_listing` write one's own listing of one sealed bottle. They change no stock: a sold bottle stays in the collection. `enquire` asks the seller once per listing. `make_offer` and `withdraw_offer` are the buyer's, `decline_offer` and `accept_offer` the seller's. A yes closes the other offers, and like `answer_enquiry` opens a chat between the two. Nothing takes a payment or ships: the two finish the sale outside Terroir. All but ending, declining and taking back need a joined member with a current age answer, and are refused while a moderator's switch for listings or for enquiries is off. Showing entries of the bottle's history is refused until a later migration. Each command also keeps its answer, so that a repeated request gets the same one." },
  { action: "Map one's own racks and fridges, or say which bottle is in which slot", handler: "src/app/api/pilot/storage/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createStorageCommands` (`run_storage_command`)", pages: "`/pilot/storage`, `/pilot/storage/unit`", assistantCanPropose: false, kinds: [],
    note: "Person action. `create_unit`, `change_unit` and `delete_unit` write the map of one rack, fridge or bin in the signed-in person's own cellar, with its photo. `arrange` puts bottles in slots, moves them or takes them out. A change that removes slots, or deleting the map, takes their bottles out too. Each step goes into the bottle's slot history. A photo that was replaced, or whose map was deleted, is deleted when nothing else uses it. Each command also keeps its answer, so that a repeated request gets the same one. None of them changes stock: a bottle stays in the place where the collection recorded it, and deleting a map deletes no bottle." },
  { action: "Open, pour, throw away or finish one's own bottle, undo a pour, take a bottle out or put it back, or write down its past or its year", handler: "src/app/api/pilot/bottles/route.ts", method: "POST", changes: ["stock", "catalog"],
    domainFunction: "`createBottleCommands` (`pilot_commit_physical_service`, `take_out_personal_bottle`, `correct_personal_wine_year`, `record_bottle_claim`)", pages: "`/pilot/bottles`", assistantCanPropose: false, kinds: [],
    note: "Person action. `open`, `pour`, `waste`, `close` and `undo` each write one event of the stock ledger for one bottle in the signed-in person's own cellar. So do `take_out`, which takes a sealed bottle out of the collection for a reason, and `put_back`. `open` and `take_out` also take the bottle out of its slot, add that to its slot history, and close the offers on a listing of it. `correct_year` changes the year of a wine for every bottle of it in that collection, and in its listings. It moves no stock. `add_claim`, `correct_claim` and `take_back_claim` each add one row of what the person says about the bottle's past, which nobody else is shown. A repeated request gets the same answer." },
  { action: "Add or delete a photo", handler: "src/app/api/pilot/media/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`storePhoto` (`start_media_upload`, `finish_media_upload`), `deletePhoto` (`delete_media`), `removeDeletedFiles` (`claim_media_removals`, `confirm_media_removed`)",
    pages: "`/pilot/feed`, `/pilot/inbox/chat`, `/pilot/clubs/club`, `/pilot/storage`, `/pilot/storage/unit` (all of them only `upload`)", assistantCanPropose: false, kinds: [],
    note: "Person action. `upload` stores one photo of the signed-in person's own, written again without its location and camera data. `delete` takes their own photo off every item. After either one, the server removes the files of a few photos that were deleted at least an hour before, or that nothing used within a day." },
  { action: "Run an assistant turn", handler: "src/app/api/pilot/agent/turn/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createProposalOnlyWriter`", pages: "any `/pilot` page where Ask Terroir opens (`isAskAvailable`)", assistantCanPropose: true,
    kinds: [...ASSISTANT_BOTH, COUNT_PROPOSAL_KIND],
    note: "Creates at most one proposal row through the propose-only writer, a receive or an exact count (`count.commit`, outside `PROPOSAL_KINDS`). No stock change." },
  { action: "Forget a conversation", handler: "src/app/api/pilot/agent/conversations/[id]/route.ts", method: "DELETE", changes: ["other"],
    domainFunction: "`createConversationStore` (`pilot_agent_conversation_forget`)", pages: "any `/pilot` page where Ask Terroir opens (`isAskAvailable`)", assistantCanPropose: false, kinds: [],
    note: "Person action; deletes the caller's own conversation and its turns. Proposals and stock are untouched." },
  { action: "Create a proposal", handler: "src/app/api/pilot/agent/proposals/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`proposeReceiving`, `proposeCount`, `createProposalDesk`", pages: "none on main", assistantCanPropose: true,
    kinds: [...ASSISTANT_BOTH, COUNT_PROPOSAL_KIND],
    note: "Creates one proposal row through the propose-only writer, a receive or an exact count (`count.commit`, outside `PROPOSAL_KINDS`). No stock change." },
  { action: "Confirm a proposal", handler: "src/app/api/pilot/agent/proposals/confirm/route.ts", method: "POST", changes: ["stock", "money"],
    domainFunction: "`createAnyProposalDesk`", pages: "`/pilot/today`, and any `/pilot` page where Ask Terroir opens (`isAskAvailable`)", assistantCanPropose: false, kinds: [],
    note: "Person action; executes a receiving proposal, or a count proposal through the exact count writers." },
  { action: "Reject a proposal", handler: "src/app/api/pilot/agent/proposals/reject/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createAnyProposalDesk`", pages: "`/pilot/today`, and any `/pilot` page where Ask Terroir opens (`isAskAvailable`)", assistantCanPropose: false, kinds: [], note: "Person action; sets proposal state." },
  { action: "Undo a proposal", handler: "src/app/api/pilot/agent/proposals/undo/route.ts", method: "POST", changes: ["stock"],
    domainFunction: "`createAnyProposalDesk`", pages: "`/pilot/today`, and any `/pilot` page where Ask Terroir opens (`isAskAvailable`)", assistantCanPropose: false, kinds: [],
    note: "Person action; undoes an executed receiving proposal, or a count proposal through a compensating exact count." },
];

/** Rendered at the top of "What counts as a write". */
export const scope: readonly string[] = [
  "This test is a drift guard for ordinarily written source. Coverage reads text markers, so it does not defend against",
  "source written to evade it; the forms that review found it misses are under \"Not covered\". Code review is the boundary for",
  "those. The assistant's only write path is its runtime transport allowlist: `proposalOnlyFetch` in",
  "`src/adapters/agents/proposal-only-client.ts` refuses every request except a `POST` to the propose function's path on the",
  "configured Supabase origin. Reads go over the person's ordinary client and are not part of this map.",
];

export const notCovered: readonly string[] = [
  "Client-only state (nothing leaves the browser).",
  "Test files, by name only: `*.test.*` and `*.spec.*`, and any file under a `__tests__` folder. Every other file under `src/` is read, `node_modules` folders included, and a symbolic link outside a `__tests__` folder fails the test. A `pages` router folder (`src/pages`, `pages`) or a root `app` folder fails the test.",
  "A write outside a route file and a server action file, such as one made while a page renders or in the request proxy (`src/proxy.ts`). The rule classifies files by name and text, not by behaviour.",
  "A route file whose text matches none of the route file markers above, yet still answers a write. A route file that names a write method only in a comment is still classified.",
  "Files outside `src/`: a module in a root folder or in the root `node_modules` (a server action module or a route handler) that a file in `src/` imports is not read. A Next config file at the root (`next.config.ts`, `.mjs`, `.js`, `.cjs` or `.mts`) whose text contains the word `pageExtensions` fails the test, because that setting would change which names are route files.",
  "A comment between `export` and the `*` or `{` of a re-export (for example `export /* note */ * from`). The re-export markers do not match it.",
  "A server action directive spelled with an escape (`\"use\\x20server\"`, or a `\\u0073` in place of a letter) or split by a line continuation inside the string. The server action marker does not match it.",
  "An escape other than `\\u` in an export name, such as a `\\x` escape in a quoted export name (`export { h as \"P\\x4fST\" }`). The route file markers do not match it.",
  "A computed `pageExtensions` key in the Next config, such as one built by joining two strings. The config check matches the literal word only.",
  "Write files under the exclusions in \"Outside the map\" above. Each is excluded with a reason, and an exclusion that covers no write file fails the test.",
  "A `pageExtensions` set in a module that the root config imports and spreads. The config check reads the text of the config files only, so it does not see it.",
  "A CommonJS route file that builds the method name at run time, such as `module[\"exports\"] = { [m]: h }` or `Object.defineProperty(exports, m, ...)`. The text names no method and neither written form holds a route file marker, so the file is not seen unless another marker matches it.",
  "The method column is checked by the shared route inventory, which reads only files named `route.ts` under `src/app/api`. For a route file of another name or place, see \"Clearing cases\" above.",
  "The link from a yes row to its route's real behaviour is declared and reviewed, not computed. The transport-user allowlist guards it on marker text only: a route file that re-exports another route's handler (for example the turn route's `POST` re-exported from a route file with a `no` row) or that builds the function name by concatenation (`'pilot_' + 'agent_propose'`) is not seen unless it names a marker. The markers include the propose-only client's path constant `PROPOSE_RPC_PATH` and its `proposalOnlyFetch`.",
];

const LEGACY = "Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.";
const legacyApi = [
  "bins", "brand-kit", "cellar", "cellar-health", "import", "inventory", "open-bottles", "pdf", "pour",
  "pricing-recommendations", "reconcile", "reconcile-queue", "restaurant", "scan", "scan-bottle", "scans", "stock-adjustments",
  "team", "wine-list-items", "wine-list-sections", "wine-lists", "wines",
];

/**
 * Consumer routes of docs/plans/2026-12-26-consumer-build.md. The pull request that connects one changes its line here,
 * whichever lane it is. A `GET` that works: "reads". A `POST` that works: delete the line and add one row above for it,
 * which names every command and everything it writes. If it writes nothing, its note begins "Read in effect".
 * `agent-action-map.test.ts` fails while a line is untrue or a row is missing.
 */
export const consumerRoutes: Readonly<Record<string, "not connected" | "reads">> = {};
const CONSUMER = {
  "not connected": "Consumer route, not connected yet: it answers 503 and writes nothing. The assistant has no transport to it.",
  reads: "Consumer route. It reads real data; its `POST` answers 503 and writes nothing. The assistant has no transport to it.",
};

/** Write files that are not pilot actions, or not live yet. Every write file under src/ is a row above or under exactly one of these exclusions. */
export const outsideTheMap: readonly OutsideEntry[] = [
  ...legacyApi.map((name) => ({ prefix: `src/app/api/${name}/`, reason: LEGACY })),
  ...Object.entries(consumerRoutes).map(([name, state]) => ({ prefix: `src/app/api/pilot/${name}/`, reason: CONSUMER[state] })),
  { prefix: "src/app/api/pilot/age/", reason: "A visitor's own answer about their age. It sets one signed cookie in that browser, writes no row and changes no account. The assistant has no transport to it." },
  { prefix: "src/app/api/dev-login/", reason: "Development sign-in bypass: it answers 404 in production, `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it." },
  { prefix: "src/app/auth/", reason: "Account state (sign-out route, password reset server action), not a pilot write. `src/proxy.ts` answers 404 for these paths, and the assistant has no transport to them." },
  { prefix: "src/app/login/", reason: "Sign-in server actions. `src/proxy.ts` answers 404 to a server action post to `/login`; pilot sign-in is the `Sign in` row. The assistant has no transport to them." },
];

/** Every non-test file under src/ whose text holds a proposal transport marker. Fails closed in both directions. */
export const proposalTransportUsers: readonly TransportUser[] = [
  { file: "src/adapters/agents/proposal-only-client.ts", reason: "Builds the propose-only writer that can reach the propose function and nothing else." },
  { file: "src/adapters/agents/proposal-rpc.ts", reason: "Defines the writer and the rpc calls for propose, list, confirm, reject, undo and cost read." },
  { file: "src/app/api/pilot/agent/proposals/route.ts", reason: "Row `Create a proposal`: a person or role posts a receiving proposal." },
  { file: "src/app/api/pilot/agent/turn/route.ts", reason: "Row `Run an assistant turn`: a conversation turn that ends in at most one proposal." },
  { file: "src/domains/agents/conversation/propose-step.ts", reason: "Comment only; names the capabilities the propose function checks. Reached from the turn route." },
  { file: "src/domains/agents/ports.ts", reason: "Comment only; says the transport reaches the propose function and nothing else." },
  { file: "src/test/contracts/agent-action-map.data.ts", reason: "Row `Run an assistant turn` names the propose-only writer by function, a line in the list of limits names the client's markers, and the scope paragraph names `proposalOnlyFetch`." },
  { file: "src/test/contracts/agent-action-map.helpers.ts", reason: "This check's own marker list." },
  { file: "src/types/database.ts", reason: "Generated database types name every function, including the propose function." },
];
