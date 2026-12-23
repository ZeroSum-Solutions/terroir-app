-- Backend D: soft-deletes accounts 2 and 3, the way Auth does. Stays open: no COMMIT here.
begin;
update auth.users set deleted_at=now() where id in ('f1829000-0000-4000-8000-000000000002','f1829000-0000-4000-8000-000000000003');
select 'deleted' answer;
