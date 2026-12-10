begin;

create table public.money_accounts (
  owner_id uuid not null default auth.uid() references auth.users on delete cascade,
  id uuid not null, name text not null check (length(trim(name)) between 1 and 100),
  kind text not null check (kind in ('cash','bank','card')),
  opening_paise bigint not null check (opening_paise between -9007199254740991 and 9007199254740991),
  primary key (owner_id,id),
  unique (owner_id,id,kind)
);

alter table public.personal_expenses add column account_id uuid,
  add foreign key (owner_id, account_id) references public.money_accounts(owner_id,id);
create index personal_expenses_account_idx on public.personal_expenses(owner_id,account_id)
  where account_id is not null;
grant insert(account_id), update(account_id) on public.personal_expenses to authenticated;

create table public.card_statements (
  owner_id uuid not null default auth.uid() references auth.users on delete cascade,
  id uuid not null, card_id uuid not null,
  card_kind text generated always as ('card'::text) stored,
  issued_on date not null, due_on date not null check (due_on >= issued_on),
  billed_paise bigint not null check (billed_paise between 1 and 9007199254740991),
  primary key(owner_id,id),
  unique(owner_id,card_id,issued_on),
  unique(owner_id,card_id,id),
  foreign key(owner_id,card_id,card_kind) references public.money_accounts(owner_id,id,kind)
);

create table public.money_transfers (
  owner_id uuid not null default auth.uid() references auth.users on delete cascade,
  id uuid not null, from_id uuid not null, to_id uuid not null check (from_id <> to_id),
  amount_paise bigint not null check (amount_paise between 1 and 9007199254740991),
  paid_on date not null, statement_id uuid,
  primary key(owner_id,id),
  foreign key(owner_id,from_id) references public.money_accounts(owner_id,id),
  foreign key(owner_id,to_id) references public.money_accounts(owner_id,id),
  foreign key(owner_id,to_id,statement_id) references public.card_statements(owner_id,card_id,id)
);
create index money_transfers_statement_idx on public.money_transfers(owner_id,statement_id)
  where statement_id is not null;

do $$
declare t text;
begin
  foreach t in array array['money_accounts','card_statements','money_transfers'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public, anon, authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('create policy owner_access on public.%I for all to authenticated
      using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()))',t);
    execute format('create trigger notify_money_change after insert or update or delete on public.%I
      for each row execute function split_dog_private.notify_private_budget_change()',t);
  end loop;
end;
$$;

grant insert(id,name,kind,opening_paise) on public.money_accounts to authenticated;
grant insert(id,card_id,issued_on,due_on,billed_paise) on public.card_statements to authenticated;

create function public.record_money_transfer(p_id uuid,p_from uuid,p_to uuid,p_amount bigint,p_date date,p_statement uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  bill public.card_statements;
  paid numeric;
  existing public.money_transfers;
begin
  -- A statement lock serializes partial payments against its remaining amount.
  if p_statement is not null then
    select * into strict bill from public.card_statements
      where owner_id=caller and id=p_statement and card_id=p_to for update;
  end if;
  if not exists (select 1 from public.money_accounts where owner_id=caller and id=p_from and kind in ('bank','cash')) then
    raise exception 'Choose your cash or bank account as the source';
  end if;
  insert into public.money_transfers(owner_id,id,from_id,to_id,amount_paise,paid_on,statement_id)
    values(caller,p_id,p_from,p_to,p_amount,p_date,p_statement) on conflict do nothing;
  if not found then
    select * into strict existing from public.money_transfers where owner_id=caller and id=p_id;
    if (existing.from_id,existing.to_id,existing.amount_paise,existing.paid_on,existing.statement_id)
       is distinct from (p_from,p_to,p_amount,p_date,p_statement) then
      raise exception 'This transfer ID already exists with different details';
    end if;
    return;
  end if;
  if p_statement is not null then
    select sum(amount_paise) into paid from public.money_transfers where owner_id=caller and statement_id=p_statement;
    if paid > bill.billed_paise or p_date < bill.issued_on then
      raise exception 'Check the remaining statement amount and payment date';
    end if;
  end if;
end;
$$;
revoke all on function public.record_money_transfer(uuid,uuid,uuid,bigint,date,uuid) from public,anon,authenticated;
grant execute on function public.record_money_transfer(uuid,uuid,uuid,bigint,date,uuid) to authenticated;

create view public.money_account_balances with (security_invoker=true) as
with changes as (
  select owner_id, account_id, -amount_paise as delta from public.personal_expenses where account_id is not null
  union all select owner_id,from_id,-amount_paise from public.money_transfers
  union all select owner_id,to_id,amount_paise from public.money_transfers
)
select a.owner_id,a.id,a.name,a.kind,
  (a.opening_paise + case when a.kind='card' then -1 else 1 end * coalesce(sum(c.delta),0))::text as balance_paise
from public.money_accounts a left join changes c on c.owner_id=a.owner_id and c.account_id=a.id
group by a.owner_id,a.id;

create view public.card_statement_balances with (security_invoker=true) as
select s.owner_id,s.id,s.card_id,s.issued_on,s.due_on,s.billed_paise,
  (s.billed_paise-coalesce(sum(t.amount_paise),0))::text as remaining_paise
from public.card_statements s left join public.money_transfers t on t.owner_id=s.owner_id and t.statement_id=s.id
group by s.owner_id,s.id;

revoke all on public.money_account_balances,public.card_statement_balances from public,anon,authenticated;
grant select on public.money_account_balances,public.card_statement_balances to authenticated;
commit;
