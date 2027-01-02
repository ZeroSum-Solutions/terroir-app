-- 0233: what Market still owed. The contract is src/domains/pilot/market/port.ts: MARKET_NOTICES, "A corrected year" and "Locks". Requires 0232.
-- Additive: one table, two triggers and a column. It replaces flag_listing, save_listing, end_listing, send_enquiry, make_offer, settle_offer
-- and enquiry_row, all of 0219.
--
-- NOTICES. Market's commands and triggers don't give a notice at once: tell puts it in coming_notices, and give_notices hands all of them out at commit,
-- in one go. Of all locks, those on notices have to be the last, in the order of the member ids (0229). A count can find several
-- listed bottles missing, one after the other, so no trigger on a bottle knows which notice is the last. The table is empty again before the
-- commit ends: nobody ever sees a row of somebody else's in it, and all that a transaction finds there is its own.
-- A block and a leaving close offers too, and tell nobody. They still call close_offers of 0219.
--
-- A CORRECTED YEAR (0228). Each listing that hasn't ended takes the wine that a save would take now. Where a save would find none, it keeps its page and loses
-- the vintage. If readers see a change, the version goes up and the offers that wait are closed. An accepted offer stands, with wine_changed. Its days go on.
--
-- LOCKS. save_listing held the collection's tenant before its grant, and the stock commands hold the grant first: two of them at once
-- could wait for each other. Now the grant comes first everywhere. That order also keeps a save and a corrected year apart, because both hold the grant.
-- flag_listing takes all listings of the seller that haven't ended, in order of id, before the first one that it marks. So a count that marks
-- several never meets a block or a leaving that holds some of them. After the listings come only the notices.
-- No new refusals. Nothing here refuses a stock command: a listing never stops anyone from putting their own record right. The runbook names
-- the two limits, both thousands of listings or buyers away.
do $$begin
 if to_regprocedure('member_internal.assert_page_act(uuid,uuid,text)') is null then raise exception using errcode='55000',message='MARKET_FOLLOW_UPS_REQUIRES_0232';end if;end $$;

-- wine_changed: the seller corrected the year after the yes. Only an offer that was accepted once can have it.
alter table public.listing_offers add column wine_changed boolean not null default false,
 add constraint listing_offers_wine_changed_check check(not wine_changed or (state<>'waiting' and seller_terms is not null));

-- forget: the person took it back, so it leaves the reader's list (forget_notice).
create table member_internal.coming_notices (
 n bigint generated always as identity primary key,
 to_id uuid not null,
 by_id uuid,
 kind text not null,
 about_id uuid,
 opens_id uuid,
 forget boolean not null default false
);
create function member_internal.tell(p_to uuid[],p_by uuid,p_kind text,p_about uuid,p_opens uuid,p_forget boolean default false) returns void
language sql volatile security definer set search_path='' as $$
 insert into member_internal.coming_notices(to_id,by_id,kind,about_id,opens_id,forget) select distinct x,p_by,p_kind,p_about,p_opens,p_forget from unnest(p_to) x $$;
-- It fires once for each row. The first time it gives them all, and then there is nothing left to do. notify refuses what
-- doesn't fit its kind. Forgetting something that was never given does nothing.
-- "where true": the login of the app's own calls refuses a delete or an update that has no condition, also in here.
create function member_internal.give_notices() returns trigger language plpgsql volatile security definer set search_path='' as $$
declare c member_internal.coming_notices%rowtype;
begin
 if not exists(select 1 from member_internal.coming_notices x where x.n=new.n) then return null;end if;
 perform member_internal.lock_notices(array(select x.to_id from member_internal.coming_notices x));
 for c in select * from member_internal.coming_notices x order by x.n loop
  if c.forget then perform member_internal.forget_notice(c.to_id,c.by_id,c.kind,c.about_id);
  else perform member_internal.notify(c.to_id,c.by_id,c.kind,c.about_id,c.opens_id);end if;
 end loop;
 delete from member_internal.coming_notices where true;
 return null;
end $$;
create constraint trigger coming_notices_give_trg after insert on member_internal.coming_notices
 deferrable initially deferred for each row execute function member_internal.give_notices();

-- close_offers of 0219 for all buyers, and each of them hears of it. The caller holds the listing.
create function member_internal.close_and_tell(p_listing uuid,p_accepted boolean) returns void language plpgsql volatile security definer set search_path='' as $$
declare buyers uuid[]:=array(select q.buyer_id from public.listing_offers o join public.listing_enquiries q on q.enquiry_id=o.enquiry_id join public.listings l on l.listing_id=o.listing_id
 where o.listing_id=p_listing and l.outcome is null and (o.state='waiting' or (p_accepted and o.state='accepted')));
begin
 perform member_internal.close_offers(p_listing,p_accepted,null);
 perform member_internal.tell(buyers,null,'offer_closed',p_listing,p_listing);
end $$;

-- A bottle that is opened, finished or retired. It refuses nothing, and touches no stock. A mark that is there already tells nobody again.
create or replace function member_internal.flag_listing() returns trigger language plpgsql security definer set search_path='' as $$
declare l public.listings%rowtype;
begin
 select * into l from public.listings x where x.bottle_id=new.id and x.outcome is null;
 if not found then return null;end if;
 if not exists(select 1 from member_internal.coming_notices n where n.to_id=l.seller_id and n.kind='listing_flagged') then
  perform 1 from public.listings x where x.seller_id=l.seller_id and x.outcome is null order by x.listing_id for update;end if;
 update public.listings x set bottle_gone=true where x.listing_id=l.listing_id and x.outcome is null and not x.bottle_gone;
 if found then
  perform member_internal.close_and_tell(l.listing_id,false);
  perform member_internal.tell(array[l.seller_id],null,'listing_flagged',l.listing_id,l.listing_id);
 end if;
 return null;end $$;
-- Each statement that adds corrections. The release has the new year already, so linked_wine answers with it.
create function member_internal.follow_year() returns trigger language plpgsql volatile security definer set search_path='' as $$
declare l public.listings%rowtype;page uuid;edition uuid;
begin
 for l in select x.* from public.listings x where x.outcome is null and x.bottle_id in (select b.id from added y
   join public.stock_lots s on s.owner_tenant_id=y.owner_tenant_id and s.package_id=y.package_id join public.physical_bottles b on b.lot_id=s.id)
   order by x.listing_id for update of x loop
  select w.wine_id,w.edition_id into page,edition from public.physical_bottles b join public.stock_lots s on s.id=b.lot_id join public.pilot_packages k on k.id=s.package_id
   cross join lateral member_internal.linked_wine(b.owner_tenant_id,k.release_id) w where b.id=l.bottle_id;
  if not found then page:=l.wine_id;edition:=null;end if;
  continue when (page,edition) is not distinct from (l.wine_id,l.edition_id)
   or exists(select 1 from member_internal.wine_now(l.wine_id,l.edition_id) w where w.wine_id=page and w.edition_id is not distinct from edition);
  perform member_internal.close_and_tell(l.listing_id,false);
  update public.listing_offers o set wine_changed=true where o.listing_id=l.listing_id and o.state='accepted';
  update public.listings x set wine_id=page,edition_id=edition,version=x.version+1 where x.listing_id=l.listing_id;
 end loop;
 return null;
end $$;
create trigger collection_year_corrections_follow_trg after insert on public.collection_year_corrections
 referencing new table as added for each statement execute function member_internal.follow_year();

-- As 0219 has it, with the locks of a collection in the order of the stock commands, and the news for those whose offers it closes.
create or replace function public.save_listing(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;l public.listings%rowtype;w record;amount bigint;coin text:=p_command->'price'->>'currency';
 words text:=p_command->>'note';stamp timestamptz;about jsonb:='{}';begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['create_listing','change_listing']);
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
  raise exception using errcode='PT409',message='MARKET_LISTING_CHANGED';end if;if p_command->'historyIds'<>'[]' then raise exception using errcode='PT409',message='MARKET_HISTORY_CHANGED';end if;
 stamp:=clock_timestamp();
 if p_command->>'kind'='create_listing' then
  insert into public.listings(seller_id,bottle_id,owner_tenant_id,size_ml,wine_id,edition_id,amount_minor,currency,note,listed_at,expires_at)
   values(mine.member_id,l.bottle_id,w.tenant_id,w.size_ml,w.wine_id,w.edition_id,amount,coin,words,stamp,stamp+interval '30 days') returning * into l;
 else
  -- Only what a reader would see otherwise closes the offers. Saving it as it was only gives it its days again.
  if (l.amount_minor,l.currency,l.note) is distinct from (amount,coin,words)
   or not exists(select 1 from member_internal.wine_now(l.wine_id,l.edition_id) n where n.wine_id=w.wine_id and n.edition_id is not distinct from w.edition_id) then
   perform member_internal.close_and_tell(l.listing_id,false);
   l.version:=l.version+1;
  end if;
  update public.listings x set wine_id=w.wine_id,edition_id=w.edition_id,amount_minor=amount,currency=coin,note=words,version=l.version,expires_at=stamp+interval '30 days'
   where x.listing_id=l.listing_id returning * into l;
 end if;
 return member_internal.market_done(mine,p_operation_key,p_command,about||jsonb_build_object('listingId',l.listing_id,'listingVersion',l.version,'expiresAt',member_internal.moment(l.expires_at)));end $$;
-- As 0219 has it. Whose offer waited or stood hears that it is closed. Nobody is told of a sale that went through.
create or replace function public.end_listing(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;l public.listings%rowtype;what text:=coalesce(p_command->>'outcome','reopen');stands text;
begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['end_listing','reopen_listing']);if b.prior is not null then return b.prior;end if;mine:=b.mine;perform member_internal.market_hold(mine,mine.member_id);
 if what='reopen' then perform member_internal.assert_can_act(mine.actor_id,'listing','listing');end if;
 select * into l from public.listings x where x.listing_id=(p_command->>'listingId')::uuid and x.seller_id=mine.member_id for update;
 if not found or (what='reopen' and not member_internal.listing_opens(mine.actor_id,l,false)) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 stands:=member_internal.listing_state(l);
 if stands='ended' or (what<>'taken_down' and stands<>'agreed') or (what='reopen' and l.bottle_gone)
  or (select o.offer_id from public.listing_offers o where o.listing_id=l.listing_id and o.state='accepted') is distinct from (p_command->>'acceptedOfferId')::uuid then raise exception using errcode='PT409',message='MARKET_NOT_NOW';end if;
 if what<>'finished' then perform member_internal.close_and_tell(l.listing_id,true);end if;
 if what<>'reopen' then update public.listings x set outcome=what,ended_at=clock_timestamp() where x.listing_id=l.listing_id;end if;
 return member_internal.market_done(mine,p_operation_key,p_command,jsonb_build_object('listingId',l.listing_id));end $$;
-- As 0219 has it, and the seller hears of it.
create or replace function public.send_enquiry(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;l public.listings%rowtype;them public.member_profiles%rowtype;made uuid;begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['enquire']);
 if b.prior is not null then return b.prior;end if;mine:=b.mine;
 select p.* into them from public.listings x join public.member_profiles p on p.member_id=x.seller_id where x.listing_id=(p_command->>'listingId')::uuid
  and (p.member_id=mine.member_id or (member_internal.listing_opens(mine.actor_id,x,false) and member_internal.can_contact(mine.actor_id,p.actor_id)));perform member_internal.market_hold(mine,coalesce(them.member_id,mine.member_id));
 perform member_internal.assert_can_act(mine.actor_id,'enquiry','listing_enquiry');if them.member_id is null then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 select * into l from public.listings x where x.listing_id=(p_command->>'listingId')::uuid for update;
 if not found or not member_internal.listing_opens(mine.actor_id,l,false) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 if l.seller_id=mine.member_id then raise exception using errcode='22023',message='MARKET_SELF';end if;
 if not member_internal.can_contact(mine.actor_id,them.actor_id) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 if exists(select 1 from public.listing_enquiries q where q.listing_id=l.listing_id and q.buyer_id=mine.member_id) then raise exception using errcode='PT409',message='MARKET_ENQUIRED';end if;
 if member_internal.name_wine(l.wine_id,l.edition_id) is null then raise exception using errcode='PT409',message='MARKET_NOT_NOW';end if;
 insert into public.listing_enquiries(listing_id,buyer_id,words) values(l.listing_id,mine.member_id,p_command->>'words') returning enquiry_id into made;
 perform member_internal.tell(array[l.seller_id],mine.member_id,'enquiry_received',l.listing_id,l.listing_id);
 return member_internal.market_done(mine,p_operation_key,p_command,jsonb_build_object('listingId',l.listing_id,'enquiryId',made));end $$;
-- As 0219 has it, and the seller hears of it.
create or replace function public.make_offer(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;q public.listing_enquiries%rowtype;l public.listings%rowtype;them public.member_profiles%rowtype;made uuid;
begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['make_offer']);if b.prior is not null then return b.prior;end if;mine:=b.mine;
 select * into q from public.listing_enquiries x where x.enquiry_id=(p_command->>'enquiryId')::uuid and x.buyer_id=mine.member_id;
 select p.* into them from public.listings x join public.member_profiles p on p.member_id=x.seller_id where x.listing_id=q.listing_id
  and member_internal.enquiry_opens(mine.actor_id,q,false) and member_internal.listing_opens(mine.actor_id,x,false) and member_internal.can_contact(mine.actor_id,p.actor_id);perform member_internal.market_hold(mine,coalesce(them.member_id,mine.member_id));
 perform member_internal.assert_can_act(mine.actor_id,'offer','listing_enquiry');if them.member_id is null then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 select * into l from public.listings x where x.listing_id=q.listing_id for update;
 if not found or not member_internal.enquiry_opens(mine.actor_id,q,false) or not member_internal.listing_opens(mine.actor_id,l,false) or not member_internal.can_contact(mine.actor_id,them.actor_id) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 if member_internal.listing_state(l)<>'open' or member_internal.name_wine(l.wine_id,l.edition_id) is null then raise exception using errcode='PT409',message='MARKET_NOT_NOW';end if;
 if l.version::text<>p_command->>'seenVersion' then raise exception using errcode='PT409',message='MARKET_LISTING_CHANGED';end if;
 if p_command->>'terms'<>member_internal.market_terms() then raise exception using errcode='PT409',message='MARKET_TERMS_CHANGED';end if;
 if l.currency<>p_command->'price'->>'currency' then raise exception using errcode='22023',message='MARKET_REQUEST_INVALID';end if;
 update public.listing_offers o set state='withdrawn',settled_at=greatest(clock_timestamp(),o.made_at) where o.enquiry_id=q.enquiry_id and o.state='waiting';
 insert into public.listing_offers(enquiry_id,listing_id,amount_minor,currency,buyer_terms)
  values(q.enquiry_id,l.listing_id,(p_command->'price'->>'amountMinor')::bigint,p_command->'price'->>'currency',p_command->>'terms') returning offer_id into made;
 perform member_internal.tell(array[l.seller_id],mine.member_id,'offer_received',l.listing_id,l.listing_id);
 return member_internal.market_done(mine,p_operation_key,p_command,jsonb_build_object('enquiryId',q.enquiry_id,'offerId',made));end $$;
-- As 0219 has it, and the other side hears of it. An offer that is taken back while it waits leaves the seller's list.
create or replace function public.settle_offer(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;o public.listing_offers%rowtype;q public.listing_enquiries%rowtype;l public.listings%rowtype;what text:=p_command->>'kind';
 them public.member_profiles%rowtype;about jsonb;
begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['withdraw_offer','accept_offer','decline_offer']);
 if b.prior is not null then return b.prior;end if;mine:=b.mine;
 select x.* into o from public.listing_offers x join public.listing_enquiries e on e.enquiry_id=x.enquiry_id join public.listings s on s.listing_id=x.listing_id
  where x.offer_id=(p_command->>'offerId')::uuid and mine.member_id=case when what='withdraw_offer' then e.buyer_id else s.seller_id end;
 select * into q from public.listing_enquiries x where x.enquiry_id=o.enquiry_id;
 if what='accept_offer' then
  select p.* into them from public.member_profiles p join public.listings s on s.listing_id=o.listing_id where p.member_id=q.buyer_id
   and member_internal.enquiry_opens(mine.actor_id,q,false) and member_internal.listing_opens(mine.actor_id,s,false) and member_internal.can_contact(mine.actor_id,p.actor_id);
  perform member_internal.market_hold(mine,coalesce(them.member_id,mine.member_id));perform member_internal.assert_can_act(mine.actor_id,'answer','listing_enquiry');
  if them.member_id is null then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 else perform member_internal.market_hold(mine,mine.member_id);end if;
 select * into l from public.listings x where x.listing_id=o.listing_id for update;
 if not found then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 select * into o from public.listing_offers x where x.offer_id=o.offer_id;
 select * into q from public.listing_enquiries x where x.enquiry_id=o.enquiry_id;
 if what='accept_offer' and not (member_internal.enquiry_opens(mine.actor_id,q,false) and member_internal.listing_opens(mine.actor_id,l,false) and member_internal.can_contact(mine.actor_id,them.actor_id)) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 if o.state<>'waiting' and not (what='withdraw_offer' and o.state='accepted' and l.outcome is null) then raise exception using errcode='PT409',message='MARKET_OFFER_GONE';end if;
 if what='accept_offer' then
  if member_internal.listing_state(l)<>'open' or member_internal.name_wine(l.wine_id,l.edition_id) is null then raise exception using errcode='PT409',message='MARKET_NOT_NOW';end if;
  if p_command->>'terms'<>member_internal.market_terms() then raise exception using errcode='PT409',message='MARKET_TERMS_CHANGED';end if;
 end if;
 update public.listing_offers x set state=case what when 'accept_offer' then 'accepted' when 'decline_offer' then 'declined' else 'withdrawn' end,
  settled_at=greatest(clock_timestamp(),x.made_at),seller_terms=coalesce(p_command->>'terms',x.seller_terms) where x.offer_id=o.offer_id;
 about:=jsonb_build_object('offerId',o.offer_id);
 if what='withdraw_offer' then
  if o.state='accepted' then perform member_internal.tell(array[l.seller_id],null,'agreement_ended',l.listing_id,l.listing_id);
  else perform member_internal.tell(array[l.seller_id],mine.member_id,'offer_received',l.listing_id,l.listing_id,true);end if;
 else perform member_internal.tell(array[q.buyer_id],null,case what when 'accept_offer' then 'offer_accepted' else 'offer_declined' end,l.listing_id,l.listing_id);end if;
 if what='accept_offer' then
  perform member_internal.close_and_tell(l.listing_id,false);
  q.chat_id:=member_internal.open_chat(mine,q.buyer_id);
  update public.listing_enquiries x set chat_id=q.chat_id where x.enquiry_id=q.enquiry_id;
  about:=about||jsonb_build_object('chatId',q.chat_id);
 end if;
 return member_internal.market_done(mine,p_operation_key,p_command,about);end $$;
-- As 0219 has it, with what the trigger on corrected years wrote.
create or replace function member_internal.enquiry_row(p_mine public.member_profiles,q public.listing_enquiries) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('enquiryId',q.enquiry_id,'listingId',q.listing_id,'side',case when q.buyer_id=p_mine.member_id then 'buying' else 'selling' end,
  'listing',(select member_internal.listing_card(l) from public.listings l where l.listing_id=q.listing_id and member_internal.listing_opens(p_mine.actor_id,l,false)),
  'buyer',member_internal.person(q.buyer_id),'hidden',h.hidden,'words',case when not h.hidden then q.words end,'askedAt',member_internal.moment(q.asked_at),'chatId',q.chat_id,
  'offer',(select jsonb_build_object('offerId',o.offer_id,'price',member_internal.market_price(o.amount_minor,o.currency),'state',o.state,'madeAt',member_internal.moment(o.made_at),
    'settledAt',member_internal.moment(o.settled_at),'wineChanged',o.wine_changed) from public.listing_offers o where o.enquiry_id=q.enquiry_id order by o.made_at desc,o.offer_id desc limit 1))
 from (select member_internal.is_hidden('listing_enquiry',q.enquiry_id) hidden) h $$;

alter table member_internal.coming_notices enable row level security;
revoke all on member_internal.coming_notices from public,anon,authenticated,service_role;
revoke all on sequence member_internal.coming_notices_n_seq from public,anon,authenticated,service_role;
revoke all on function member_internal.tell(uuid[],uuid,text,uuid,uuid,boolean),member_internal.give_notices(),member_internal.close_and_tell(uuid,boolean),member_internal.follow_year()
 from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
