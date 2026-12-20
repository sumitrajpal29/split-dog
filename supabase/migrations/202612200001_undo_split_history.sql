begin;

create index split_history_expense_idx on public.split_history(group_id, expense_id, id desc);

-- Keep labels for display and immutable member IDs for restoration. Never log private notes.
create or replace function split_dog_private.expense_snapshot(e public.expenses)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('description',e.description,'amount',e.amount_paise,
    'day',e.spent_on,'method',e.split_method,'payer',m.display_name,'payer_id',m.id,
    'shares',(select jsonb_agg(jsonb_build_object('name',p.display_name,'amount',s.amount_paise,
      'member_id',p.id,'percentage_basis_points',s.percentage_basis_points) order by p.id)
      from public.expense_shares s join public.group_members p on p.group_id=s.group_id and p.id=s.member_id
      where s.group_id=e.group_id and s.expense_id=e.id))
  from public.group_members m where m.group_id=e.group_id and m.id=e.payer_id
$$;

create function public.undo_split_history(p_history bigint)
returns void language plpgsql security definer set search_path='' as $$
declare
  h public.split_history;
  current_bill public.expenses;
  prior jsonb;
  payer uuid;
  allocation jsonb;
  method text;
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
$$;
revoke all on function public.undo_split_history(bigint) from public, anon;
grant execute on function public.undo_split_history(bigint) to authenticated;
commit;
