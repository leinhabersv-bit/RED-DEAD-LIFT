-- P5 disposable review only. Install in one transaction on a dedicated PostgreSQL database.
-- No policy, login, credentials or public API are provisioned here.
create role safemove_provider_runner nologin noinherit;
create schema safemove_provider;
revoke all on schema safemove_provider from public;
grant usage on schema safemove_provider to safemove_provider_runner;

create table safemove_provider.policy (
    singleton boolean primary key default true check (singleton),
    enabled boolean not null default false,
    -- One dedicated ledger per provider account. Target is the organization or static voice ID.
    provider text not null check (provider in ('adaption', 'elevenlabs')),
    target text not null check (length(target) between 1 and 256),
    model text not null check (length(model) between 1 and 256),
    per_minute integer not null check (per_minute > 0),
    concurrency integer not null check (concurrency > 0),
    max_cost bigint not null check (max_cost > 0),
    ceiling bigint not null check (ceiling >= 0),
    generation uuid not null default gen_random_uuid()
);

create function safemove_provider.rotate_generation() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.generation := gen_random_uuid();
    return new;
end;
$$;
create trigger policy_change before update on safemove_provider.policy
for each row execute function safemove_provider.rotate_generation();

create table safemove_provider.reservations (
    operation_hash bytea primary key check (octet_length(operation_hash) = 32),
    ticket uuid not null unique default gen_random_uuid(),
    generation uuid not null,
    reserved_at timestamptz not null,
    reserved_cost bigint not null check (reserved_cost > 0),
    finished_at timestamptz
);
revoke all on all tables in schema safemove_provider from public, safemove_provider_runner;

create function safemove_provider.reserve(op bytea, vendor text, requested_target text, requested_model text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
    p safemove_provider.policy;
    instant timestamptz;
    issued uuid;
begin
    if current_setting('transaction_isolation') <> 'read committed' then return null; end if;
    select * into p from safemove_provider.policy where singleton for update;
    if not found or not p.enabled or vendor is distinct from p.provider
        or requested_target is distinct from p.target
        or requested_model is distinct from p.model then return null; end if;
    instant := clock_timestamp();
    -- Serialize all decisions on one policy row. Keep ambiguous requests charged and in flight.
    if exists (select from safemove_provider.reservations where operation_hash = op)
       or (select count(*) from safemove_provider.reservations where finished_at is null) >= p.concurrency
       or (select count(*) from safemove_provider.reservations
           where reserved_at > instant - interval '1 minute') >= p.per_minute
       or (select coalesce(sum(reserved_cost), 0) from safemove_provider.reservations)
            + p.max_cost > p.ceiling then
        return null;
    end if;
    insert into safemove_provider.reservations(operation_hash, generation, reserved_at, reserved_cost)
        values (op, p.generation, instant, p.max_cost) returning ticket into issued;
    return issued;
end;
$$;

create function safemove_provider.permitted(issued uuid)
returns boolean language sql stable security definer set search_path = '' as $$
    select exists (
        select from safemove_provider.reservations r
        join safemove_provider.policy p on p.generation = r.generation
        where p.enabled and r.ticket = issued and r.finished_at is null
    )
$$;

create function safemove_provider.finish(issued uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
    p safemove_provider.policy;
    original uuid;
begin
    select * into p from safemove_provider.policy where singleton for update;
    update safemove_provider.reservations set finished_at = clock_timestamp()
        where ticket = issued and finished_at is null returning generation into original;
    return coalesce(p.enabled and p.generation = original, false);
end;
$$;

revoke execute on all functions in schema safemove_provider from public;
grant execute on function safemove_provider.reserve(bytea,text,text,text),
    safemove_provider.permitted(uuid), safemove_provider.finish(uuid) to safemove_provider_runner;
