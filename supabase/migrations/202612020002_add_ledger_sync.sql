begin;

create function public.save_group_expense(
  p_group_id uuid, p_id uuid, p_payer_id uuid, p_description text,
  p_amount_paise bigint, p_split_method text, p_spent_on date,
  p_shares jsonb, p_expected_updated_at timestamptz default null
)
returns public.expenses
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.expenses;
  share_count integer;
  total_paise numeric;
  total_basis_points bigint;
  percent_count integer;
begin
  if not exists (
    select 1 from public.group_members where group_id = p_group_id and user_id = auth.uid()
  ) then
    raise exception 'Group membership required' using errcode = '42501';
  end if;

  if p_expected_updated_at is null then
    insert into public.expenses (group_id, id, payer_id, description, amount_paise, split_method, spent_on)
    values (p_group_id, p_id, p_payer_id, p_description, p_amount_paise, p_split_method, p_spent_on)
    on conflict (group_id, id) do nothing
    returning * into saved;
    if not found then
      select * into strict saved from public.expenses where group_id = p_group_id and id = p_id;
      return saved;
    end if;
  else
    update public.expenses
    set payer_id = p_payer_id, description = p_description, amount_paise = p_amount_paise,
        split_method = p_split_method, spent_on = p_spent_on
    where group_id = p_group_id and id = p_id and updated_at = p_expected_updated_at
    returning * into saved;
    if not found then
      raise exception 'Expense changed. Reload it before saving.' using errcode = '40001';
    end if;
  end if;

  select count(*), sum(amount_paise), sum(percentage_basis_points), count(percentage_basis_points)
  into share_count, total_paise, total_basis_points, percent_count
  from jsonb_to_recordset(p_shares) as share(member_id uuid, amount_paise bigint, percentage_basis_points integer);

  if share_count = 0 or total_paise is distinct from p_amount_paise
     or (p_split_method = 'percent' and (percent_count <> share_count or total_basis_points <> 10000))
     or (p_split_method <> 'percent' and percent_count <> 0) then
    raise exception 'Invalid expense shares' using errcode = '23514';
  end if;

  delete from public.expense_shares where group_id = p_group_id and expense_id = p_id;
  insert into public.expense_shares (group_id, expense_id, member_id, amount_paise, percentage_basis_points)
  select p_group_id, p_id, member_id, amount_paise, percentage_basis_points
  from jsonb_to_recordset(p_shares) as share(member_id uuid, amount_paise bigint, percentage_basis_points integer);

  return saved;
end;
$$;

revoke all on function public.save_group_expense(uuid, uuid, uuid, text, bigint, text, date, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.save_group_expense(uuid, uuid, uuid, text, bigint, text, date, jsonb, timestamptz)
  to authenticated;

create function public.group_balances(p_group_id uuid)
returns table (member_id uuid, balance_paise numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  with movements as (
    select payer_id as member_id, amount_paise from public.expenses where group_id = p_group_id
    union all
    select member_id, -amount_paise from public.expense_shares where group_id = p_group_id
    union all
    select from_member_id, amount_paise from public.repayments where group_id = p_group_id
    union all
    select to_member_id, -amount_paise from public.repayments where group_id = p_group_id
  )
  select member.id, coalesce(sum(movements.amount_paise), 0)
  from public.group_members member
  left join movements on movements.member_id = member.id
  where member.group_id = p_group_id
  group by member.id;
$$;

revoke all on function public.group_balances(uuid) from public, anon, authenticated;
grant execute on function public.group_balances(uuid) to authenticated;

create policy split_dog_receive_ledger_changes
  on realtime.messages for select to authenticated
  using (
    extension = 'broadcast' and (
      (select realtime.topic()) = 'split-dog:personal:' || (select auth.uid())::text
      or (select realtime.topic()) in (
        select 'split-dog:group:' || group_id::text
        from split_dog_private.my_group_ids() as membership(group_id)
      )
    )
  );

create function split_dog_private.notify_ledger_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  topic text;
begin
  if tg_table_name = 'personal_expenses' then
    topic := 'split-dog:personal:' || coalesce(new.owner_id, old.owner_id)::text;
  else
    topic := 'split-dog:group:' || coalesce(new.group_id, old.group_id)::text;
  end if;
  perform realtime.send('{}'::jsonb, 'ledger_changed', topic, true);
  return null;
end;
$$;

revoke all on function split_dog_private.notify_ledger_change() from public, anon, authenticated;

create trigger personal_expenses_notify
  after insert or update or delete on public.personal_expenses
  for each row execute function split_dog_private.notify_ledger_change();
create trigger expenses_notify
  after insert or update or delete on public.expenses
  for each row execute function split_dog_private.notify_ledger_change();
create trigger repayments_notify
  after insert or update or delete on public.repayments
  for each row execute function split_dog_private.notify_ledger_change();

commit;
