-- Backend H: the lock a stock write's actor foreign key takes (FOR KEY SHARE), held open. The controller rolls H back.
begin;
set local application_name='terroir-0175-H';
select 1 held from public.actors where auth_user_id='f1759000-0000-4000-8000-000000000001' for key share;
