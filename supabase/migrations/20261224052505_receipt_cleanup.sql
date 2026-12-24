begin;
-- Cascades immediately revoke access. Only the Storage API may physically
-- delete a stored file. Retry failed requests on the next scheduled sweep.
create table split_dog_private.receipt_garbage (
  object_key text primary key,
  deleted_at timestamptz not null default now()
);
create table split_dog_private.receipt_dispatch (
  token uuid primary key,
  expires_at timestamptz not null
);
revoke all on split_dog_private.receipt_garbage,split_dog_private.receipt_dispatch from public,anon,authenticated;
alter table split_dog_private.receipt_garbage enable row level security;
alter table split_dog_private.receipt_dispatch enable row level security;

create function split_dog_private.enqueue_receipt_delete() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into split_dog_private.receipt_garbage(object_key) values(old.object_key);
  return old;
end $$;
revoke all on function split_dog_private.enqueue_receipt_delete() from public,anon,authenticated;
create trigger remove_receipt after delete on public.spend_photos
  for each row execute function split_dog_private.enqueue_receipt_delete();

create function split_dog_private.receipt_cleanup_batch(p_ticket uuid) returns text[]
language plpgsql security definer set search_path='' as $$
begin
  delete from split_dog_private.receipt_dispatch where token=p_ticket and expires_at>now();
  if not found then raise exception 'Invalid receipt ticket'; end if;
  return array(select g.object_key from split_dog_private.receipt_garbage g
    where not exists (select 1 from public.spend_photos p where p.object_key=g.object_key)
    order by g.deleted_at limit 100);
end $$;
create function split_dog_private.receipt_cleanup_ack(p_keys text[]) returns void
language sql security definer set search_path='' as $$
  delete from split_dog_private.receipt_garbage g where g.object_key=any(p_keys)
    and not exists (select 1 from storage.objects o where o.bucket_id='expense-photos'
      and o.name in (g.object_key||'/thumb.jpg',g.object_key||'/full.jpg'));
$$;
grant usage on schema split_dog_private to service_role;
revoke all on function split_dog_private.receipt_cleanup_batch(uuid),split_dog_private.receipt_cleanup_ack(text[]) from public,anon,authenticated;
grant execute on function split_dog_private.receipt_cleanup_batch(uuid),split_dog_private.receipt_cleanup_ack(text[]) to service_role;
create function public.receipt_cleanup_batch(p_ticket uuid) returns text[]
language sql security invoker set search_path='' as $$ select split_dog_private.receipt_cleanup_batch(p_ticket) $$;
create function public.receipt_cleanup_ack(p_keys text[]) returns void
language sql security invoker set search_path='' as $$ select split_dog_private.receipt_cleanup_ack(p_keys) $$;
revoke all on function public.receipt_cleanup_batch(uuid),public.receipt_cleanup_ack(text[]) from public,anon,authenticated;
grant execute on function public.receipt_cleanup_batch(uuid),public.receipt_cleanup_ack(text[]) to service_role;
commit;
