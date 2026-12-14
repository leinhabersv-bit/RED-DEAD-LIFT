-- R2. No event means unknown. A policy change must also revoke active
-- authorizations in the same migration, as at the end of this file.
create function safemove_evidence.assessment_policy() returns text
language sql stable set search_path = '' as $$ select 'assessment-v1'::text $$;
revoke all on function safemove_evidence.assessment_policy() from public, anon, authenticated;

create table safemove_evidence.consent_events (
    event_id bigint generated always as identity primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    scope text not null check (scope = 'assessment'),
    data_mode text not null check (data_mode in ('real','synthetic')),
    policy_version text not null,
    status text not null check (status in ('granted','withdrawn')),
    recorded_at timestamptz not null default clock_timestamp()
);
alter table safemove_evidence.consent_events enable row level security;
revoke all on safemove_evidence.consent_events from public, anon, authenticated, service_role;
create index consent_latest on safemove_evidence.consent_events
    (user_id, scope, data_mode, event_id desc);

-- Caller JWT only. A stale client may still withdraw under the current policy.
create function public.safemove_assessment_consent(
    status text, policy_version text, scope text, data_mode text
) returns void language plpgsql security definer set search_path = ''
as $$
declare
    owner_id uuid := auth.uid();
    current_policy text := safemove_evidence.assessment_policy();
begin
    if owner_id is null or auth.jwt()->>'is_anonymous' is distinct from 'false' then
        raise insufficient_privilege;
    end if;
    if status = 'granted' and (policy_version is distinct from current_policy
        or not exists (select from public.user_profiles where user_id = owner_id)) then
        raise check_violation;
    end if;

    -- Serialize with issuance and completion before assigning event order.
    insert into safemove_evidence.safety_revisions as r (user_id, revision)
    values (owner_id, 1)
    on conflict (user_id) do update set revision = r.revision + case when $1 = 'withdrawn' then 1 else 0 end;

    insert into safemove_evidence.consent_events (user_id, status, policy_version, scope, data_mode)
    values (owner_id, status, current_policy, scope, data_mode);
    if status = 'withdrawn' then
        update safemove_evidence.squat_authorizations
        set state = 'revoked' where user_id = owner_id and state = 'active';
    end if;
end;
$$;
revoke all on function public.safemove_assessment_consent(text,text,text,text)
    from public, anon, service_role;
grant execute on function public.safemove_assessment_consent(text,text,text,text) to authenticated;

create function safemove_evidence.require_assessment_consent() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
    locked_revision bigint;
    accepted boolean;
begin
    if tg_op = 'UPDATE' then
        if new.state = 'active' and old.state <> 'active' then
            raise check_violation;
        end if;
        return new;
    end if;

    select revision into locked_revision from safemove_evidence.safety_revisions
        where user_id = new.user_id for update;
    select status = 'granted' and policy_version = safemove_evidence.assessment_policy()
        into accepted from safemove_evidence.consent_events
        where user_id = new.user_id and scope = 'assessment' and data_mode = new.data_mode
        order by event_id desc limit 1;
    if locked_revision is distinct from new.safety_revision or accepted is not true then
        raise check_violation using message = 'Current assessment consent and revision required';
    end if;
    return new;
end;
$$;
revoke all on function safemove_evidence.require_assessment_consent()
    from public, anon, authenticated, service_role;
create trigger check_assessment_consent before insert or update of state
    on safemove_evidence.squat_authorizations
    for each row execute function safemove_evidence.require_assessment_consent();

-- Legacy permissions have no proof of consent. Keep receipts and history.
update safemove_evidence.squat_authorizations set state = 'revoked' where state = 'active';
