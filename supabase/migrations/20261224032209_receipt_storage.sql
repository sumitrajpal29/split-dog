begin;

-- Freeze inline writes while any existing photos are copied and verified
-- by the one-time worker. Their original bytes stay readable until cutover.
lock table public.spend_photos in access exclusive mode;
revoke insert(owner_id,group_id,expense_id,jpeg), update(jpeg)
  on public.spend_photos from authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('expense-photos','expense-photos',false,450000,array['image/jpeg']);

revoke execute on function public.save_spend_photo(uuid,text,text,boolean) from authenticated;
alter table public.spend_photos
  alter column jpeg drop not null,
  add column object_key text not null default gen_random_uuid()::text primary key,
  add column created_at timestamptz not null default now(),
  add column ready_at timestamptz,
  add column full_bytes integer,
  add column thumb_bytes integer;
create index spend_photos_unfinished on public.spend_photos(created_at) where ready_at is null;

-- No client-supplied paths or upload status. The existing spend_photos policies
-- enforce ownership and current participant access, including after split edits.
revoke all on public.spend_photos from public,anon,authenticated;
grant select,update(ready_at,full_bytes,thumb_bytes) on public.spend_photos to service_role;
grant select, insert(group_id,expense_id) on public.spend_photos to authenticated;
create function public.reserve_spend_photo(p_group uuid, p_expense text, p_import boolean default false)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  eid uuid := case when p_import and p_group is not null then md5(p_expense)::uuid else p_expense::uuid end;
  result jsonb;
begin
  if (p_group is null and not exists(select 1 from public.personal_expenses where id=eid and owner_id=auth.uid()))
    or (p_group is not null and not exists(select 1 from public.expenses where group_id=p_group and id=eid))
  then raise exception 'Expense unavailable' using errcode='23503'; end if;
  insert into public.spend_photos(group_id,expense_id) values(p_group,eid) on conflict do nothing;
  select jsonb_build_object('key',p.object_key,'ready',p.ready_at is not null) into result
  from public.spend_photos p where p.owner_id=auth.uid() and p.expense_id=eid
    and p.group_id is not distinct from p_group;
  if result is null then raise exception 'Photo unavailable'; end if;
  return result;
end $$;

create policy receipt_insert on storage.objects for insert to authenticated with check (
  bucket_id='expense-photos' and exists (
    select 1 from public.spend_photos p where p.object_key=split_part(name,'/',1)
      and name in (p.object_key||'/full.jpg',p.object_key||'/thumb.jpg')
      and p.owner_id=(select auth.uid()) and p.ready_at is null
  )
);
create policy receipt_read on storage.objects for select to authenticated using (
  bucket_id='expense-photos' and exists (
    select 1 from public.spend_photos p where p.object_key=split_part(name,'/',1)
      and name in (p.object_key||'/full.jpg',p.object_key||'/thumb.jpg')
      and (p.ready_at is not null or p.owner_id=(select auth.uid()))
  )
);

-- Publish only after both immutable files exist. Only this narrowly scoped
-- function can write sizes and readiness. Lock the reservation against expiry.
create function split_dog_private.finish_spend_photo(p_key text) returns void
language plpgsql security definer set search_path='' as $$
declare
  receipt public.spend_photos;
  original_size integer;
  preview_size integer;
begin
  select * into receipt from public.spend_photos
    where object_key=p_key and owner_id=auth.uid() for update;
  if not found then raise exception 'Photo unavailable'; end if;
  if receipt.ready_at is not null then return; end if;
  select (metadata->>'size')::integer into original_size from storage.objects
    where bucket_id='expense-photos' and name=p_key||'/full.jpg';
  select (metadata->>'size')::integer into preview_size from storage.objects
    where bucket_id='expense-photos' and name=p_key||'/thumb.jpg';
  if coalesce(original_size,0) <= 0 or coalesce(preview_size,0) <= 0 then
    raise exception 'Incomplete photo';
  end if;
  if original_size > 450000 or preview_size > 30000 then
    raise exception 'Photo exceeds size limit';
  end if;
  update public.spend_photos set ready_at=now(),full_bytes=original_size,thumb_bytes=preview_size
    where object_key=p_key;
  -- The expense may have already reached other devices before its image.
  perform realtime.send('{}'::jsonb, 'ledger_changed',
    case when receipt.group_id is null then 'split-dog:personal:' || receipt.owner_id::text
      else 'split-dog:group:' || receipt.group_id::text end, true);
end $$;
create function public.finish_spend_photo(p_key text) returns void
language sql security invoker set search_path='' as $$
  select split_dog_private.finish_spend_photo(p_key);
$$;
revoke all on function split_dog_private.finish_spend_photo(text) from public,anon;
grant execute on function split_dog_private.finish_spend_photo(text) to authenticated;
revoke all on function public.reserve_spend_photo(uuid,text,boolean),public.finish_spend_photo(text) from public,anon;
grant execute on function public.reserve_spend_photo(uuid,text,boolean),public.finish_spend_photo(text) to authenticated;
commit;
