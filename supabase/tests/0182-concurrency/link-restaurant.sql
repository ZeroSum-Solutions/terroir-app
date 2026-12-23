-- Clean-up check: account 2 is also given a restaurant the fixture did not make. Stays open, so the refusal undoes it.
begin;
insert into public.restaurants(id,name) values('f1829000-0000-4000-8000-0000000000b1','Race 0182 elsewhere');
insert into public.memberships(user_id,restaurant_id,role) values('f1829000-0000-4000-8000-000000000002','f1829000-0000-4000-8000-0000000000b1','staff');
select 'linked' answer;
