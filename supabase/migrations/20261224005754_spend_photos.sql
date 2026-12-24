begin;

-- One compressed JPEG per owner and expense. Never join the image into the
-- ledger, realtime payloads or shared history. Fetch only on opening a spend.
create table public.spend_photos (
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  group_id uuid,
  expense_id uuid not null,
  personal_id uuid generated always as
    (case when group_id is null then expense_id end) stored
    references public.personal_expenses(id) on delete cascade,
  jpeg text not null check (
    octet_length(jpeg) between 8 and 600000 and left(jpeg,4) = '/9j/'
    and encode(decode(jpeg, 'base64'), 'hex') like '%ffd9'
  ),
  foreign key (group_id, expense_id) references public.expenses(group_id,id) on delete cascade,
  unique nulls not distinct (owner_id,group_id,expense_id)
);
create index spend_photos_personal on public.spend_photos(personal_id) where personal_id is not null;
create index spend_photos_split on public.spend_photos(group_id,expense_id) where group_id is not null;
alter table public.spend_photos enable row level security;
revoke all on public.spend_photos from public, anon, authenticated;
grant select, delete on public.spend_photos to authenticated;
grant insert (owner_id,group_id,expense_id,jpeg), update (jpeg) on public.spend_photos to authenticated;

create policy spend_photos_private on public.spend_photos for all to authenticated
using (owner_id = (select auth.uid()) and
  (group_id is null or group_id in (select split_dog_private.my_group_ids())))
with check (owner_id = (select auth.uid()) and (
  (group_id is null and exists (select 1 from public.personal_expenses p
    where p.id = expense_id and p.owner_id = (select auth.uid())))
  or group_id in (select split_dog_private.my_group_ids())
));

-- Match save_split_ledger's guest expense ID mapping when importing a group.
create function public.save_spend_photo(p_group uuid, p_expense text, p_jpeg text, p_import boolean default false)
returns void language sql security invoker set search_path = '' as $$
  insert into public.spend_photos (group_id,expense_id,jpeg)
  values (p_group, case when p_import and p_group is not null then md5(p_expense)::uuid else p_expense::uuid end, p_jpeg)
  on conflict (owner_id,group_id,expense_id) do update set jpeg = excluded.jpeg;
$$;
revoke all on function public.save_spend_photo(uuid,text,text,boolean) from public,anon;
grant execute on function public.save_spend_photo(uuid,text,text,boolean) to authenticated;
commit;
