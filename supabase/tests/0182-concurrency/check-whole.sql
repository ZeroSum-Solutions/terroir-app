-- After a refused clean-up: the fixture is as it was, and the link that caused the refusal was undone with it.
select case when (select count(*) from auth.users where email like 'race-0182-%@example.test')=3
 and (select count(*) from public.restaurants where name like 'Race 0182 older %')=3 and (select count(*) from public.tenants where name='Race 0182 Bistro')=1
 and not exists(select 1 from public.restaurants where name='Race 0182 elsewhere') and not exists(select 1 from public.tenants where name='Race 0182 elsewhere')
 then 'fixture whole' else 'fixture changed' end answer;
