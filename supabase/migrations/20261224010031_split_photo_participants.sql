begin;

-- A split gets one bill photo. Only the original uploader can change it.
create unique index spend_photos_one_per_split on public.spend_photos(group_id,expense_id)
  where group_id is not null;
drop index public.spend_photos_split;

-- Re-evaluate participation on every read, including after a bill is edited.
-- Membership in the group alone does not confer access to another user's photo.
create policy spend_photos_participants on public.spend_photos for select to authenticated
using (group_id is not null and exists (
  select 1 from public.group_members me
  join public.expenses e on e.group_id = me.group_id
  where me.user_id = (select auth.uid())
    and e.group_id = spend_photos.group_id and e.id = spend_photos.expense_id
    and (e.payer_id = me.id or exists (
      select 1 from public.expense_shares s
      where s.group_id = e.group_id and s.expense_id = e.id and s.member_id = me.id
    ))
));
commit;
