begin;

-- The account UUID identifies the person. Google profile metadata supplies only a label.
create function split_dog_private.account_label(metadata jsonb) returns text
language sql immutable set search_path = '' as $$
  select left(coalesce(nullif(btrim(metadata->>'full_name'), ''),
                       nullif(btrim(metadata->>'name'), ''), 'Member'), 100)
$$;

create function split_dog_private.name_linked_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.user_id is not null then
    select split_dog_private.account_label(u.raw_user_meta_data)
      into strict new.display_name from auth.users u where u.id = new.user_id;
  end if;
  return new;
end;
$$;
create trigger name_linked_member before insert or update of user_id on public.group_members
for each row execute function split_dog_private.name_linked_member();

create function split_dog_private.refresh_member_names() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.group_members set display_name = split_dog_private.account_label(new.raw_user_meta_data)
    where user_id = new.id and display_name <> split_dog_private.account_label(new.raw_user_meta_data);
  return null;
end;
$$;
create trigger refresh_member_names after update of raw_user_meta_data on auth.users
for each row when (old.raw_user_meta_data is distinct from new.raw_user_meta_data)
execute function split_dog_private.refresh_member_names();

update public.group_members m set display_name = split_dog_private.account_label(u.raw_user_meta_data)
from auth.users u where u.id = m.user_id and m.display_name <> split_dog_private.account_label(u.raw_user_meta_data);

create trigger notify_member_link after update of display_name,user_id on public.group_members
for each row execute function split_dog_private.notify_ledger_change();

-- Keep a receipt so a lost response can be retried by the same accepting account.
alter table split_dog_private.member_invites add column accepted_by uuid references auth.users(id);
create or replace function public.accept_split_invite(p_token uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare invitation split_dog_private.member_invites;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into invitation from split_dog_private.member_invites where token=p_token for update;
  if found and invitation.accepted_by=auth.uid() then return; end if;
  if not found or invitation.expires_at <= now() or invitation.accepted_by is not null then
    raise exception 'Invalid or expired invitation';
  end if;
  if exists(select 1 from public.group_members where group_id=invitation.group_id and user_id=auth.uid()) then
    raise exception 'Your account already has a member in this group';
  end if;
  update public.group_members set user_id=auth.uid()
    where group_id=invitation.group_id and id=invitation.member_id and user_id is null;
  if not found then raise exception 'Member already linked'; end if;
  update split_dog_private.member_invites set accepted_by=auth.uid() where token=p_token;
end;
$$;

revoke all on function split_dog_private.account_label(jsonb),
  split_dog_private.name_linked_member(),split_dog_private.refresh_member_names()
  from public, anon, authenticated;

-- A completed guest handoff belongs to one account across retries and devices.
create table split_dog_private.guest_group_imports(
  source_id text primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  group_id uuid not null references public.groups(id) on delete cascade
);
alter table split_dog_private.guest_group_imports enable row level security;
revoke all on split_dog_private.guest_group_imports from public, anon, authenticated;

create function public.claim_guest_group(p_ledger jsonb, p_self text) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  caller uuid := auth.uid();
  source text := p_ledger->>'id';
  gid uuid := md5(caller::text || ':' || source)::uuid;
  receipt split_dog_private.guest_group_imports;
  e jsonb;
  eid uuid;
  stamp timestamptz;
  shares jsonb;
  saved public.expenses;
begin
  if caller is null or nullif(source,'') is null then raise exception 'Sign in and choose a ledger'; end if;
  perform pg_advisory_xact_lock(hashtextextended(source,0));
  select * into receipt from split_dog_private.guest_group_imports where source_id=source;
  if found then
    if receipt.owner_id=caller then return receipt.group_id; end if;
    raise exception 'This device ledger has already been imported';
  end if;
  if exists(select 1 from public.groups where id=gid) then
    -- Older releases imported snapshots but left editable device copies behind.
    if not exists(select 1 from public.group_members where group_id=gid and id=md5(p_self)::uuid and user_id=caller)
      then raise exception 'Select the membership originally used for this group'; end if;
    for e in select * from jsonb_array_elements(p_ledger->'entries') loop
      eid := md5(e->>'id')::uuid;
      stamp := to_timestamp((e->>'createdAt')::double precision / 1000);
      if e->>'kind'='payment' then
        insert into public.repayments(group_id,id,from_member_id,to_member_id,amount_paise,created_at)
          values(gid,eid,md5(e->>'from')::uuid,md5(e->>'to')::uuid,(e->>'amount')::bigint,stamp)
          on conflict(group_id,id) do nothing;
      elsif e->>'kind'='expense' then
        select jsonb_agg(jsonb_build_object('member_id',md5(s->>'member')::uuid,'amount_paise',s->'amount',
          'percentage_basis_points',case when e->>'mode'='Percent' then ((e->'values'->>(s->>'member'))::numeric*100)::int end)
          order by md5(s->>'member')::uuid) into shares from jsonb_array_elements(e->'shares') s;
        select * into saved from public.expenses where group_id=gid and id=eid;
        if found then
          if (saved.description,saved.payer_id,saved.amount_paise,saved.split_method,saved.spent_on) is distinct from
             (e->>'description',md5(e->>'payer')::uuid,(e->>'amount')::bigint,lower(e->>'mode'),
              coalesce((e->>'spentOn')::date,(stamp at time zone 'Asia/Kolkata')::date))
             or shares is distinct from (select jsonb_agg(jsonb_build_object('member_id',s.member_id,'amount_paise',s.amount_paise,
                'percentage_basis_points',s.percentage_basis_points) order by s.member_id)
                from public.expense_shares s where s.group_id=gid and s.expense_id=eid) then
            raise exception 'The device and synced copies of "%" differ. Review the synced entry before retrying.', e->>'description';
          end if;
        else
          perform public.save_group_expense(gid,eid,md5(e->>'payer')::uuid,e->>'description',(e->>'amount')::bigint,
            lower(e->>'mode'),coalesce((e->>'spentOn')::date,(stamp at time zone 'Asia/Kolkata')::date),shares);
          update public.expenses set created_at=stamp where group_id=gid and id=eid;
        end if;
      else raise exception 'Unknown device entry'; end if;
    end loop;
  else
    gid := public.import_device_ledger(p_ledger,p_self);
  end if;
  insert into split_dog_private.guest_group_imports values(source,caller,gid);
  return gid;
end;
$$;
revoke all on function public.claim_guest_group(jsonb,text) from public, anon, authenticated;
grant execute on function public.claim_guest_group(jsonb,text) to authenticated;
commit;
