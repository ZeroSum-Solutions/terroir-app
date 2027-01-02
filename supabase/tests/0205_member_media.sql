-- 0205: photos. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in
-- BEGIN ... ROLLBACK. No file is stored: a row in storage.objects stands for one. Two people at once need two sessions: here it
-- only shows that each command holds the photo it reads.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 1 ana and 2 ben add photos, 3 cleo has a restaurant account, 4 dov has not joined, 5 has an actor that is turned off.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2051000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2052000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create temporary table s_photo(n integer primary key,id uuid);
grant all on s_photo to authenticated,service_role;
create function pg_temp.photo(n integer) returns uuid language sql as $$ select p.id from s_photo p where p.n=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select a.id from public.actors a where a.auth_user_id=pg_temp.account(i) $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->>'outcome';end $$;
create function pg_temp.upload(n integer) returns jsonb language sql as $$
 select jsonb_build_object('kind','upload','sourceSha256',lpad(n::text,64,'0'),'sourceBytes',2000+n,'rights','took_it','rightsVersion','media-rights-test-1') $$;
create function pg_temp.start(who integer,k integer,n integer) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.start_media_upload(pg_temp.key(k),pg_temp.upload(n));end $$;
create function pg_temp.stored(n integer) returns jsonb language sql as $$ select jsonb_build_object('sha256',lpad(n::text,64,'a'),'storedBytes',1000+n,'width',640,'height',480) $$;
create function pg_temp.put(p uuid,bytes integer,type text) returns void language sql as $$
 insert into storage.objects(bucket_id,name,metadata) values('member-media',p||'.webp',jsonb_build_object('size',bytes,'mimetype',type)) $$;
create function pg_temp.remove(who integer,k integer,p uuid) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.delete_media(pg_temp.key(k),jsonb_build_object('kind','delete','mediaId',p));end $$;
-- A whole upload: photo n, by this person, with key 100+n.
create function pg_temp.add(who integer,n integer) returns void language plpgsql as $$
declare p uuid;
begin
 p:=(pg_temp.start(who,100+n,n)->>'mediaId')::uuid;perform pg_temp.put(p,1000+n,'image/webp');
 perform public.finish_media_upload(p,pg_temp.stored(n));insert into s_photo values(n,p);
end $$;
-- Saves an item as this person, with the photos they list and the ones they were shown.
create function pg_temp.save(who integer,item integer,photos integer[],shown integer[]) returns text language plpgsql as $$
begin
 perform member_internal.attach_media(pg_temp.actor(who),'club',pg_temp.key(item),jsonb_build_object(
  'photos',coalesce((select jsonb_agg(jsonb_build_object('mediaId',pg_temp.photo(x),'description','Photo '||x) order by o) from unnest(photos) with ordinality u(x,o)),'[]'),
  'shown',coalesce((select jsonb_agg(pg_temp.photo(x)) from unnest(shown) x),'[]')));
 return 'saved';
exception when others then return sqlerrm;end $$;
create function pg_temp.words(item integer) returns text language plpgsql as $$ begin return (select string_agg(p.n||':'||coalesce(j->>'description','none'),' ' order by o)
 from jsonb_array_elements(member_internal.item_photos_for_report('club',pg_temp.key(item))) with ordinality x(j,o) join s_photo p on p.id=(j->>'mediaId')::uuid);end $$;
create function pg_temp.names(p jsonb) returns text language sql as $$
 select coalesce((select string_agg(p.n::text,' ' order by o) from jsonb_array_elements(p) with ordinality x(j,o) join s_photo p on p.id=(j->>'mediaId')::uuid),'none') $$;
-- These three are plpgsql so that each call sees what the call before it did.
create function pg_temp.seen(who integer,item integer) returns text language plpgsql as $$ begin return (pg_temp.names(member_internal.item_photos(pg_temp.actor(who),'club',pg_temp.key(item))));end $$;
create function pg_temp.all_of(item integer) returns text language plpgsql as $$ begin return (pg_temp.names(member_internal.item_photos_for_report('club',pg_temp.key(item))));end $$;
create function pg_temp.gone() returns text language plpgsql as $$ begin return (select coalesce(string_agg(p.n::text,' ' order by p.n),'none') from s_photo p join public.member_media m on m.media_id=p.id where m.deleted_at is not null);end $$;

insert into member_internal.accounts(account_id) values(pg_temp.account(1)),(pg_temp.account(2)),(pg_temp.account(4));
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-205-'||i||'@example.test',now(),now(),now() from generate_series(1,5) i;
insert into public.actors(auth_user_id,disabled_at) values(pg_temp.account(5),now());
set local role authenticated;
select is(pg_temp.join_as(1,1,'ana')||' '||pg_temp.join_as(2,2,'ben')||' '||pg_temp.join_as(3,3,'cleo'),'joined joined joined','three members');
reset role;

-- Who may call what, and what cannot be reached. The bucket is private and has no storage policy.
select is((select array_agg(p.proname||' '||r order by p.proname,r) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r
 where p.pronamespace='public'::regnamespace and p.proname in ('start_media_upload','finish_media_upload','delete_media') and has_function_privilege(r,p.oid,'execute')),
 array['delete_media authenticated','finish_media_upload service_role','start_media_upload authenticated'],'each function has one kind of caller');
select is((select count(*)::integer from unnest(array['anon','authenticated','service_role']) r where exists(select 1 from pg_proc p where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute'))
 or exists(select 1 from pg_class c where c.relname in ('member_media','member_media_uses') and (has_table_privilege(r,c.oid,'select,insert,update,delete,truncate') or not c.relrowsecurity))),0,'no API role reaches a table or a private helper');
select is((select concat_ws(' ',public,file_size_limit,allowed_mime_types) from storage.buckets where id='member-media'),'f 10000000 {image/webp}','the bucket');
select is((select hourly from public.write_allowances where action='upload'),60,'sixty uploads an hour');
select is((select count(*)::integer from pg_policies where schemaname='storage' and concat(qual,with_check) !~ 'bucket_id = '''),0,'every storage policy names its own bucket');
select pg_temp.put(pg_temp.key(99),1,'image/webp');
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$insert into storage.objects(bucket_id,name) values('member-media','x.webp')$$,'42501',null,'a signed-in person can''t store a file themselves');
select is((select count(*)::integer from storage.objects where bucket_id='member-media'),0,'nor list the files');

-- Starting an upload.
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select public.start_media_upload(pg_temp.key(90),pg_temp.upload(1))$$,'42501','SETUP_AUTH_REQUIRED','signed out');
select throws_ok($$select pg_temp.start(4,90,1)$$,'42501','PEOPLE_NOT_JOINED','not joined');
select throws_ok($$select pg_temp.start(5,90,1)$$,'42501','SETUP_ACTOR_DISABLED','an account that is turned off');
select pg_temp.as_user(1);
select throws_ok(format('select public.start_media_upload(pg_temp.key(90),%s)',c),'22023','MEDIA_REQUEST_INVALID','not a command: '||c) from unnest(array['null','''[]''','pg_temp.upload(1)-''rights''','pg_temp.upload(1)||''{"owner":"x"}''',
 'pg_temp.upload(1)||''{"kind":"delete"}''','pg_temp.upload(1)||''{"sourceBytes":0}''','pg_temp.upload(1)||''{"sourceBytes":10000001}''','pg_temp.upload(1)||''{"sourceBytes":"5"}''','pg_temp.upload(1)||''{"sourceBytes":1.5}''',
 'pg_temp.upload(1)||''{"sourceSha256":"AB"}''','pg_temp.upload(1)||''{"rights":"found_it"}''','pg_temp.upload(1)||''{"rightsVersion":null}''','pg_temp.upload(1)||''{"rightsVersion":"A b"}''','pg_temp.upload(1)||''{"rightsVersion":1}''','pg_temp.upload(1)||jsonb_build_object(''sourceSha256'',repeat(''1'',64)::numeric)']) c;
insert into s_photo select 1,(j->>'mediaId')::uuid from pg_temp.start(1,10,1) j where j->>'state'='started';
select is(pg_temp.start(1,10,1),jsonb_build_object('state','started','mediaId',pg_temp.photo(1)),'the same key asks for the same file');
select throws_ok($$select pg_temp.start(1,10,2)$$,'23505','MEDIA_KEY_CONFLICT','the same key with another file');
select throws_ok($$select pg_temp.remove(1,11,pg_temp.photo(1))$$,'42501','MEDIA_NOT_FOUND','one that is only started can''t be deleted');
reset role;
select is((select count(*)::integer from member_internal.allowance_uses where action='upload' and actor_id=pg_temp.actor(1)),1,'asking again spent nothing');
select is(pg_temp.save(1,1,array[1],'{}'),'MEDIA_NOT_FOUND','nor used');

-- Storing it.
select is(public.finish_media_upload(pg_temp.photo(1),pg_temp.stored(1)),null,'no file in the bucket: unknown');
insert into storage.buckets(id,name) values('suite-205','suite-205');
insert into storage.objects(bucket_id,name,metadata) values('suite-205',pg_temp.photo(1)||'.webp','{"size":1001,"mimetype":"image/webp"}');
select is(public.finish_media_upload(pg_temp.photo(1),pg_temp.stored(1)),null,'nor is one in another bucket');
select pg_temp.put(pg_temp.photo(1),1002,'image/webp');
select is(public.finish_media_upload(pg_temp.photo(1),pg_temp.stored(1)),null,'a file of another size: unknown');
update storage.objects set metadata='{"size":1001,"mimetype":"image/jpeg"}' where name=pg_temp.photo(1)||'.webp';
select is(public.finish_media_upload(pg_temp.photo(1),pg_temp.stored(1)),null,'or of another type');
update storage.objects set metadata='{"size":1001,"mimetype":"image/webp"}' where name=pg_temp.photo(1)||'.webp';
select throws_ok(format('select public.finish_media_upload(pg_temp.photo(1),%s)',c),'22023','MEDIA_REQUEST_INVALID','not a stored file: '||c) from unnest(array['null','pg_temp.stored(1)-''width''','pg_temp.stored(1)||''{"height":4097}''','pg_temp.stored(1)||''{"width":4097}''','pg_temp.stored(1)||''{"x":1}''','pg_temp.stored(1)||''{"sha256":"AB"}''','pg_temp.stored(1)||jsonb_build_object(''sha256'',repeat(''1'',64)::numeric)','pg_temp.stored(1)||''{"storedBytes":10000001}''']) c;
select throws_ok($$select public.finish_media_upload(pg_temp.key(98),pg_temp.stored(1))$$,'42501','MEDIA_NOT_FOUND','a photo that does not exist');
select throws_ok('select public.finish_media_upload(null,pg_temp.stored(1))','22023','MEDIA_REQUEST_INVALID','no photo named');
create temporary table s_receipt as select public.finish_media_upload(pg_temp.photo(1),pg_temp.stored(1)) j;
select is((select j from s_receipt),jsonb_build_object('version',1,'operationKey',pg_temp.key(10),'replayed',false,'command',pg_temp.upload(1),
 'photo',jsonb_build_object('mediaId',pg_temp.photo(1),'width',640,'height',480)),'the receipt, whole');
select is(public.finish_media_upload(pg_temp.photo(1),pg_temp.stored(7)),(select j||'{"replayed":true}' from s_receipt),'a second call gives the first receipt');
update public.member_media set started_at=now()-interval '1 day' where media_id=pg_temp.photo(1);
select is(pg_temp.start(1,10,1),(select jsonb_build_object('state','stored','receipt',j||'{"replayed":true}') from s_receipt),'and so does the key');
select is((select started_at>=now() from public.member_media where media_id=pg_temp.photo(1)),true,'which counts as asking for it again');
select throws_ok($$select pg_temp.remove(1,10,pg_temp.photo(1))$$,'23505','MEDIA_KEY_CONFLICT','the key of an upload deletes nothing');
create temporary table s_big as select (public.start_media_upload(pg_temp.key(12),pg_temp.upload(13)||jsonb_build_object('sourceBytes',10000000,'rights','has_permission','rightsVersion',repeat('a',40)))->>'mediaId')::uuid id from pg_temp.as_user(1);
select pg_temp.put(id,9999999,'image/webp') from s_big;
select public.finish_media_upload(id,pg_temp.stored(13)||'{"storedBytes":9999999,"width":4096,"height":4096}') from s_big;
select is((select concat_ws(' ',m.source_sha256,m.source_bytes,m.rights,m.rights_version,m.sha256,m.stored_bytes,m.width,m.height) from public.member_media m join s_big b on b.id=m.media_id),
 concat_ws(' ',lpad('13',64,'0'),10000000,'has_permission',repeat('a',40),lpad('13',64,'a'),9999999,4096,4096),'the largest file and photo, and what is kept of each');

-- Items use photos: only one's own can be added, the list has an order, and the last use counts.
select pg_temp.add(1,n) from generate_series(2,12) n;
select pg_temp.add(2,n) from generate_series(21,23) n;
select is(pg_temp.save(1,1,array[3,1,2],'{}')||' '||pg_temp.seen(2,1),'saved 3 1 2','three photos in the order of the list');
select is((select array_agg(p.n order by p.n) from s_photo p join public.member_media m on m.media_id=p.id where m.used_at is not null),array[1,2,3],'these three count as used');
create function pg_temp.big_on(k text) returns text language sql as $$ select format('select member_internal.attach_media(pg_temp.actor(1),%L,pg_temp.key(97),jsonb_build_object(''shown'',''[]''::jsonb,''photos'',jsonb_build_array(jsonb_build_object(''mediaId'',(select id from s_big),''description'',null))))',k) $$;
select lives_ok(pg_temp.big_on(k),'a photo on a '||k) from unnest(array['storage_unit','post','message','club']) k;
select throws_ok(pg_temp.big_on('producer_page'),'42501','MEDIA_NOT_FOUND','and a producer''s page shares none of those, since 0246');
select is(member_internal.item_photos(null,'club',pg_temp.key(1))->0,jsonb_build_object('mediaId',pg_temp.photo(3),'description','Photo 3','width',640,'height',480),'one photo, whole');
select is(member_internal.item_photos_for_report('club',pg_temp.key(1)),member_internal.item_photos(null,'club',pg_temp.key(1)),'the copy in a report has the same fields');
select is(member_internal.item_photos(null,'club',pg_temp.key(96))||member_internal.item_photos_for_report('club',pg_temp.key(96)),'[]','an item without photos has an empty list');
select is(pg_temp.save(2,1,array[3,1,2,4],array[3,1,2]),'MEDIA_NOT_FOUND','ben can''t add a photo of ana''s');
select is(pg_temp.save(2,1,array[21,2,3],array[3,1,2])||' '||pg_temp.seen(1,1)||' '||pg_temp.gone(),'saved 21 2 3 1','but may add his own, move hers and take one off, which was its last use');
select is(pg_temp.save(1,1,array[1,2],array[21,2,3]),'MEDIA_NOT_FOUND','a deleted photo can''t come back');
select is(pg_temp.save(1,2,array[2],'{}')||' '||pg_temp.save(1,1,array[21,3],array[21,2,3])||' '||pg_temp.gone(),'saved saved 1','a photo that another item uses stays');
select is(pg_temp.save(1,1,array[3],array[3])||' '||pg_temp.seen(1,1),'saved 3 21','a photo that was not shown stays, after the listed ones');
select is(pg_temp.save(1,1,array[3,4,5,6,7,8,9,10,11,12],array[3]),'MEDIA_ITEM_FULL','eleven with the one ana was not shown');
select is(pg_temp.save(1,1,array[3,4,5,6,7,8,9,10,11,22],array[3]),'MEDIA_NOT_FOUND','a photo that isn''t hers comes before that');
select is(pg_temp.save(1,1,array[3,4,5,6,7,8,9,10,11],array[3])||' '||pg_temp.seen(1,1),'saved 3 4 5 6 7 8 9 10 11 21','ten');
select is(pg_temp.save(2,9,array[4],'{}'),'MEDIA_NOT_FOUND','ben can''t take a photo from ana''s item to his own');
select is(pg_temp.save(1,3,array[2,3,4,5,6,7,8,9,10,11,12],'{}'),'MEDIA_ITEM_FULL','eleven listed');
select throws_ok(format('select member_internal.attach_media(pg_temp.actor(1),%L,pg_temp.key(1),jsonb_build_object(%L,%L::jsonb,%L,(select jsonb_agg(pg_temp.key(n)) from generate_series(1,11) n)))','club','photos','[]','shown'),
 '22023','MEDIA_REQUEST_INVALID','nobody was shown eleven');
select throws_ok($$select member_internal.attach_media(pg_temp.actor(1),'club',null,'{"photos":[],"shown":[]}')$$,'22023','MEDIA_REQUEST_INVALID','no item named');
select throws_ok(format('select member_internal.attach_media(pg_temp.actor(1),%L,pg_temp.key(1),jsonb_build_object(%L,%L::jsonb,%L,jsonb_build_array(jsonb_build_object(%L,pg_temp.photo(3),%L,%s))))','club','shown','[]','photos','mediaId','description',d),
 '22023','MEDIA_REQUEST_INVALID','not a description: '||l) from (values('repeat(''a'',301)','301 characters'),('''a''||chr(10)||''b''','a line break'),('''a''||chr(133)','a control character'),('''a''||chr(31)','the last one below a space'),('''a''||chr(127)','the delete character'),('5','a number'),('null,''x'',1','a field too many'),('''''','empty')) v(d,l);
select ok(member_internal.photo_text_ok(repeat('é',300)),'300 characters are fine');
select throws_ok(format('select member_internal.attach_media(pg_temp.actor(1),%s,pg_temp.key(1),%s)',k,p),'22023','MEDIA_REQUEST_INVALID','not a list of photos: '||p) from (values('''club''','null'),('null','''{"photos":[],"shown":[]}'''),
 ('''club''','''[]'''),('''club''','''{"photos":[]}'''),('''club''','''{"shown":[]}'''),('''club''','''{"photos":[],"shown":[],"x":1}'''),('''club''','''{"photos":[],"shown":["x"]}'''),('''club''','''{"photos":[{"mediaId":"x","description":null}],"shown":[]}'''),
 ('''club''','jsonb_build_object(''shown'',''[]''::jsonb,''photos'',jsonb_build_array(jsonb_build_object(''mediaId'',pg_temp.photo(3))))'),
 ('''club''','jsonb_build_object(''shown'',''[]''::jsonb,''photos'',jsonb_build_array(jsonb_build_object(''mediaId'',pg_temp.photo(3),''description'','' a''),jsonb_build_object(''mediaId'',pg_temp.photo(4),''description'',null)))'),
 ('''club''','jsonb_build_object(''shown'',''[]''::jsonb,''photos'',jsonb_build_array(jsonb_build_object(''mediaId'',pg_temp.photo(3),''description'',null),jsonb_build_object(''mediaId'',pg_temp.photo(3),''description'',null)))')) v(k,p);
select is(pg_temp.seen(1,1),'3 4 5 6 7 8 9 10 11 21','no refusal changed the item');

-- Withdrawn consent hides ben's photos from everyone else, also after he closes the profile. A save keeps what it hides.
select is(pg_temp.save(2,1,array[3,21,22,23],array[3,4,5,6,7,8,9,10,11,21])||' '||pg_temp.gone(),'saved 1 4 5 6 7 8 9 10 11','ben makes room and adds two more');
select pg_temp.add(2,n) from generate_series(24,27) n;
select pg_temp.add(3,43);
select is(pg_temp.save(2,8,array[24],'{}')||' '||pg_temp.save(3,8,array[24,43],array[24]),'saved saved','ben and cleo each add one to another item');
select is(pg_temp.save(2,10,array[25,26],'{}'),'saved','ben makes an item with two');
select member_internal.attach_media(pg_temp.actor(1),'club',pg_temp.key(10),jsonb_build_object('shown',jsonb_build_array(pg_temp.photo(25)),
 'photos',jsonb_build_array(jsonb_build_object('mediaId',pg_temp.photo(25),'description','New words'))));
select is(pg_temp.words(10),'25:New words 26:Photo 26','new words for a listed photo, and the one that was not shown keeps its own');
select pg_temp.as_user(2);
select is(public.set_member_consent(pg_temp.key(50),false,'membership-test-1')->>'outcome','saved','ben withdraws consent');
select is(concat_ws('/',pg_temp.seen(1,1),pg_temp.names(member_internal.item_photos(null,'club',pg_temp.key(1))),pg_temp.seen(2,1),pg_temp.all_of(1)),'3/3/3 21 22 23/3 21 22 23','hidden from others, not from ben or from the copy in a report');
select is(pg_temp.save(1,1,array[3],array[3])||' '||pg_temp.all_of(1),'saved 3 21 22 23','ana''s next save keeps them');
select pg_temp.add(1,n) from generate_series(31,38) n;
select is(pg_temp.save(1,8,array[24,3,31,32,33,34,35,36,37,38],array[24])||' '||pg_temp.all_of(8),'MEDIA_ITEM_FULL 24 43','a photo that is listed never makes room, also when consent was withdrawn since');
select is(pg_temp.save(1,1,array[3,31,32,33,34,35,36,37],array[3])||' '||pg_temp.all_of(1),'saved 3 31 32 33 34 35 36 37 21 22','when there is no room, the last of them goes');
select is(pg_temp.save(2,1,array[3,31,32,33,34,35,36,27],array[3,31,32,33,34,35,36])||' '||pg_temp.all_of(1),'MEDIA_ITEM_FULL 3 31 32 33 34 35 36 37 21 22','ben sees his own, so they make no room when he saves');
select is(pg_temp.save(1,8,array[3,31,32,33,34,35,36,37,38],'{}')||' '||pg_temp.all_of(8),'saved 3 31 32 33 34 35 36 37 38 43','a photo of cleo''s that ana was not shown stays, one that is hidden makes room');
select is(pg_temp.remove(2,58,pg_temp.photo(27))->>'replayed','false','ben still deletes a photo of his');
select member_internal.detach_media('club',pg_temp.key(10));
select is(pg_temp.all_of(10),'none','an item that goes lets go of hidden photos too');
select is(pg_temp.save(1,1,array[3,31,32,33,34,35,36,37,38],array[3,31,32,33,34,35,36])||' '||pg_temp.all_of(1),'saved 3 31 32 33 34 35 36 37 38 21','and the next one');
select is(pg_temp.save(1,1,array[3],array[3,31,32,33,34,35,36,37,38])||' '||pg_temp.all_of(1),'saved 3 21','ana can''t take off what she doesn''t see');
select pg_temp.as_user(2);
select public.close_membership(pg_temp.key(51));
select is(pg_temp.join_as(3,52,'cleo'),'already_joined','cleo is still here');
select is(pg_temp.gone() like '%21%',true,'the account of ben goes, and so do his photos');
select is(pg_temp.all_of(1),'3','from every item');

-- An account that stays keeps its photos, and a no is a no until a new yes, under any profile.
select pg_temp.add(3,41);
select is(pg_temp.save(3,4,array[41],'{}')||' '||pg_temp.seen(1,4),'saved 41','a photo of cleo''s');
select pg_temp.as_user(3);
select public.set_member_consent(pg_temp.key(53),false,'membership-test-1');
select public.close_membership(pg_temp.key(54));
select is(pg_temp.seen(1,4)||' '||pg_temp.all_of(4),'none 41','withdrawn, then closed: still hidden, still there');
select throws_ok($$select pg_temp.start(3,55,42)$$,'42501','PEOPLE_NOT_JOINED','no upload without a profile');
select is(pg_temp.start(3,141,41)->>'state','stored','but the key of the first upload still answers');
select is(pg_temp.join_as(3,56,'cleo_two')||' '||pg_temp.seen(1,4),'joined 41','the yes of joining again shows it');
select pg_temp.as_user(3);
select public.close_membership(pg_temp.key(57));
select is(pg_temp.seen(1,4),'41','closing alone hides nothing here');

-- Deleting: the owner only, from every item at once, also without a profile.
select throws_ok(format('select pg_temp.remove(%s,60,pg_temp.photo(41))',i),'42501',e,'not theirs: '||i) from (values(1,'MEDIA_NOT_FOUND'),(4,'MEDIA_NOT_FOUND'),(5,'SETUP_ACTOR_DISABLED')) v(i,e);
select throws_ok(format('select public.delete_media(pg_temp.key(60),%L)',c),'22023','MEDIA_REQUEST_INVALID','not a delete: '||c) from unnest(array['{"kind":"delete"}','{"kind":"delete","mediaId":"x"}','{"kind":"upload","mediaId":"f2052000-0000-4000-8000-000000000001"}']) c;
create temporary table s_deleted as select pg_temp.remove(3,61,pg_temp.photo(41)) j;
select is((select j-'deletedAt' from s_deleted),jsonb_build_object('version',1,'operationKey',pg_temp.key(61),'command',jsonb_build_object('kind','delete','mediaId',pg_temp.photo(41)),'replayed',false),'cleo deletes it without a profile');
select is((select j->>'deletedAt'=member_internal.moment((select deleted_at from public.member_media where media_id=pg_temp.photo(41))) from s_deleted),true,'at the time that is kept');
select is(pg_temp.remove(3,61,pg_temp.photo(41)),(select j||'{"replayed":true}' from s_deleted),'the same key gives the first answer again');
select throws_ok($$select pg_temp.remove(3,62,pg_temp.photo(41))$$,'42501','MEDIA_NOT_FOUND','another key finds nothing');
select is(pg_temp.all_of(4),'none','and it is off the item');
select is(pg_temp.remove(1,63,pg_temp.photo(12))->>'replayed','false','ana deletes a photo that nothing used');
select throws_ok($$select pg_temp.start(1,112,12)$$,'42501','MEDIA_NOT_FOUND','its upload is answered: not there any more');
insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
 select 'club',pg_temp.key(1),1,'suspend','spam','Suspended',1,p.actor_id,p.member_id,pg_temp.actor(1) from public.member_profiles p where p.actor_id=pg_temp.actor(3) limit 1;
select throws_ok($$select pg_temp.start(1,67,53)$$,'42501','SAFETY_SUSPENDED','suspended: no upload');
select is(pg_temp.remove(1,68,pg_temp.photo(38))->>'replayed','false','but a deletion');
insert into public.moderation_actions(kind,item_id,number,action,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
 select 'club',pg_temp.key(1),2,'lift','Lifted',1,p.actor_id,p.member_id,pg_temp.actor(1) from public.member_profiles p where p.actor_id=pg_temp.actor(3) limit 1;
delete from public.member_media where media_id=pg_temp.photo(11);
select throws_ok($$select pg_temp.start(1,111,11)$$,'42501','MEDIA_NOT_FOUND','nor does its key start anything once its row is gone');
-- An unfinished upload that was deleted can start again with the same key.
select pg_temp.start(1,64,51);
select member_internal.drop_media(array[(select media_id from public.member_media where operation_key=pg_temp.key(64))]);
select is(pg_temp.start(1,64,51)->>'state','started','the same key starts again');
select is((select count(*)::integer from public.member_media where operation_key=pg_temp.key(64)),2,'with a new photo');
select throws_ok(format('select public.finish_media_upload(%L,pg_temp.stored(1))',(select media_id from public.member_media where operation_key=pg_temp.key(64) and deleted_at is not null)),'42501','MEDIA_NOT_FOUND','the first one can''t be finished');

-- Cleo starts one, leaves, joins again and sends the same request: it is still the same photo.
select is(pg_temp.join_as(3,70,'cleo_three'),'joined','cleo is back');
select pg_temp.start(3,144,44);
select public.close_membership(pg_temp.key(71));
select is(pg_temp.remove(3,61,pg_temp.photo(41)),(select j||'{"replayed":true}' from s_deleted),'the key of a deletion outlives a profile');
select is(pg_temp.join_as(3,72,'cleo_four'),'joined','and again');
select pg_temp.add(3,44);
select is((select count(*)::integer from public.member_media where operation_key=pg_temp.key(144)),1,'one photo for one key, whatever happened to the profile');
create temporary table s_same as select pg_temp.start(3,64,51) j;
select member_internal.drop_media(array(select media_id from public.member_media where operation_key=pg_temp.key(64) and owner_actor_id=pg_temp.actor(1)));
select is(pg_temp.start(3,64,51),(select j from s_same),'the same key of somebody else keeps its answer');

-- Whoever reads the state of a photo holds it, so it can't be used and deleted at once. These calls leave the row as it is, so
-- the lock is the only trace.
create extension if not exists pgrowlocks with schema extensions;
create function pg_temp.holds(p uuid) returns boolean language sql as $$
 select exists(select 1 from extensions.pgrowlocks('public.member_media') l join public.member_media m on m.ctid=l.locked_row where m.media_id=p and 'For Update'=any(l.modes)) $$;
insert into public.member_media(media_id,owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version,stored_at,sha256,stored_bytes,width,height,used_at)
 select pg_temp.key(500+n),pg_temp.actor(1),pg_temp.key(500+n),repeat('a',64),9,'took_it','media-rights-test-1',now(),repeat('b',64),8,640,480,now() from generate_series(1,4) n;
insert into public.member_media_uses(kind,item_id,media_id,position) values('club',pg_temp.key(21),pg_temp.key(501),1),('club',pg_temp.key(22),pg_temp.key(502),1),('club',pg_temp.key(23),pg_temp.key(502),1);
select is((select count(*)::integer from generate_series(501,504) n where pg_temp.holds(pg_temp.key(n))),0,'nobody holds these four');
select member_internal.attach_media(pg_temp.actor(1),'club',pg_temp.key(21),'{"photos":[],"shown":[]}');
select is(pg_temp.holds(pg_temp.key(501)),true,'saving an item holds the photos on it, also one that was not shown');
select member_internal.attach_media(pg_temp.actor(1),'club',pg_temp.key(24),jsonb_build_object('shown','[]'::jsonb,'photos',jsonb_build_array(jsonb_build_object('mediaId',pg_temp.key(504),'description',null))));
select is(pg_temp.holds(pg_temp.key(504)),true,'and the photos that are new to it');
select throws_ok(format('select member_internal.attach_media(pg_temp.actor(2),%L,pg_temp.key(25),jsonb_build_object(%L,%L::jsonb,%L,jsonb_build_array(jsonb_build_object(%L,pg_temp.key(503),%L,null))))',
 'club','shown','[]','photos','mediaId','description'),'42501','MEDIA_NOT_FOUND','ben names a photo of ana''s');
select is(pg_temp.holds(pg_temp.key(503)),false,'and never holds it, so no wait tells him that it exists');
select pg_temp.as_user(2);
set local track_functions='all';
create temporary table s_calls as select coalesce(pg_stat_get_xact_function_calls('setup_internal.require_session()'::regprocedure),0) n;
select is(member_internal.own_actor(),pg_temp.actor(2),'ben''s own actor');
select is(pg_stat_get_xact_function_calls('setup_internal.require_session()'::regprocedure)-(select n from s_calls),1::bigint,'the session is checked once, not once for every account');
reset track_functions;
select member_internal.detach_media('club',pg_temp.key(24));
select member_internal.detach_media('club',pg_temp.key(22));
select is(pg_temp.holds(pg_temp.key(502)),true,'deleting an item holds them too');
select public.finish_media_upload(pg_temp.key(503),pg_temp.stored(1));
select is(pg_temp.holds(pg_temp.key(503)),true,'and so does finishing an upload');
select is((select array_agg(p.proname order by p.proname) from pg_proc p where p.oid in ('public.start_media_upload(uuid,jsonb)'::regprocedure,'public.delete_media(uuid,jsonb)'::regprocedure,'member_internal.remove_member_media(uuid)'::regprocedure)
 and p.prosrc ~ 'public[.]member_media .* for update;'),array['delete_media','remove_member_media','start_media_upload']::name[],'starting again, deleting and leaving hold them too');
select is((select count(*)::integer from pg_proc p where p.oid in ('public.start_media_upload(uuid,jsonb)'::regprocedure,'public.delete_media(uuid,jsonb)'::regprocedure)
 and p.prosrc ~ 'perform member_internal[.]lock_account[(][)];\s+perform 1 from public[.]actors [^;]* for share;\s+a:=member_internal[.]own_actor[(][)].*perform setup_internal[.]caller_actor[(]false[)]'),2,'and both commands hold the account first');
select is((select count(*)::integer from pg_proc p where p.oid in ('member_internal.attach_media(uuid,text,uuid,jsonb)'::regprocedure,'member_internal.detach_media(text,uuid)'::regprocedure,'member_internal.remove_member_media(uuid)'::regprocedure)
 and p.prosrc ~ 'order by m[.]media_id for update;'),3,'several photos are locked in order of id');
select is((select p.prosrc like '%(m.stored_at is not null and m.deleted_at is not null)%' from pg_proc p where p.oid='public.start_media_upload(uuid,jsonb)'::regprocedure),true,'an unfinished photo that went while its key waited starts again');
select throws_ok(format('update public.member_media set %s where operation_key=pg_temp.key(64) and stored_at is null',c),'23514',null,'an unfinished photo has no '||c) from unnest(array['used_at=now()','stored_at=now()','width=5']) c;
select has_index('public','member_media','member_media_owner_idx','one''s own photos have an index');
select has_index('public','member_media_uses','member_media_uses_media_idx','and so do the uses of a photo');

-- An item that is deleted lets go of everything, and an account that goes takes started uploads along.
select is(pg_temp.save(1,5,array[2],'{}')||' '||pg_temp.all_of(5),'saved 2','photo 2 is on two items');
select member_internal.detach_media('club',pg_temp.key(2));
select is(pg_temp.all_of(2)||' '||pg_temp.all_of(5),'none 2','one of them is deleted');
select member_internal.detach_media('club',pg_temp.key(5));
select is((select deleted_at is not null from public.member_media where media_id=pg_temp.photo(2)),true,'and then the other: the photo goes');
update public.write_allowances set hourly=(select count(*) from member_internal.allowance_uses where action='upload' and actor_id=pg_temp.actor(1)) where action='upload';
select throws_ok($$select pg_temp.start(1,65,52)$$,'54000','SAFETY_SLOW_DOWN','the hourly allowance');
select pg_temp.as_user(1);
select public.close_membership(pg_temp.key(66));
select is((select count(*)::integer from public.member_media where owner_actor_id=pg_temp.actor(1) and deleted_at is null),0,'nothing of ana''s is left');
-- So does one that is deleted by an administrator, whether its row is kept or not.
insert into member_internal.accounts(account_id) values(pg_temp.account(6));
insert into auth.users(id,aud,role,email,created_at,updated_at) values(pg_temp.account(6),'authenticated','authenticated','member-205-6@example.test',now(),now());
select is(pg_temp.join_as(6,80,'eva'),'joined','eva joins');
select pg_temp.add(6,n) from generate_series(61,62) n;
select is(pg_temp.save(6,6,array[61],'{}'),'saved','and uses one of her two photos');
update auth.users set deleted_at=now() where id=pg_temp.account(6);
create temporary table s_cleo as select pg_temp.actor(3) id;
select pg_temp.as_user(3);
select public.close_membership(pg_temp.key(82));
select is(exists(select 1 from public.member_media m join s_cleo c on c.id=m.owner_actor_id where m.deleted_at is null),true,'cleo closes her profile, and her account and photos stay');
delete from auth.users where id=pg_temp.account(3);
select is((select array_agg(concat_ws(' ',o.who,o.id is not null,exists(select 1 from public.member_media m where m.owner_actor_id=o.id),(select count(*) from public.member_media m where m.owner_actor_id=o.id and m.deleted_at is null)) order by o.who)
 from (select 'eva' who,pg_temp.actor(6) id union all select 'cleo',c.id from s_cleo c) o),array['cleo t t 0','eva t t 0'],'nothing of eva''s or cleo''s is left');
select is((select count(*)::integer from public.member_media_uses u join public.member_media m on m.media_id=u.media_id join s_cleo c on m.owner_actor_id in (c.id,pg_temp.actor(6))),0,'nor on any item');
-- Dov joins, adds a photo and deletes it, so an answer of each kind is there when the down file runs.
select is(pg_temp.join_as(4,90,'dov'),'joined','dov joins');
select pg_temp.add(4,71);
select is(pg_temp.remove(4,91,pg_temp.photo(71))->>'replayed','false','and deletes his one photo');
-- Going down stops while any of this is there. Word for word the check of the down file.
select throws_ok($down$do $$begin
 perform 1 from storage.buckets b where b.id='member-media' for update nowait;
 if exists(select 1 from public.member_media) or exists(select 1 from storage.objects where bucket_id='member-media') then
  raise exception using errcode='55000',message='MEMBER_MEDIA_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','MEMBER_MEDIA_DOWN_REQUIRES_NO_ROWS','the down file refuses');
-- The down file deletes the answers that these commands stored.
reset role;
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('upload_media','delete_media')),2,'an answer of each kind is there');
delete from member_internal.requests where kind in ('upload_media','delete_media');
select is((select array_agg(distinct r.kind order by r.kind) from member_internal.requests r join public.actors a on a.id=r.actor_id where a.auth_user_id::text like 'f2051000-%'),array['delete_account','join'],'after the down file only older commands have answers');
select * from finish();
