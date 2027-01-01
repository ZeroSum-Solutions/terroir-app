-- Down 0233: Market as 0219 left it. It stops while an offer is marked because its wine got another year: the older table can't say so.
-- The notices that Market gave stay. 0229 keeps them, and its list shows them.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.listing_offers in access exclusive mode;
lock table member_internal.coming_notices,public.collection_year_corrections in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.listing_offers where wine_changed) then raise exception using errcode='55000',message='MARKET_FOLLOW_UPS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function member_internal.follow_year() cascade;
drop table member_internal.coming_notices;
drop function member_internal.give_notices();
drop function member_internal.tell(uuid[],uuid,text,uuid,uuid,boolean);
drop function member_internal.close_and_tell(uuid,boolean);
alter table public.listing_offers drop constraint listing_offers_wine_changed_check,drop column wine_changed;
create or replace function member_internal.flag_listing() returns trigger language plpgsql security definer set search_path='' as $$
declare listing uuid;begin select l.listing_id into listing from public.listings l where l.bottle_id=new.id and l.outcome is null for update;
 if found then
  perform member_internal.close_offers(listing,false,null);update public.listings l set bottle_gone=true where l.listing_id=listing;
 end if;
 return null;end $$;
create or replace function public.save_listing(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;l public.listings%rowtype;w record;amount bigint;coin text:=p_command->'price'->>'currency';
 words text:=p_command->>'note';stamp timestamptz;about jsonb:='{}';begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['create_listing','change_listing']);
 if b.prior is not null then return b.prior;end if;mine:=b.mine;perform member_internal.market_hold(mine,mine.member_id);perform member_internal.assert_can_act(mine.actor_id,'listing','listing');
 amount:=(p_command->'price'->>'amountMinor')::bigint;
 -- The right to this collection, held before anything of it: taking it away goes first, or waits.
 perform 1 from public.personal_contexts c join public.tenants t on t.id=c.id join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id where c.owner_actor_id=mine.actor_id for share of t,g;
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
   perform member_internal.close_offers(l.listing_id,false,null);
   l.version:=l.version+1;
  end if;
  update public.listings x set wine_id=w.wine_id,edition_id=w.edition_id,amount_minor=amount,currency=coin,note=words,version=l.version,expires_at=stamp+interval '30 days'
   where x.listing_id=l.listing_id returning * into l;
 end if;
 return member_internal.market_done(mine,p_operation_key,p_command,about||jsonb_build_object('listingId',l.listing_id,'listingVersion',l.version,'expiresAt',member_internal.moment(l.expires_at)));end $$;
create or replace function public.end_listing(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;l public.listings%rowtype;what text:=coalesce(p_command->>'outcome','reopen');stands text;
begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['end_listing','reopen_listing']);if b.prior is not null then return b.prior;end if;mine:=b.mine;perform member_internal.market_hold(mine,mine.member_id);
 if what='reopen' then perform member_internal.assert_can_act(mine.actor_id,'listing','listing');end if;
 select * into l from public.listings x where x.listing_id=(p_command->>'listingId')::uuid and x.seller_id=mine.member_id for update;
 if not found or (what='reopen' and not member_internal.listing_opens(mine.actor_id,l,false)) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 stands:=member_internal.listing_state(l);
 if stands='ended' or (what<>'taken_down' and stands<>'agreed') or (what='reopen' and l.bottle_gone)
  or (select o.offer_id from public.listing_offers o where o.listing_id=l.listing_id and o.state='accepted') is distinct from (p_command->>'acceptedOfferId')::uuid then raise exception using errcode='PT409',message='MARKET_NOT_NOW';end if;
 if what<>'finished' then perform member_internal.close_offers(l.listing_id,true,null);end if;
 if what<>'reopen' then update public.listings x set outcome=what,ended_at=clock_timestamp() where x.listing_id=l.listing_id;end if;
 return member_internal.market_done(mine,p_operation_key,p_command,jsonb_build_object('listingId',l.listing_id));end $$;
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
 return member_internal.market_done(mine,p_operation_key,p_command,jsonb_build_object('listingId',l.listing_id,'enquiryId',made));end $$;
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
 return member_internal.market_done(mine,p_operation_key,p_command,jsonb_build_object('enquiryId',q.enquiry_id,'offerId',made));end $$;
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
 if what='accept_offer' then
  perform member_internal.close_offers(l.listing_id,false,null);
  q.chat_id:=member_internal.open_chat(mine,q.buyer_id);
  update public.listing_enquiries x set chat_id=q.chat_id where x.enquiry_id=q.enquiry_id;
  about:=about||jsonb_build_object('chatId',q.chat_id);
 end if;
 return member_internal.market_done(mine,p_operation_key,p_command,about);end $$;
create or replace function member_internal.enquiry_row(p_mine public.member_profiles,q public.listing_enquiries) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('enquiryId',q.enquiry_id,'listingId',q.listing_id,'side',case when q.buyer_id=p_mine.member_id then 'buying' else 'selling' end,
  'listing',(select member_internal.listing_card(l) from public.listings l where l.listing_id=q.listing_id and member_internal.listing_opens(p_mine.actor_id,l,false)),
  'buyer',member_internal.person(q.buyer_id),'hidden',h.hidden,'words',case when not h.hidden then q.words end,'askedAt',member_internal.moment(q.asked_at),'chatId',q.chat_id,
  'offer',(select jsonb_build_object('offerId',o.offer_id,'price',member_internal.market_price(o.amount_minor,o.currency),'state',o.state,'madeAt',member_internal.moment(o.made_at),
    'settledAt',member_internal.moment(o.settled_at),'wineChanged',false) from public.listing_offers o where o.enquiry_id=q.enquiry_id order by o.made_at desc,o.offer_id desc limit 1))
 from (select member_internal.is_hidden('listing_enquiry',q.enquiry_id) hidden) h $$;
notify pgrst,'reload schema';
