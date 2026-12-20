begin;

create function public.spending_by_category(p_start date, p_end date)
returns table(category text, amount_paise bigint, split_paise bigint)
language sql stable security invoker set search_path='' as $$
  with spending as (
    select p.category, p.amount_paise, false shared from public.personal_expenses p
    where p.owner_id=(select auth.uid()) and p.spent_on between p_start and p_end
    union all
    select n.category, s.amount_paise, true from public.group_members m
    join public.expense_shares s on (s.group_id,s.member_id)=(m.group_id,m.id)
    join public.expenses e on (e.group_id,e.id)=(s.group_id,s.expense_id)
    left join public.shared_expense_notes n on (n.group_id,n.expense_id,n.owner_id)=(e.group_id,e.id,m.user_id)
    where m.user_id=(select auth.uid()) and e.spent_on between p_start and p_end and s.amount_paise>0
    union all
    select 'loan_charges', l.charges_paise, false from public.loan_installments l
    where l.owner_id=(select auth.uid()) and l.paid_on between p_start and p_end and l.charges_paise>0
  )
  select s.category,sum(s.amount_paise)::bigint,
    coalesce(sum(s.amount_paise) filter (where shared),0)::bigint from spending s group by s.category
$$;
revoke all on function public.spending_by_category(date,date) from public,anon;
grant execute on function public.spending_by_category(date,date) to authenticated;

create table split_dog_private.converted_purchases (
  history_id bigint primary key references public.split_history(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  original jsonb not null
);
alter table split_dog_private.converted_purchases enable row level security;
revoke all on split_dog_private.converted_purchases from public,anon,authenticated;

create function public.convert_personal_expense(p_id uuid,p_version timestamptz,p_split jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  src public.personal_expenses;
  gid uuid := (p_split->>'group_id')::uuid;
  eid uuid := gen_random_uuid();
  payer uuid := (p_split->>'payer_id')::uuid;
  account uuid := (p_split->>'account_id')::uuid;
  hid bigint;
begin
  delete from public.personal_expenses where id=p_id and owner_id=auth.uid()
    and updated_at=p_version returning * into src;
  if not found then raise exception 'Purchase changed. Refresh and try again.'; end if;
  if gid is null then
    gid := gen_random_uuid();
    perform public.create_quick_split(gid,eid,(p_split->>'self')::uuid,p_split->'members',payer,
      p_split->>'description',(p_split->>'amount')::bigint,p_split->>'method',
      (p_split->>'day')::date,p_split->'shares');
  else
    perform public.save_group_expense(gid,eid,payer,p_split->>'description',
      (p_split->>'amount')::bigint,p_split->>'method',(p_split->>'day')::date,p_split->'shares');
  end if;
  update public.split_history set action='converted'
    where group_id=gid and expense_id=eid and action='added' returning id into strict hid;
  insert into split_dog_private.converted_purchases values(hid,src.owner_id,to_jsonb(src));
  if coalesce(p_split->>'category',p_split->>'paymentMedium',p_split->>'mood') is not null then
    insert into public.shared_expense_notes(owner_id,group_id,expense_id,category,payment_medium,mood)
    values(src.owner_id,gid,eid,p_split->>'category',p_split->>'paymentMedium',p_split->>'mood');
  end if;
  if account is not null then
    if not exists (select 1 from public.group_members where group_id=gid and id=payer and user_id=src.owner_id)
      then raise exception 'Only the payer can link an account.'; end if;
    insert into public.split_funding(owner_id,group_id,expense_id,account_id) values(src.owner_id,gid,eid,account);
  end if;
end;
$$;
revoke all on function public.convert_personal_expense(uuid,timestamptz,jsonb) from public,anon;
grant execute on function public.convert_personal_expense(uuid,timestamptz,jsonb) to authenticated;

CREATE OR REPLACE FUNCTION public.undo_split_history(p_history bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  h public.split_history;
  current_bill public.expenses;
  prior jsonb;
  payer uuid;
  allocation jsonb;
  method text;
  saved public.personal_expenses;
begin
  select * into h from public.split_history
    where id=p_history and group_id in (select split_dog_private.my_group_ids())
    for update;
  if not found then raise exception 'History unavailable.'; end if;

  select * into current_bill from public.expenses
    where group_id=h.group_id and id=h.expense_id for update;
  if exists (select 1 from public.split_history
             where group_id=h.group_id and expense_id=h.expense_id and id>h.id)
     or (current_bill.id is null) <> (h.action='deleted') then
    raise exception 'This expense changed. Open the most recent history entry.';
  end if;

  if h.action='converted' then
    select r.* into saved from split_dog_private.converted_purchases c
      cross join lateral jsonb_populate_record(null::public.personal_expenses,c.original) r
      where c.history_id=h.id and c.owner_id=auth.uid();
    if not found then raise exception 'Only the original owner can undo a conversion.'; end if;
    perform public.delete_group_expense(h.group_id,h.expense_id,current_bill.updated_at);
    insert into public.personal_expenses(id,owner_id,description,amount_paise,spent_on,created_at,
      category,payment_medium,mood,account_id)
    values(saved.id,saved.owner_id,saved.description,saved.amount_paise,saved.spent_on,saved.created_at,
      saved.category,saved.payment_medium,saved.mood,saved.account_id);
    update public.split_history set action='restored'
      where group_id=h.group_id and expense_id=h.expense_id and id>h.id and action='deleted';
    delete from split_dog_private.converted_purchases where history_id=h.id;
    return;
  end if;
  if h.action='added' then
    perform public.delete_group_expense(h.group_id,h.expense_id,current_bill.updated_at);
    return;
  end if;
  prior := h.previous;
  if prior is null or h.action not in ('edited','deleted') then
    raise exception 'This change has no saved expense to restore.';
  end if;

  -- A scalar lookup deliberately rejects duplicate legacy display names.
  payer := coalesce((prior->>'payer_id')::uuid,
    (select id from public.group_members where group_id=h.group_id and display_name=prior->>'payer'));
  select jsonb_agg(jsonb_build_object(
    'member_id',coalesce((s->>'member_id')::uuid,
      (select id from public.group_members where group_id=h.group_id and display_name=s->>'name')),
    'amount_paise',s->'amount','percentage_basis_points',s->'percentage_basis_points'))
    into allocation from jsonb_array_elements(prior->'shares') s;
  if payer is null or allocation is null or exists (
      select 1 from jsonb_array_elements(allocation) x where x->>'member_id' is null
  ) then raise exception 'Could not identify the original participants.'; end if;
  method := prior->>'method';
  if method='percent' and prior->'shares'->0->>'percentage_basis_points' is null then
    method := 'exact';
  end if;
  perform public.save_group_expense(h.group_id,h.expense_id,payer,prior->>'description',
    (prior->>'amount')::bigint,method,(prior->>'day')::date,allocation,current_bill.updated_at);
  -- The normal write triggers record the reversal. Reject a concurrent insert retry.
  if not exists (select 1 from public.split_history where group_id=h.group_id
      and expense_id=h.expense_id and id>h.id and xmin=pg_current_xact_id()::xid) then
    raise exception 'Expense changed. Reload history.';
  end if;
end;
$function$;
commit;
