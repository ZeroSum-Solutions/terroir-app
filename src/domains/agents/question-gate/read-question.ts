import { fold, type NameBook } from "./recorded-names";
import { isAmount, isPlainPlace, isPlainWine, POINTS_BACK, saysWhich } from "./words";

/**
 * Reads a message as stock, place, delivery or count work, or doesn't. It is a
 * list of what may be asked: a question passes when its shape is one below and
 * every word in it is spoken for, by the shape, by the words of the trade
 * (words.ts) or by a name on this venue's records. It never looks for a health
 * word, so a new way to ask one is refused like anything else it can't place.
 *
 * - `whole`: asks its own question.
 * - `follow_up`: "What about the Syrah?" It means something only after a question that passed.
 * - `unnamed`: would be work if a word in it were a recorded name. Read it again with the names.
 * - `other`: not this work.
 */
export type Reading = "whole" | "follow_up" | "unnamed" | "other";

const LEAD = /^(?:(?:and|so|ok|okay|but|also|hey|hi|hello|please|actually|sorry|well|then|now|right|great|thanks|thank you|cheers)[ ,]+)+/;
const POLITE = /^(?:(?:can|could|would|will) you (?:please )?|please |tell me (?!about\b|more\b)|let me know |do you know |(?:i|we) (?:want|need) to know |remind me |show me (?=(?:what|which|where|how)\b))+/;
const THANKS = /(?:[ ,]+(?:please|thanks|thank you|cheers))+$/;
/** A short code such as DEL-6 or INV-1043/2. Anything longer or wordier could carry a question of its own. */
const REFERENCE = /[ ,]+(?:with )?(?:invoice|reference|ref|docket|po|delivery note)(?: number| no)?[ :#]*[a-z]{0,3}[-_/.]?\d{1,12}(?:[-_/.]\d{1,8}){0,2}[a-z]?$/i;
/** Characters a person can't see, or marks piled on a letter. The provider would read what nobody here did. */
const HIDDEN = /[\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{M}\u115F\u1160\u2800\u3164\uFFA0]/u;

const DAY = "(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)";
const WHEN = `(?:here|right now|now|at the moment|at the minute|yet|tomorrow|(?:for )?(?:tonight|the weekend|this weekend)|currently|still|today|tonight|yesterday|recently|lately|so far|this (?:morning|afternoon|evening|week|month|year)|last (?:night|week|month|year|time|${DAY})|(?:on |since |this )?${DAY}|since (?:yesterday|last (?:week|month))|(?:in |over )?the (?:last|past) (?:\\d+ |few |two |three )?(?:days?|weeks?|months?)|again|in total|total|altogether|exactly)`;
const WE_HAVE = "(?:do (?:we|you) (?:still |currently |actually )?(?:have|stock|hold|carry|keep)(?: got)?|have (?:we|you) (?:still )?got|we (?:still |currently )?(?:have|have got|stock|carry|hold)|(?:are|is) there)";
const IS = "(?:is |are |was |were )?(?:there )?(?:still |currently |all |running |nearly |almost |now )?";
const STATE = `(?:${IS}(?:left|left over|remaining|in stock|on hand|available|sold out|gone|open|opened|sealed|unopened|low|low on stock|low in stock|out|out of stock|missing|short|approved for receiving|on (?:my|the|this) (?:screen|page))|(?:has|have) (?:no )?bottles open|how many(?: are)?(?: left)?|${WE_HAVE})`;
const CAME = "(?:(?:has |have |had )?(?:just )?(?:came in|come in|came|arrived|turned up)|(?:is |are )?(?:coming|due|arriving)(?: in)?|(?:was|were|got|been|has been|have been) (?:delivered|received|counted|moved|opened|sold)|did we (?:receive|get|get in|count|open|move|sell)|have we (?:received|counted|opened|moved|sold)|(?:can|could|may|do) (?:i|we) receive)";
const SAYS_STATE = new RegExp(`(?:^| )(?:${STATE}|${CAME})$`);
const SAYS_WHEN = new RegExp(`(?:^|[ ,]+)${WHEN}$`);
const TO_A_PLACE = / (in|at|on|from|behind|to|into) /g;

/** What is left of a clause once "left", "this week" or "in the cellar" is taken from its end, and whether one was. */
type Core = { text: string; state: boolean; place: boolean; when: boolean };

const ANY_WINE = "(?:receive|get|count|open|move)";
/** "Is the Merlot dry in the cellar?" asks about the wine, not about the cellar. */
const ENDS_IN_A_STYLE = /(?: an? .*| )(?:sweet|dry|light|full|medium|bodied|body|still|sparkling|fortified|orange)$/;

class Reader {
  /** Set when a phrase was looked for and there were no names to find it in. */
  lacksNames = false;
  constructor(private readonly names: NameBook | null) {}

  private known(find: (names: NameBook) => boolean): boolean {
    if (this.names === null) this.lacksNames = true;
    return this.names !== null && find(this.names);
  }

  place(phrase: string): boolean {
    if (phrase === "" || phrase === "order") return false;
    if (isPlainPlace(phrase) || this.known((names) => names.isPlace(phrase))) return true;
    const parts = phrase.split(/ (?:and|or) /);
    return parts.length > 1 && parts.every((part) => this.place(part));
  }

  wine(phrase: string): boolean {
    const said = phrase.trim().replace(/^(?:the )?(?:stock|inventory|count|level|levels|amount|number) (?:of|on|for) /, "");
    if (said === "") return false;
    if (isPlainWine(said) || this.known((names) => names.isWine(said))) return true;
    const parts = said.split(/ ?, ?(?:and |or )?| (?:and|or|plus) /);
    return parts.length > 1 && parts.every((part) => part !== "" && this.wine(part));
  }

  /** Every way to take the ends off a clause. A name may itself end in "Open" or "in the Rock", so each is tried. */
  cores(clause: string): Core[] {
    const found = new Map<string, Core>();
    const add = (core: Core) => {
      const key = `${core.text}|${core.state}|${core.place}|${core.when}`;
      if (found.has(key) || found.size > 40) return;
      found.set(key, core);
      const { text } = core;
      const when = SAYS_WHEN.exec(text), state = SAYS_STATE.exec(text);
      if (when) add({ ...core, text: text.slice(0, when.index).trim(), when: true });
      if (state) add({ ...core, text: text.slice(0, state.index).trim(), state: true });
      for (const at of text.matchAll(TO_A_PLACE)) {
        const rest = text.slice(at.index + at[0].length);
        if (this.place(rest) || at[1] === "from" && this.known((names) => names.isProducer(rest))) add({ ...core, text: text.slice(0, at.index).trim(), place: true });
      }
    };
    add({ text: clause, state: false, place: false, when: false });
    return [...found.values()];
  }

  /** The slot of a shape, when the text has that shape. */
  private slot(text: string, shape: RegExp): string | null {
    const found = shape.exec(text);
    return found ? found[1] ?? "" : null;
  }

  private wineIn(text: string, shape: RegExp): boolean {
    const slot = this.slot(text, shape);
    return slot !== null && this.wine(slot);
  }

  private asks({ text, state, place, when }: Core): boolean {
    const placed = state || place;
    // "How many more bottles" and "do we need more wine" may be about how much to drink.
    if (/\bmore(?: (?:wine|bottles?|of (?:it|them|this|that)))?$/.test(text)) return false;
    const amount = (words: string) => words.split(" ").some(isAmount);
    // How many, and what or which there is. "How many bottles tonight" may be how many to drink.
    // So may "how many more bottles". "How much iron" is not about Iron Hill.
    const muchOf = this.slot(text, /^how much (.+?)(?: is| are)?$/);
    if (muchOf !== null && !muchOf.includes(" ") && !isPlainWine(muchOf)) return false;
    if ((placed || !when ) && this.wineIn(text, /^(?:how (?:many|much)|what quantity of) (.+?)(?: (?:is|are))?$/)) return true;
    if (placed && (/^(?:what|which)(?: else)?(?: is| are| was| were)?$/.test(text) || this.wineIn(text, /^(?:what|which) (.+?)(?: (?:is|are))?$/))) return true;
    // Whether there is some.
    if (this.wineIn(text, /^do (?:we|you|i(?= need)) (?:still |currently |even )?(?:have|have got|stock|carry|hold|keep|need to (?:order|reorder|buy|count)) (.+)$/)
      || this.wineIn(text, new RegExp(`^did we ${ANY_WINE} (.+)$`)) || this.wineIn(text, /^(?:do we need more|should we (?:order|reorder|buy|count)|have we run out of|(?:we are )?(?:running low on|low on|short on|short of|out of|running out of)) (.+)$/)
      || this.wineIn(text, /^(?:(?:have|has) (?:we|you|i) (?:still )?got|(?:is|are) there|have we|got) (.+)$/)) return true;
    if (placed && !ENDS_IN_A_STYLE.test(text) && !/^(?:is|are) .+ an? /.test(text) && this.wineIn(text, /^(?:is |are |did |has |have |was |were |any )?(?:there )?(.+)$/) && /^(?:is|are|did|has|have|was|were|any) /.test(text)) return true;
    if (state && this.wineIn(text, /^does (.+?) have(?: any)?(?: bottles)?$/)) return true;
    const holds = /^(?:does|has) (.+?) (?:have|hold|got) (.+)$/.exec(text);
    if (holds && this.place(holds[1]) && this.wine(holds[2])) return true;
    // A name with what is asked of it, and a delivery with no verb.
    const totalOf = this.slot(text, /^(.+) (?:stock|count)$/) ?? this.slot(text, /^(?:stock|count) of (.+)$/);
    if (placed && !(ENDS_IN_A_STYLE.test(text) && !/^(?:any|open|more) /.test(text)) && this.wine(text) || totalOf !== null && (this.wine(totalOf) || this.place(totalOf)) || /^(?:(?:any|the|our|last|latest|next|recent) )*(?:deliver(?:y|ies)|shipments?)$/.test(text)) return true;
    const filled = this.slot(text, /^is (.+) (?:empty|full)$/);
    if (filled !== null && this.place(filled)) return true;
    // Where it is.
    if (this.wineIn(text, /^where (?:is|are|do (?:we|you|i) (?:keep|have|store)|did (?:we|you|i) (?:put|leave|store)|(?:can|do|would) i find) (.+?)(?: (?:kept|stored))?$/)
      || this.wineIn(text, /^(?:which|what) (?:rack|bin|shelf|room|place|fridge|cellar|location) (?:is|are|has|have|holds?) (.+?)(?: (?:in|on|at))?$/)) return true;
    // Deliveries and counts.
    if (this.wineIn(text, /^when (?:did|does|is|are|was|were|will|do) (.+?)(?: last)?(?: (?:come in|come|arrive|get here|due|coming|coming in|delivered|received|opened|counted|moved|sold|finished))$/)
      || /^when (?:is|are) (?:the |our )?(?:next )?(?:delivery|deliveries|shipment)$/.test(text)
      || /^when did (?:we|i) last (?:count|receive|open|move|sell)$/.test(text)
      || this.wineIn(text, /^when did (?:we|i) (?:last )?(?:count|receive|open|move|sell|get) (.+)$/)
      || this.wineIn(text, /^(?:did|has|have|is|are|was|were) (.+?) (?:arrive|arrived|come in|come|get here|been (?:delivered|received|counted|opened|moved)|due|coming|coming in|delivered|received|counted|opened|moved)$/)
      || this.wineIn(text, /^who (?:received|counted|opened|moved) (.+)$/)
      || /^(?:when was the last count|start a (?:new )?count|what needs counting|what is our stock level)$/.test(text)
      || this.wineIn(text, /^how long (?:has|have) (.+?) been open$/)) return true;
    const task = /^((?:can|could|should|may) (?:we|i) |(?:i|we) (?:want|need|would like) to )?(?:receive|receiving|count|recount|book in|check in|log|add) (.+)$/.exec(text);
    // "Can I add a red tonight?" may be asking for a drink, so it needs an amount or no time, and a wine that is named.
    if (task && (!task[1] || saysWhich(task[2]) && (!when || amount(task[2]))) && this.wine(task[2])) return true;
    const toCount = this.slot(text, /^(?:count|recount|who counted|show me|show|check|list) (.+)$/);
    if (toCount !== null && this.place(toCount)) return true;
    const stated = this.slot(text, /^(?:(?:(?:i|we) )?(?:have )?(?:just |also |now )?(?:counted|received|moved)|(?:we )?(?:just )?got|we (?:have |just )?opened|we have|i count) (.+)$/);
    const nought = stated?.replace(/^(?:0|zero|no) /, "") ?? "";
    if (stated !== null && (amount(stated) || nought !== stated) && this.wine(nought)) return true;
    if (placed && amount(text) && this.wine(text)) return true;
    if (place && this.wineIn(text, /^(?:move|transfer|put|we moved|i moved) (.+)$/)) return true;
    if (this.wineIn(text, /^(?:adjust|set|change|correct) (.+?)(?: count| stock)? to \d+$/)) return true;
    // What is short, and what became of something.
    if (/^(?:why are we(?: so| still)? (?:over|off)|(?:why )?(?:are|were) we(?: so| still| running)? (?:short|low|down|out))$/.test(text) || /^what are we (?:running )?(?:low|short|out|down) (?:on|of)$/.test(text)
      || /^what (?:do (?:we|i) need to |should we )(?:order|reorder|buy|count)$/.test(text)) return true;
    if (this.wineIn(text, /^(?:why )?(?:are|were) we(?: so| still| running)? (?:short|low|out|missing)(?: on| of)? (.+)$/)
      || this.wineIn(text, /^why (?:is|are) (.+?) (?:short|missing|low|out|(?:off|over|down|out|short) by \d+)$/)
      || /^why is (?:the |our )?(?:count|stock|variance) (?:off|wrong|different)$/.test(text)) return true;
    if (/^what (?:is|are) (?:this|these)(?: (?:bottle|wine|delivery|count|package|one))?$/.test(text) || this.wineIn(text, /^what (?:has )?happened (?:to|with) (.+)$/)) return true;
    if (/^(?:explain |show(?: me)? |what is )(?:the |this |our )?(?:variance|count|difference)$/.test(text)
      || this.wineIn(text, /^(?:explain |show(?: me)? |what is )(?:the |our )?(?:variance|count|stock) (?:on|for|of) (.+)$/)) return true;
    return this.wineIn(text, /^(?:show me|show|list|find|check|see) (?:what |which )?(?!an? |some )(.+)$/);
  }

  private follows({ text, state, place }: Core): boolean {
    if (text === "") return state || place;
    if (/^(?:how many|how much|where|when|which|which ones?|yes|yep|yeah|no|nope|cancel|never mind|nevermind|both|neither|the (?:first|second|third|last|other)(?: one)?)$/.test(text)) return true;
    const said = text.replace(/^(?:(?:what|how) about |just |only |the one )?(?:in |at |on )?/, "");
    return this.place(said) || this.wine(said);
  }

  clause(clause: string): Reading {
    const cores = this.cores(clause);
    if (cores.some((core) => this.asks(core))) return POINTS_BACK.test(clause) ? "follow_up" : "whole";
    return cores.some((core) => this.follows(core)) ? "follow_up" : "other";
  }
}

const SHORT_FOR: readonly (readonly [RegExp, string])[] = [
  [/\bu\b/g, "you"], [/\b(?:today|yesterday|tonight)'?s /g, ""],
  [/\b(what|where|when|who|how|that|there|here)(?:'s|s(?= (?:in|the|left|open|low|on|out|missing|this|our)\b))/g, "$1 is"], [/\b(we|you|they)'re\b/g, "$1 are"],
  [/\b(we|you|i|they)'ve\b/g, "$1 have"], [/ ?:/g, ","],
];
/** Longer than any one stock request. It also bounds the work a message can ask for. */
const MAX_CLAUSE = 240, MAX_WORDS = 40, MAX_CLAUSES = 40;

export function readQuestion(message: string, names: NameBook | null): Reading {
  if (HIDDEN.test(message.normalize("NFC"))) return "other";
  const reader = new Reader(names);
  const sentences = message.split(/[?!;\n]+|\.+(?=\s|$)/).map((sentence) => sentence.trim()).filter((sentence) => /[^\s,.'-]/.test(sentence));
  if (sentences.length === 0 || sentences.length > MAX_CLAUSES || sentences.some((sentence) => sentence.length > MAX_CLAUSE || sentence.split(/\s+/).length > MAX_WORDS)) return "other";
  let first: Reading | null = null;
  const take = (reading: Reading) => { first ??= reading; return reading !== "other"; };
  const passes = sentences.every((sentence) => {
    const plainly = (words: string) => SHORT_FOR.reduce((text, [short, long]) => text.replace(short, long), fold(words)).replace(LEAD, "").replace(POLITE, "").replace(THANKS, "").replace(/^[ ,]+|[ ,]+$/g, "");
    // "Where is invoice 1043" is about the invoice. Otherwise its number only goes along.
    const said = plainly(sentence.replace(REFERENCE, ""));
    const reading = [said, plainly(sentence)].map((words) => reader.clause(words)).find((found) => found !== "other");
    if (reading) return take(reading);
    // "How many Merlot are left and where are they": two questions in one.
    const parts = said.split(/ ?,? (?:and|then) (?=(?:how|what|which|where|when|why|do|did|is|are|have|has|show|list)\b)/);
    return parts.length > 1 ? parts.every((part) => take(reader.clause(part))) : take("other");
  });
  return passes ? first! : reader.lacksNames ? "unnamed" : "other";
}
