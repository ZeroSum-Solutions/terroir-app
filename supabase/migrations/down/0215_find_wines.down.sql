-- Down 0215: 0214 as it was. It loses nothing that somebody wrote: the words of a page are made again from the page.
-- It stops while somebody started to read a label in the last hour, because that is then in use.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.wine_pages in access exclusive mode;
lock table public.wine_page_editions,public.write_allowances,member_internal.allowance_uses,member_internal.wine_words,member_internal.wine_word_gaps,member_internal.wine_page_words in access exclusive mode nowait;
do $$begin
 if exists(select 1 from member_internal.allowance_uses where action='read_label' and used_at>current_timestamp-interval '1 hour') then
  raise exception using errcode='55000',message='FIND_WINES_DOWN_REQUIRES_NO_READING';end if;
end $$;
drop function public.start_label_reading(),public.public_wine_choices(text),public.public_find_wines(jsonb),member_internal.fit_wines(text),member_internal.wine_listed(uuid,uuid);
-- Its trigger on the pages goes with it.
drop function member_internal.wine_page_changed() cascade;
drop function member_internal.index_wine_page(public.wine_pages);
drop table member_internal.wine_page_words,member_internal.wine_word_gaps,member_internal.wine_words;
drop function member_internal.word_gaps(text);
drop index public.wine_page_editions_year_idx;
drop index public.wine_pages_plain_idx;
alter table public.wine_pages drop column producer_plain,drop column name_plain,drop column country_plain,drop column region_plain,drop column grapes_plain;
drop function member_internal.one_letter_slip(text,text),member_internal.plain_list(text[]),member_internal.plain_name(text),member_internal.plain_text(text),
 member_internal.find_words(text,boolean),member_internal.fold_text(text);
delete from public.write_allowances where action='read_label';
notify pgrst,'reload schema';
