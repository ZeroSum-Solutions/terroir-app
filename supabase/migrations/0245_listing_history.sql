-- 0245: the lines of a bottle's history that its seller shows with a listing. The contract is src/domains/pilot/market/port.ts ("Shared history",
-- sharedHistorySchema), and bottle_history_items is that of src/domains/pilot/bottles/port.ts. Additive: one table and four functions. Requires 0244.
-- Replaces save_listing of 0233, read_listing and end_listings of 0219, and item_facts_but_pages of 0231.
--
-- A COPY. The seller ticks entries of the private history (0237), up to twenty. Each save copies them onto the listing, in the history's own order, and a
-- reader gets the copy alone. What the seller corrects or takes back later changes no listing. Its entry then stays named in `historyIds`, and the next
-- save that still names it is refused, so the seller chooses again.
-- WHAT IS COPIED. Of a claim the five things that it says now. Of a line that Terroir recorded its kind, where it comes from and its day in UTC.
-- Never a place, a rack or slot, a cost, a receipt's note or number of bottles, an hour, an operation key, a version, what an undo undid, why a bottle left,
-- or words that a correction replaced: listing_history has no column for any of them. entry_id is for the seller alone: two bottles can share a receipt, and two
-- listings that named it would show that they came together.
-- A CHANGE that readers can see adds one to the version and closes the offers that wait, as for the note and the price. Another entry that reads the
-- same is none. Readers get the lines on the terms of the note, a report copies them with it, and they go when the seller's profile closes.
-- A REPORT says of each line whether Terroir recorded it or the seller told it. So the words of the seller must not look like one of ours: in the text of a report
-- every line has its name in front now, and each further line of the note or of a claim starts with a mark.
--
-- LOCKS: none that save_listing didn't take. A claim is written under the lock of its account, which a save holds too, and the history of a bottle only ever
-- grows. The lines of a listing change only while that listing is locked. 0233 says that only notices come after the listings. That isn't exact: with the
-- first listed bottle that a count misses, flag_listing locks all listings of the seller, and then the count goes on to the bottles of its next lot. It does
-- no harm. Whoever lists a bottle takes the grant of the collection before it, and a count holds that grant.
-- NO NEW REFUSAL for the app. bottle_history_items answers 42501 BOTTLES_NOT_FOUND for a bottle that isn't this person's, and PT409 BOTTLES_ENTRY_CHANGED for
-- an entry that isn't on the bottle or a claim that was corrected or taken back. save_listing asks whose bottle it is before, and gives the second as MARKET_HISTORY_CHANGED.
do $$begin
 if to_regprocedure('member_internal.story_vintages(uuid,uuid[])') is null then
  raise exception using errcode='55000',message='LISTING_HISTORY_REQUIRES_0244';end if;
end $$;

-- No confidence: Terroir recorded it, and said_when is that day. The words of a claim are as long as in bottle_claims.
create table public.listing_history (
 listing_id uuid not null references public.listings(listing_id) on delete restrict,line integer not null check(line between 1 and 20),entry_id uuid not null,
 kind text not null check(kind ~ '^[a-z_]{1,40}$'),source text not null check(source ~ '^[a-z_]{1,40}$'),said_when text check(said_when ~ '^[0-9]{4}(-[0-9]{2}){0,2}$'),
 words text check(char_length(words) between 1 and 500),confidence text check(confidence ~ '^[a-z_]{1,40}$'),
 primary key(listing_id,line),unique(listing_id,entry_id),check(confidence is not null or (words is null and said_when is not null))
);
alter table public.listing_history enable row level security;
revoke all on public.listing_history from public,anon,authenticated,service_role;

-- Whole entries, as their owner sees them, in the order of the history: all of them or none. What of them others may see is for the caller to say.
create function member_internal.bottle_history_items(p_actor uuid,p_bottle_id uuid,p_entry_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare b public.physical_bottles%rowtype;answer jsonb;
begin
 select x.* into b from public.physical_bottles x where x.id=p_bottle_id and exists(select 1 from member_internal.own_bottle(p_actor,x.id));
 if not found then raise exception using errcode='42501',message='BOTTLES_NOT_FOUND';end if;
 select coalesce(jsonb_agg(l.entry order by l.n),'[]') into answer from member_internal.bottle_lines(b) l where l.id=any(p_entry_ids) and l.entry is not null and l.entry->>'takenBackAt' is null;
 if jsonb_array_length(answer)<>(select count(*) from (select distinct x from unnest(p_entry_ids) x) y) then raise exception using errcode='PT409',message='BOTTLES_ENTRY_CHANGED';end if;
 return answer;
end $$;
-- The one place that says what leaves the private history. The sources are ENTRY_SOURCES of bottles/port.ts. A kind that it doesn't know is a fault, and nothing is saved.
create function member_internal.copy_history(p_listing uuid,p_items jsonb) returns void language sql volatile security definer set search_path='' as $$
 delete from public.listing_history h where h.listing_id=p_listing;
 insert into public.listing_history(listing_id,line,entry_id,kind,source,said_when,words,confidence)
 select p_listing,i.n,(i.x->>'entryId')::uuid,s.says->>'kind',s.says->>'source',s.says->>'when',s.says->>'words',s.says->>'confidence'
 from jsonb_array_elements(p_items) with ordinality i(x,n) cross join lateral (select case when i.x->>'kind'='claim' then i.x->'said' else jsonb_build_object('kind',i.x->'kind','when',left(i.x->>'at',10),
  'source',case when i.x->>'kind'='added' then 'receipt' when i.x->>'kind'='year' then 'owner' when i.x->>'kind' in ('placed','left') then 'storage'
   when i.x->>'kind' in ('open','pour','waste','undo','close','count','move','take_out','put_back') then 'ledger' end) end says) s $$;
-- What a reader gets.
create function member_internal.shown_history(p_listing uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('kind',h.kind,'source',h.source,'when',h.said_when,'words',h.words,'confidence',h.confidence) order by h.line),'[]') from public.listing_history h where h.listing_id=p_listing $$;

-- As 0233 has it, with the history.
create or replace function public.save_listing(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;l public.listings%rowtype;w record;amount bigint;coin text:=p_command->'price'->>'currency';
 words text:=p_command->>'note';stamp timestamptz;about jsonb:='{}';was jsonb;items jsonb:='[]';begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['create_listing','change_listing']);
 if b.prior is not null then return b.prior;end if;mine:=b.mine;perform member_internal.market_hold(mine,mine.member_id);perform member_internal.assert_can_act(mine.actor_id,'listing','listing');
 amount:=(p_command->'price'->>'amountMinor')::bigint;
 -- The right to this collection, held before anything of it: taking it away goes first, or waits. The grants come before the tenants, as in lock_physical_scope.
 perform 1 from public.scope_grants g join public.personal_contexts c on c.id=g.tenant_id and c.owner_actor_id=g.actor_id where g.actor_id=mine.actor_id order by g.id for share of g;
 perform 1 from public.tenants t join public.personal_contexts c on c.id=t.id where c.owner_actor_id=mine.actor_id order by t.id for share of t;
 if p_command->>'kind'='create_listing' then
  about:=jsonb_build_object('bottleId',p_command->'bottleId');
  l.bottle_id:=(p_command->>'bottleId')::uuid;
  if not exists(select 1 from member_internal.own_bottle(mine.actor_id,l.bottle_id)) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
  -- Read only. Somebody opening it at this moment goes first, or waits and then finds the listing to mark.
  perform 1 from public.physical_bottles x where x.id=l.bottle_id for share;
  select * into w from member_internal.own_bottle(mine.actor_id,l.bottle_id);
  if not found then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
  if not w.sealed then raise exception using errcode='PT409',message='MARKET_BOTTLE_GONE';end if;
  if exists(select 1 from public.listings x where x.bottle_id=l.bottle_id and x.outcome is null) then raise exception using errcode='PT409',message='MARKET_BOTTLE_LISTED';end if;
 else
  select * into l from public.listings x where x.listing_id=(p_command->>'listingId')::uuid and x.seller_id=mine.member_id for update;
  if not found or not member_internal.listing_opens(mine.actor_id,l,false) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
  if member_internal.listing_state(l) not in ('open','expired') then raise exception using errcode='PT409',message='MARKET_NOT_NOW';end if;
  if l.version::text<>p_command->>'seenVersion' then raise exception using errcode='PT409',message='MARKET_LISTING_CHANGED';end if;
  select * into w from member_internal.own_bottle(mine.actor_id,l.bottle_id);
  if not found then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 end if;
 if member_internal.name_wine(w.wine_id,w.edition_id) is null then raise exception using errcode='PT409',message='MARKET_WINE_NEEDED';end if;
 if p_command ? 'wine' and not exists(select 1 from member_internal.wine_now((p_command->'wine'->>'wineId')::uuid,(p_command->'wine'->>'editionId')::uuid) n where n.wine_id=w.wine_id and n.edition_id is not distinct from w.edition_id) then
  raise exception using errcode='PT409',message='MARKET_LISTING_CHANGED';end if;
 -- The bottle's own history answers for every entry. This account holds its lock, so none of its claims is corrected or taken back before the copy is made.
 if p_command->'historyIds'<>'[]' then
  begin items:=member_internal.bottle_history_items(mine.actor_id,l.bottle_id,array(select (i#>>'{}')::uuid from jsonb_array_elements(p_command->'historyIds') i));
  exception when sqlstate 'PT409' then raise exception using errcode='PT409',message='MARKET_HISTORY_CHANGED';end;
 end if;
 stamp:=clock_timestamp();
 if p_command->>'kind'='create_listing' then
  insert into public.listings(seller_id,bottle_id,owner_tenant_id,size_ml,wine_id,edition_id,amount_minor,currency,note,listed_at,expires_at)
   values(mine.member_id,l.bottle_id,w.tenant_id,w.size_ml,w.wine_id,w.edition_id,amount,coin,words,stamp,stamp+interval '30 days') returning * into l;
  perform member_internal.copy_history(l.listing_id,items);
 else
  was:=member_internal.shown_history(l.listing_id);
  perform member_internal.copy_history(l.listing_id,items);
  -- Only what a reader would see otherwise closes the offers. Saving it as it was only gives it its days again.
  if (l.amount_minor,l.currency,l.note) is distinct from (amount,coin,words) or was<>member_internal.shown_history(l.listing_id)
   or not exists(select 1 from member_internal.wine_now(l.wine_id,l.edition_id) n where n.wine_id=w.wine_id and n.edition_id is not distinct from w.edition_id) then
   perform member_internal.close_and_tell(l.listing_id,false);
   l.version:=l.version+1;
  end if;
  update public.listings x set wine_id=w.wine_id,edition_id=w.edition_id,amount_minor=amount,currency=coin,note=words,version=l.version,expires_at=stamp+interval '30 days'
   where x.listing_id=l.listing_id returning * into l;
 end if;
 return member_internal.market_done(mine,p_operation_key,p_command,about||jsonb_build_object('listingId',l.listing_id,'listingVersion',l.version,'expiresAt',member_internal.moment(l.expires_at)));end $$;
-- As 0219 has it, with the history where the note is.
create or replace function public.read_listing(p_listing uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();l public.listings%rowtype;own boolean;keeps boolean;asked uuid;
begin if p_listing is null then raise exception using errcode='22023',message='MARKET_REQUEST_INVALID';end if;
 select * into l from public.listings x where x.listing_id=p_listing;
 own:=coalesce(l.seller_id=mine.member_id,false);
 if not own then perform member_internal.assert_age(mine);end if;
 if l.listing_id is null or not member_internal.listing_opens(mine.actor_id,l,false) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 select q.enquiry_id into asked from public.listing_enquiries q where q.listing_id=l.listing_id and q.buyer_id=mine.member_id and q.deleted_at is null;
 keeps:=own or l.outcome is null or exists(select 1 from public.listing_offers o where o.enquiry_id=asked and o.state='accepted');
 return member_internal.safety_answer('listing',member_internal.listing_card(l)||jsonb_build_object('listingVersion',l.version,'note',case when keeps then l.note end,'history',case when keeps then member_internal.shown_history(l.listing_id) else '[]' end,
  'own',case when own then member_internal.listing_own(mine,l)||jsonb_build_object('historyIds',(select coalesce(jsonb_agg(h.entry_id order by h.line),'[]') from public.listing_history h where h.listing_id=l.listing_id)) end,'enquiryId',asked));
end $$;
create or replace function member_internal.end_listings() returns trigger language plpgsql security definer set search_path='' as $$
declare x record; begin
 for x in select l.listing_id,l.seller_id from public.listings l where l.seller_id=new.member_id or l.listing_id in (select q.listing_id from public.listing_enquiries q where q.buyer_id=new.member_id)
  order by l.listing_id for update loop
  perform member_internal.close_offers(x.listing_id,true,case when x.seller_id<>new.member_id then new.member_id end);
 end loop;
 update public.listings l set outcome=coalesce(l.outcome,'taken_down'),ended_at=coalesce(l.ended_at,clock_timestamp()),wiped_at=clock_timestamp(),amount_minor=null,currency=null,note=null
  where l.seller_id=new.member_id and l.wiped_at is null;
 delete from public.listing_history h using public.listings l where h.listing_id=l.listing_id and l.seller_id=new.member_id;
 update public.listing_enquiries q set words=null,deleted_at=clock_timestamp() where q.buyer_id=new.member_id and q.deleted_at is null;
 return null;end $$;
-- Somebody's words in the text of a report, so that no line of them passes for one of ours. Each further line starts with a mark, and the sign before the mark keeps it on
-- the left when the line runs from right to left. Wide spaces become plain ones, because a row of them moves the next word to a line further down on a screen.
create function member_internal.quoted_words(p text) returns text language sql immutable set search_path='' as $$
 select regexp_replace(regexp_replace(p,'[ \u00a0\u115f\u1160\u1680\u2000-\u200a\u202f\u205f\u2800\u3000\u3164\uffa0]+',' ','g'),'[\n\u2028\u2029]',E'\n\u200e> ','g') $$;
-- As 0231 has it. What a listing shows of the bottle's past stands under its note, with who says it. Each line has a name in front now.
create or replace function member_internal.item_facts_but_pages(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record
language sql stable security definer set search_path='' as $$
 select p.member_id,p.actor_id,false,not s.joined,p.joined_at,p.display_name||' (@'||p.handle||')','[]'::jsonb
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s where p_kind='member_profile' and p.member_id=p_item
 union all
 select a.member_id,a.actor_id,true,w.merged_into is not null,w.added_at,
  concat_ws(E'\n',w.producer,w.name,'Style: '||w.style,'Country: '||w.country,'Region: '||w.region,'Grapes: '||nullif(array_to_string(w.grapes,', '),'')),'[]'::jsonb
 from public.wine_pages w join public.member_profiles a on a.member_id=w.added_by where p_kind='wine_page' and w.wine_id=p_item
 union all
 select a.member_id,a.actor_id,false,t.deleted_at is not null,t.posted_at,
  concat_ws(E'\n',t.text,(select string_agg(z.l,E'\n' order by z.n) from (select member_internal.wine_line(i.wine_id,i.edition_id) l,min(i.position) n from public.post_items i where i.post_id=t.post_id group by 1) z)),member_internal.item_photos_for_report('post',t.post_id)
 from public.posts t join public.member_profiles a on a.member_id=t.author_member_id where p_kind='post' and t.post_id=p_item
 union all
 select a.member_id,a.actor_id,false,c.deleted_at is not null,c.written_at,coalesce(c.text,''),'[]'::jsonb
 from public.comments c join public.member_profiles a on a.member_id=c.author_member_id where p_kind='comment' and c.comment_id=p_item
 union all
 select a.member_id,a.actor_id,false,m.deleted_at is not null,m.written_at,coalesce(nullif(concat_ws(E'\n',m.text,(select concat_ws(' ',n.w->>'producer',n.w->>'name',n.w->>'vintage')
   from (select member_internal.name_wine(m.wine_id,m.edition_id) w) n where n.w is not null)),''),''),member_internal.item_photos_for_report('message',m.message_id)
 from public.messages m join public.member_profiles a on a.member_id=m.writer_id where p_kind='message' and m.message_id=p_item
 union all
 select a.member_id,a.actor_id,true,l.removed_at is not null,l.published_at,member_internal.lesson_words(v),'[]'::jsonb
 from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v join public.member_profiles a on a.member_id=v.published_by
 where p_kind='lesson' and l.lesson_id=p_item
 union all
 select a.member_id,a.actor_id,false,l.wiped_at is not null,l.listed_at,concat_ws(E'\n','Wine: '||nullif(concat_ws(' ',n.w->>'producer',n.w->>'name',replace(n.w->>'vintage','non_vintage','non-vintage')),''),
  'Price: '||member_internal.price_words(l.amount_minor,l.currency),'Note: '||member_internal.quoted_words(l.note),(select string_agg(case when h.confidence is null then 'History, recorded by Terroir: ' else 'History, told by the seller: ' end
   ||concat_ws(', ',replace(h.kind,'_',' '),h.said_when,case when h.confidence is not null then h.source end,h.confidence)||coalesce(': '||member_internal.quoted_words(h.words),''),E'\n' order by h.line) from public.listing_history h where h.listing_id=l.listing_id)),'[]'::jsonb
 from public.listings l join public.member_profiles a on a.member_id=l.seller_id cross join lateral (select member_internal.name_wine(l.wine_id,l.edition_id) w) n
 where p_kind='listing' and l.listing_id=p_item
 union all
 select a.member_id,a.actor_id,false,q.deleted_at is not null,q.asked_at,coalesce(q.words,''),'[]'::jsonb
 from public.listing_enquiries q join public.member_profiles a on a.member_id=q.buyer_id where p_kind='listing_enquiry' and q.enquiry_id=p_item
 union all
 select a.member_id,a.actor_id,false,r.deleted_at is not null,r.written_at,
  case when r.deleted_at is null then concat_ws(E'\n',member_internal.wine_line(r.wine_id,r.edition_id),(r.half_stars*0.5)::numeric(2,1)||' of 5 stars',r.text) else '' end,'[]'::jsonb
 from public.wine_reviews r join public.member_profiles a on a.member_id=r.member_id where p_kind='wine_review' and r.review_id=p_item
 union all
 select a.member_id,a.actor_id,false,c.deleted_at is not null,c.added_at,
  case when c.deleted_at is null then concat_ws(E'\n',member_internal.wine_line(c.wine_id,c.edition_id),member_internal.price_words(c.amount_minor,c.currency),c.shop,c.seen_on::text) else '' end,'[]'::jsonb
 from public.wine_prices c join public.member_profiles a on a.member_id=c.member_id where p_kind='wine_price' and c.price_id=p_item $$;

revoke all on function member_internal.bottle_history_items(uuid,uuid,uuid[]),member_internal.copy_history(uuid,jsonb),member_internal.shown_history(uuid),member_internal.quoted_words(text) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
