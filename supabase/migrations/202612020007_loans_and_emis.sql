begin;

create table public.loans (
  owner_id uuid not null default auth.uid() references auth.users on delete cascade,
  id uuid not null, name text not null check (length(trim(name)) between 1 and 100),
  started_on date not null,
  principal_paise bigint not null check (principal_paise between 1 and 9007199254740991),
  deposit_account_id uuid,
  deposit_kind text generated always as ('bank'::text) stored,
  primary key (owner_id,id),
  foreign key (owner_id,deposit_account_id,deposit_kind) references public.money_accounts(owner_id,id,kind)
);
alter table public.loans enable row level security;

create table public.loan_installments (
  owner_id uuid not null default auth.uid() references auth.users on delete cascade,
  id uuid not null, loan_id uuid not null, due_on date not null,
  principal_paise bigint not null check (principal_paise between 0 and 9007199254740991),
  charges_paise bigint not null check (charges_paise between 0 and 9007199254740991),
  paid_on date, payment_account_id uuid,
  check (principal_paise + charges_paise between 1 and 9007199254740991),
  check ((paid_on is null) = (payment_account_id is null)),
  primary key (owner_id,id),
  foreign key (owner_id,loan_id) references public.loans(owner_id,id),
  foreign key (owner_id,payment_account_id) references public.money_accounts(owner_id,id)
);
alter table public.loan_installments enable row level security;
create index loan_installment_principal_idx on public.loan_installments(owner_id,loan_id) where paid_on is not null;
create index loan_installment_dues_idx on public.loan_installments(owner_id,due_on,id) where paid_on is null;
create index loan_installment_spending_idx on public.loan_installments(owner_id,paid_on) where paid_on is not null;

revoke all on public.loans, public.loan_installments from public,anon,authenticated;
grant select on public.loans, public.loan_installments to authenticated;
grant insert(id,name,started_on,principal_paise,deposit_account_id) on public.loans to authenticated;
grant insert(id,loan_id,due_on,principal_paise,charges_paise) on public.loan_installments to authenticated;
create policy own_loans on public.loans for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy own_installments on public.loan_installments for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

create function public.pay_installment(p_id uuid,p_account uuid,p_paid_on date)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  emi public.loan_installments;
  loan public.loans;
  paid numeric;
begin
  select * into strict emi from public.loan_installments where owner_id=caller and id=p_id for update;
  select * into strict loan from public.loans where owner_id=caller and id=emi.loan_id for update;
  if emi.paid_on is not null then
    if (emi.paid_on,emi.payment_account_id) is distinct from (p_paid_on,p_account) then
      raise exception 'This installment already has a recorded payment';
    end if;
    return;
  end if;
  if p_paid_on is null or p_paid_on < loan.started_on or p_paid_on > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Choose a payment date between the start of the loan and today';
  end if;
  if not exists(select 1 from public.money_accounts where owner_id=caller and id=p_account and kind in ('cash','bank')) then
    raise exception 'Choose a cash or bank account';
  end if;
  select coalesce(sum(principal_paise),0) into paid from public.loan_installments
    where owner_id=caller and loan_id=loan.id and paid_on is not null;
  if paid + emi.principal_paise > loan.principal_paise then
    raise exception 'Principal payment exceeds the outstanding balance';
  end if;
  update public.loan_installments set paid_on=p_paid_on,payment_account_id=p_account where owner_id=caller and id=p_id;
end;
$$;
revoke all on function public.pay_installment(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.pay_installment(uuid,uuid,date) to authenticated;

create view public.loan_balances with (security_invoker=true) as
select l.owner_id,l.id,l.name,(l.principal_paise-coalesce(sum(i.principal_paise),0))::text as remaining_paise
from public.loans l left join public.loan_installments i on i.owner_id=l.owner_id and i.loan_id=l.id and i.paid_on is not null
group by l.owner_id,l.id;
revoke all on public.loan_balances from public,anon,authenticated;
grant select on public.loan_balances to authenticated;

create trigger notify_loan_change after insert or update or delete on public.loans
  for each row execute function split_dog_private.notify_private_budget_change();
create trigger notify_installment_change after insert or update or delete on public.loan_installments
  for each row execute function split_dog_private.notify_private_budget_change();

create or replace view public.money_account_balances with (security_invoker=true) as
with changes as (
  select owner_id, account_id, -amount_paise as delta from public.personal_expenses where account_id is not null
  union all select owner_id,from_id,-amount_paise from public.money_transfers
  union all select owner_id,to_id,amount_paise from public.money_transfers
  union all select owner_id,deposit_account_id,principal_paise from public.loans where deposit_account_id is not null
  union all select owner_id,payment_account_id,-(principal_paise + charges_paise)
    from public.loan_installments where paid_on is not null
)
select a.owner_id,a.id,a.name,a.kind,
  (a.opening_paise + case when a.kind='card' then -1 else 1 end * coalesce(sum(c.delta),0))::text as balance_paise
from public.money_accounts a left join changes c on c.owner_id=a.owner_id and c.account_id=a.id
group by a.owner_id,a.id;

create or replace function public.my_monthly_recap(p_month date)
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
    select i.paid_on, i.charges_paise, 'loan_charges'::text, false
    from budget b join public.loan_installments i on i.owner_id=b.owner
      and i.paid_on >= b.start_day and i.paid_on < b.next_month and i.charges_paise > 0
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

commit;
