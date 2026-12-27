/**
 * Every sentence the live assistant takes, whole. A message that is none of
 * these is refused, so a missing shape costs a refusal and never a pass.
 *
 * Words apart are said one after the other. `a|b` is either, `a_b` is two
 * words, and a `?` at the end means it may be left out. A `{slot}` takes only
 * a recorded name, a recorded place, a number or a date (see read-question.ts).
 * To fix a wrong pass, narrow or drop a shape. Nothing here lists what to refuse.
 */
const HAVE = "do_we_have|do_we_still_have|have_we_got|are_there|is_there";
const LEFT = "left|remaining|in_stock|on_hand";
const STATE = `${LEFT}|open|sealed`;
const LOW = "low_on|short_on|out_of|running_low_on|running_out_of";
const CAME = "came_in|arrived|was_delivered|were_delivered|did_we_receive|have_we_received";
const SHOW = "show|show_me|show_us|list";
const LAST = "last|latest|recent|next";

const STOCK = [
  `how_many {qty} {wine} ${HAVE}|we_have ${STATE}? {in}?`, `how_many {qty} {wine} are|is? ${STATE} {in}?`, `how_many {qty} {wine} are|is? {in}`, `how_much {plain} ${HAVE} ${LEFT}? {in}?`, `how_much {plain} is? ${LEFT} {in}?`, `how_much {plain} is {in}`, `{wine} how_many left`, `how_many bottles|cases ${HAVE} in_total`,
  `how_many bottles|cases|wines ${HAVE} ${STATE}? {in}?`, `how_many bottles|cases|wines are ${STATE} {in}?`, `how_many bottles|cases|wines are {in}`, `how_much wine do_we_have|is_there|is ${LEFT} {in}?`,
  `${HAVE} {qty} {plain} ${STATE}? {in}?`, `${HAVE} any {qty} {plain} ${STATE}? {in}?`, `${HAVE} any open|sealed {qty} {plain} {in}?`,
  `any {qty} {plain} ${LEFT} {in}?`, `is|are {plain} in_stock|sold_out|out_of_stock|running_low|low_on_stock|open|still_open`, `is|are {plain} still? {in}`,
  `{plain} ${LEFT}|stock {in}?`, `stock on|of|for {wine}`, `{plain} {in}`, `does {room} have any? {plain} left|in_stock?`, `does {wine} have any bottles left|open|in_stock`,
  `what_is|what_s|whats left|open|in_stock|running_low|low_on_stock {in}?`, `what_is|what_s|whats {in}`, `show_me what_is|what_s {in}`, `what do_we_have ${LEFT}? {in}?`,
  `what|which bottles|wines|cases are|do_we_have ${STATE}|running_low|low_on_stock|out_of_stock {in}?`, `what|which wines|bottles do_we_have {in}?`, `what|which bottles|cases are|do_we_have {shelf}`,
  `what|which wines|bottles? do_we_have {from}`, `list|show_me our|all? stock`, `check? stock on {wine}`, `bottles_of|cases_of {wine} are? left|remaining`, `what_is|what_s|whats the stock_level for {wine}`,
  `what are_we ${LOW}`, `are_we ${LOW} {wine}`, `have_we_run_out_of {wine}`, `what do_we_need_to|should_we reorder|restock|count`, `do_we_need_to|should_we reorder|restock|count {wine}`,
];
const PLACES = [
  `where is|are|s {qty} {wine} kept|stored?`, `where do_we_keep|do_we_store {wine}`, `which|what rack|bin|shelf|room|cellar|fridge is|are|has|holds {wine} in|on?`,
  `move|transfer {n} {qty} {wine} {from}? {to}`, `${SHOW} {room}`, `${SHOW} everything {in}`, `what is stored|kept {in}`, `what|which place|places holds|hold {wine}`, `where are the {wine} bottles`, `is|are {plain} {in} or {room}`,
];
const DELIVERIES = [
  `receive|receiving|book_in|check_in|we_received|i_received|we_have_received|just_received {n} {qty} {wine} {from}? {when}? {ref}?`,
  `{n} {qty} {wine} came_in|arrived|has_arrived|have_arrived|was_delivered|were_delivered {from}? {when}? {ref}?`, `{wine} came_in|arrived {from}? {when}? {ref}?`,
  `what ${CAME} {from}? {when}?`, `how_many {qty} {wine} ${CAME} {from}? {when}?`, `how_many bottles|cases ${CAME} {from}? {when}?`,
  `any deliveries|delivery {from}? {when}?`, `${SHOW} the|our? ${LAST} delivery|deliveries {from}?`, `what_was|what_is|what_s|whats in the ${LAST} delivery`, `when is|was|s the ${LAST} delivery`,
  `when did|has|have {wine} last? arrive|arrived|come_in`, `has|have|did {wine} arrived|arrive|come_in|been_delivered|been_received yet? {when}?`, `when did_we last? receive|open {wine}`,
  `what deliveries are due|expected {when}?`, `what_is|what_s|whats arriving today|tomorrow|this_week`, `are|are_there any? deliveries due|expected today|tomorrow|this_week`, `is|is_there a delivery due|expected today|tomorrow|this_week`,
  `can_we receive {plain}`, `what|which wines can_we receive`, `who received|counted {wine}`,
];
const COUNTS = [
  `count|recount {wine}|{room}`, `start a new? count {in}?`, `start a count of {room}`, `are_there any open counts|deliveries`, `is_there a count in_progress`, `what_is|what_s|whats left to_count`, `how_many {qty} {wine} did_we count {in}?`, `i_counted|we_counted|counted|i_have_counted|we_have_counted {n} sealed|open? {qty} {wine} {in}? {when}?`, `i_counted|we_counted {n} bottles|cases {in}`,
  `set|change|correct {wine} count|stock to {n}`, `when was the last count {in}?`, `when did_we last? count {wine}|{room}`, `who counted {room}`, `who did the last count`, `has {room}|{wine} been counted`, `what needs counting`,
  `explain|${SHOW}|what_is|what_s|whats the variance`, `explain|${SHOW}|what_is|what_s|whats the variance on|for {wine}`, `what_is|what_s|whats the|our count|stock on|for|of {wine}`,
  `why are_we short|low_on_stock {when}?`, `why are_we ${LOW}|short|missing {qty} {wine} {when}?`, `why is|are {wine} short|missing|low_on_stock`,
  `what happened_to {qty} {wine}`, `what happened_to this bottle|delivery|count`, `how_many of this wine do_we_have`, `where is this bottle|wine`,
];
export const WHOLE = [...STOCK, ...PLACES, ...DELIVERIES, ...COUNTS];

/** "How many bottles of Merlot" is whole as it stands. With "tonight" or "now" after it, it may ask how many to drink. */
export const BARE = ["how_many bottles_of|cases_of {wine}"];

/** Said before and after a whole question. */
export const LEAD = "hi|hello|hey? ok|okay|so|and|also|please? can_you|could_you? please? tell_me?";
export const TAIL = "here|right_now|at_the_moment? please|thanks|thank_you?";

/** Each means something only after an accepted question that spoke of the same thing: `after` names it. */
export const FOLLOW_UPS = [
  { after: "wine", shapes: ["and what_about|how_about? {plain}", "what_about|how_about {plain}", "and? what_about|how_about? the {year}", "and? what_about|how_about? {in}", `and? how_many of_them|of_it? are|is? ${STATE}`, `and? which ones? are open|left`,
    "and? where are|is they|it|them", "and? is|are it|they|them open|in_stock|sold_out"] },
  { after: "place", shapes: ["and? what_about|how_about? {in}", "and? what_about|how_about {room}"] },
  { after: "when", shapes: ["and? what_about|how_about? {when}"] },
] as const;
