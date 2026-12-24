-- Run once after receipt_cutover. Substitute this project's API URL.
select cron.schedule('split-dog-receipt-cleanup','*/5 * * * *',$job$
  delete from public.spend_photos where ready_at is null and created_at < now()-interval '24 hours';
  delete from split_dog_private.receipt_dispatch where expires_at < now();
  with issued as (
    insert into split_dog_private.receipt_dispatch(token,expires_at)
    select gen_random_uuid(),now()+interval '2 minutes'
    where exists (select 1 from split_dog_private.receipt_garbage)
    returning token
  )
  select net.http_post(url:='https://YOUR_PROJECT_REF.supabase.co/functions/v1/receipt-cleanup',
    headers:=jsonb_build_object('Content-Type','application/json','x-receipt-ticket',token),
    body:='{}'::jsonb,timeout_milliseconds:=30000) from issued;
$job$);
