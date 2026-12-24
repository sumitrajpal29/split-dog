begin;
-- Retire inline storage only for receipts copied and verified in Storage.
-- Leave the legacy field empty for compatibility with older readers.
update public.spend_photos p set jpeg = null
where p.jpeg is not null and p.ready_at is not null
  and p.full_bytes = octet_length(decode(p.jpeg,'base64'))
  and p.thumb_bytes between 1 and 30000
  and exists (select 1 from storage.objects o where o.bucket_id='expense-photos'
    and o.name=p.object_key||'/full.jpg' and (o.metadata->>'size')::integer=p.full_bytes)
  and exists (select 1 from storage.objects o where o.bucket_id='expense-photos'
    and o.name=p.object_key||'/thumb.jpg' and (o.metadata->>'size')::integer=p.thumb_bytes);

-- If any inline image remains, stop and roll back the entire cutover.
alter table public.spend_photos add constraint spend_photos_storage_only check (jpeg is null);
commit;
