begin;

-- Monthly amounts are returned as integer-paise strings to preserve aggregate precision.
create function public.my_monthly_recap(p_month date)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  with period as (
    select date_trunc('month', p_month)::date as first_day,
           (date_trunc('month', p_month) + interval '1 month')::date as next_month,
           (select auth.uid()) as owner
  ), budget as (
    select period.*, coalesce(anchor.month_start, '-infinity'::date) as start_day,
           coalesce(anchor.opening_balance_paise, 0) as initial
    from period left join lateral (
      select month_start, opening_balance_paise from public.monthly_budget_overrides
      where owner_id = period.owner and month_start <= first_day
      order by month_start desc limit 1
    ) anchor on true
  ), spending as (
    select p.spent_on, p.amount_paise, p.category, false as shared
    from budget b join public.personal_expenses p on p.owner_id = b.owner
      and p.spent_on >= b.start_day and p.spent_on < b.next_month
    union all
    select e.spent_on, s.amount_paise, n.category, true
    from budget b join public.group_members m on m.user_id = b.owner
    join public.expenses e on e.group_id = m.group_id
      and e.spent_on >= b.start_day and e.spent_on < b.next_month
    join public.expense_shares s on (s.group_id,s.expense_id,s.member_id) = (e.group_id,e.id,m.id)
    left join public.shared_expense_notes n on (n.owner_id,n.group_id,n.expense_id) = (b.owner,e.group_id,e.id)
  ), income as (
    select coalesce(sum(i.amount_paise) filter (where i.received_on < b.first_day),0) as prior,
           coalesce(sum(i.amount_paise) filter (where i.received_on >= b.first_day),0) as current
    from budget b join public.income_entries i on i.owner_id = b.owner
      and i.received_on >= b.start_day and i.received_on < b.next_month
  ), current_categories as (
    select category, count(*) as entries, sum(amount_paise) as amount,
           count(*) filter (where shared) as splits,
           coalesce(sum(amount_paise) filter (where shared),0) as split_amount
    from spending, budget where spent_on >= first_day group by category
  ), totals as (
    select b.first_day, b.initial + i.prior - coalesce((
             select sum(amount_paise) from spending where spent_on < b.first_day
           ),0) as opening, i.current as income,
           coalesce((select sum(amount) from current_categories),0) as spent
    from budget b cross join income i
  )
  select jsonb_build_object('month', first_day, 'opening_paise', opening::text,
    'income_paise', income::text, 'spending_paise', spent::text,
    'closing_paise', (opening + income - spent)::text, 'categories', coalesce((
      select jsonb_agg(jsonb_build_object('category', category, 'count', entries,
        'amount_paise', amount::text, 'split_count', splits, 'split_paise', split_amount::text)
        order by splits desc, amount desc, category nulls last)
      from current_categories
    ), '[]'::jsonb))
  from totals;
$$;

revoke all on function public.my_monthly_recap(date) from public, anon, authenticated;
grant execute on function public.my_monthly_recap(date) to authenticated;
commit;
