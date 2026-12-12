create schema safemove_evidence;
revoke all on schema safemove_evidence from public, anon, authenticated;
grant usage on schema safemove_evidence to service_role;

create table safemove_evidence.safety_revisions (
    user_id uuid primary key references auth.users(id) on delete cascade,
    revision bigint not null check (revision > 0)
);

create table safemove_evidence.squat_authorizations (
    user_id uuid not null references auth.users(id) on delete cascade,
    session_id uuid primary key default gen_random_uuid(),
    safety_decision_id uuid not null unique default gen_random_uuid(),
    movement text not null default 'squat' check (movement = 'squat'),
    safety_revision bigint not null check (safety_revision > 0),
    data_mode text not null check (data_mode in ('real', 'synthetic')),
    state text not null default 'active' check (state in ('active', 'stopped', 'revoked')),
    created_at timestamptz not null default now(),
    expires_at timestamptz not null check (expires_at > created_at),
    safety_intake jsonb not null check (jsonb_typeof(safety_intake) = 'object'),
    unique (user_id, session_id, safety_decision_id, movement, data_mode)
);

create table safemove_evidence.squat_analyses (
    user_id uuid not null,
    session_id uuid not null,
    safety_decision_id uuid not null,
    analysis_id uuid primary key default gen_random_uuid(),
    movement text not null default 'squat' check (movement = 'squat'),
    data_mode text not null,
    measured_at timestamptz not null,
    analyzed_at timestamptz not null default now() check (analyzed_at >= measured_at),
    payload jsonb not null check (jsonb_typeof(payload) = 'object'),
    check ((payload ->> 'source' = case data_mode when 'synthetic' then 'synthetic_fixture'
                 else 'p1_session_capture' end) is true),
    foreign key (user_id, session_id, safety_decision_id, movement, data_mode)
        references safemove_evidence.squat_authorizations (user_id, session_id, safety_decision_id, movement, data_mode)
        on delete cascade,
    unique (user_id, session_id, analysis_id)
);

alter table safemove_evidence.safety_revisions enable row level security;
alter table safemove_evidence.squat_authorizations enable row level security;
alter table safemove_evidence.squat_analyses enable row level security;
grant select, insert, update on safemove_evidence.safety_revisions to service_role;
grant select, insert, update (state) on safemove_evidence.squat_authorizations to service_role;
grant select, insert on safemove_evidence.squat_analyses to service_role;

alter table public.assessment_sessions
    add column analysis_id uuid,
    add column observation_status text check (observation_status in ('measured', 'abstained')),
    add constraint assessment_observation_link_check check ((analysis_id is null) = (observation_status is null)),
    add constraint assessment_analysis_scope_fk foreign key (user_id, id, analysis_id)
        references safemove_evidence.squat_analyses (user_id, session_id, analysis_id)
        deferrable initially deferred;

insert into safemove_evidence.safety_revisions (user_id, revision)
select user_id, 1 from public.user_profiles on conflict do nothing;

-- Use one owner revision for intake changes and the completion commit check.
create function safemove_evidence.bump_safety_revision() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
    insert into safemove_evidence.safety_revisions as revision (user_id, revision)
    select owner.id, 1 from auth.users as owner
    where owner.id = case when tg_op = 'DELETE' then old.user_id else new.user_id end
    on conflict (user_id) do update set revision = revision.revision + 1;
    return null;
end;
$$;
revoke all on function safemove_evidence.bump_safety_revision() from public, anon, authenticated, service_role;

create trigger safemove_profile_safety_revision
after insert or update or delete on public.user_profiles
for each row execute function safemove_evidence.bump_safety_revision();
create trigger safemove_injury_safety_revision
after insert or update or delete on public.injury_history
for each row execute function safemove_evidence.bump_safety_revision();
create trigger safemove_pain_safety_revision
after insert or update or delete on public.pain_logs
for each row execute function safemove_evidence.bump_safety_revision();

create function public.safemove_squat_evidence(owner_id uuid, reference jsonb) returns jsonb
language sql stable security invoker set search_path = ''
as $$
    select jsonb_build_object(
        'authorization', to_jsonb(owned_session),
        'current_revision', revision.revision,
        'analysis', result.payload || (to_jsonb(result) - 'payload')
    )
    from safemove_evidence.squat_authorizations as owned_session
    left join safemove_evidence.safety_revisions as revision on revision.user_id = owned_session.user_id
    left join safemove_evidence.squat_analyses as result
        on result.user_id = owned_session.user_id and result.session_id = owned_session.session_id
        and result.analysis_id = (reference ->> 'analysis_id')::uuid
    where owned_session.user_id = owner_id
        and owned_session.session_id = (reference ->> 'session_id')::uuid
        and owned_session.safety_decision_id = (reference ->> 'safety_decision_id')::uuid
        and owned_session.data_mode = reference ->> 'data_mode'
        and (reference ->> 'analysis_id' is null or result.analysis_id is not null);
$$;

create function public.safemove_complete_trusted_squat(
    owner_id uuid, reference jsonb, assessment jsonb, fingerprint text, alert jsonb
) returns void
language plpgsql security invoker set search_path = ''
as $$
declare
    active_revision bigint;
    owned_session safemove_evidence.squat_authorizations;
    requested_session uuid := (reference ->> 'session_id')::uuid;
    requested_analysis uuid := (reference ->> 'analysis_id')::uuid;
    checked_at timestamptz;
begin
    select current_revision.revision into active_revision
    from safemove_evidence.safety_revisions as current_revision
    where current_revision.user_id = owner_id for update;

    select owned.* into owned_session from safemove_evidence.squat_authorizations as owned
    where owned.user_id = owner_id and owned.session_id = requested_session
      and owned.safety_decision_id = (reference ->> 'safety_decision_id')::uuid
      and owned.data_mode = reference ->> 'data_mode' for update;

    checked_at := clock_timestamp();
    if owned_session.state = 'stopped' then
        raise sqlstate 'PT409' using message = 'session_stopped';
    end if;
    if owned_session.state is distinct from 'active' or active_revision is distinct from owned_session.safety_revision
        or checked_at < owned_session.created_at or checked_at >= owned_session.expires_at
        or not exists (
            select 1 from safemove_evidence.squat_analyses as stored
            where stored.analysis_id = requested_analysis and stored.user_id = owner_id
              and stored.session_id = requested_session and stored.measured_at >= owned_session.created_at
              and stored.analyzed_at <= checked_at and stored.analyzed_at < owned_session.expires_at
        )
    then
        raise sqlstate 'PT409' using message = 'stale_safety';
    end if;

    if exists (select from public.assessment_sessions as completed
               where completed.id = requested_session and completed.user_id = owner_id
                 and completed.analysis_id = requested_analysis and completed.completion_fingerprint = fingerprint) then
        return;
    end if;

    if (assessment ->> 'session_id')::uuid is distinct from requested_session
        or (assessment ->> 'analysis_id')::uuid is distinct from requested_analysis
        or assessment ->> 'safety_status' not in ('eligible', 'caution')
        or not coalesce(assessment -> 'allowed_movements' ? 'squat', false)
        or jsonb_array_length(assessment -> 'movements') is distinct from 1
        or assessment #>> '{movements,0,movement}' is distinct from 'squat'
    then
        raise check_violation using message = 'Invalid trusted squat projection.';
    end if;

    -- The owner/session lock is held while the existing writer inserts the observation and alert.
    perform public.safemove_complete_assessment(owner_id, assessment, fingerprint, alert);
    update public.assessment_sessions
    set analysis_id = requested_analysis, observation_status = assessment ->> 'observation_status'
    where id = requested_session and user_id = owner_id and analysis_id is null;

    if alert is not null and alert <> 'null'::jsonb and not exists (
        select 1 from public.safety_alerts as stored where stored.id = (alert ->> 'id')::uuid
          and stored.user_id = owner_id and stored.session_id = requested_session and stored.source = 'screening'
          and stored.safety_status::text = assessment ->> 'safety_status'
          and to_jsonb(stored.reason_codes) = alert -> 'reason_codes'
          and stored.escalation_message = alert ->> 'escalation_message'
    ) then
        raise unique_violation using message = 'This screening alert ID is already in use.';
    end if;
end;
$$;

revoke all on function public.safemove_squat_evidence(uuid, jsonb),
    public.safemove_complete_trusted_squat(uuid, jsonb, jsonb, text, jsonb) from public, anon, authenticated;
grant execute on function public.safemove_squat_evidence(uuid, jsonb),
    public.safemove_complete_trusted_squat(uuid, jsonb, jsonb, text, jsonb) to service_role;
