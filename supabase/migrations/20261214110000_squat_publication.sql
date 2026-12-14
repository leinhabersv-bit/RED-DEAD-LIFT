-- R4 synthetic squat publication. P5 provisions the worker's login separately.
create role safemove_squat_publisher nologin noinherit;
grant usage on schema safemove_evidence to safemove_squat_publisher;

create table safemove_evidence.squat_publication_receipts (
    analysis_id uuid primary key references safemove_evidence.squat_analyses(analysis_id) on delete cascade,
    receipt_id uuid not null unique default gen_random_uuid(),
    published_at timestamptz not null default clock_timestamp()
);
alter table safemove_evidence.squat_publication_receipts enable row level security;
revoke all on safemove_evidence.squat_publication_receipts from public, anon, authenticated, service_role;

-- Both entry points lock in the R3 order: owner revision, session, attempt.
-- Only publication can inspect a consumed attempt, after current checks pass.
create function safemove_evidence.lock_squat_capture(
    owner_id uuid, reference jsonb, action text, allow_used boolean
) returns safemove_evidence.squat_authorizations
language plpgsql security invoker set search_path = '' as $$
declare
    locked_revision bigint;
    session safemove_evidence.squat_authorizations;
    attempt safemove_evidence.squat_capture_attempts;
    checked_at timestamptz;
begin
    select revision into locked_revision from safemove_evidence.safety_revisions where user_id = owner_id for update;
    select s.* into session from safemove_evidence.squat_authorizations as s
    where s.user_id = owner_id and s.session_id = (reference->>'session_id')::uuid
      and s.safety_decision_id = (reference->>'safety_decision_id')::uuid
      and s.movement = reference->>'movement' and s.data_mode = reference->>'data_mode' for update;
    select a.* into attempt from safemove_evidence.squat_capture_attempts as a
    where a.session_id = session.session_id and a.attempt_id = (reference->>'attempt_id')::uuid
      and a.protocol = reference->>'protocol' for update;
    if not found then
        raise sqlstate 'PT404' using message = 'not_found';
    end if;

    if action in ('stop', 'cancel', 'revoke') then
        if session.state = 'active' then
            update safemove_evidence.squat_authorizations set state = case when action = 'stop' then 'stopped' else 'revoked' end
            where session_id = session.session_id;
            if locked_revision = session.safety_revision then
                update safemove_evidence.safety_revisions set revision = revision + 1 where user_id = owner_id;
            end if;
        end if;
        return session;
    end if;
    if action is distinct from 'check' then
        raise check_violation;
    end if;

    checked_at := clock_timestamp();
    if session.state = 'stopped' then
        raise sqlstate 'PT409' using message = 'session_stopped';
    end if;
    if session.state <> 'active' or session.safety_revision is distinct from locked_revision
        or attempt.consent_event_id is distinct from safemove_evidence.current_synthetic_consent(owner_id)
        or checked_at < session.created_at or checked_at >= session.expires_at then
        raise sqlstate 'PT409' using message = 'stale_safety';
    end if;
    if not allow_used and exists (select from safemove_evidence.squat_analyses as e where e.attempt_id = attempt.attempt_id) then
        raise sqlstate 'PT409' using message = 'attempt_used';
    end if;
    return session;
end;
$$;

revoke all on function safemove_evidence.lock_squat_capture(uuid,jsonb,text,boolean)
    from public, anon, authenticated, service_role, safemove_squat_publisher;

create or replace function public.safemove_assessment_capture(owner_id uuid, reference jsonb, action text)
returns void language plpgsql security definer set search_path = '' as $$
begin
    perform safemove_evidence.lock_squat_capture(owner_id, reference, action, false);
end;
$$;

create function safemove_evidence.publish_synthetic_squat(owner_id uuid, result jsonb) returns jsonb
language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
    session safemove_evidence.squat_authorizations;
    stored safemove_evidence.squat_analyses;
    receipt safemove_evidence.squat_publication_receipts;
    requested_analysis uuid;
    requested_attempt uuid;
    measured timestamptz;
    analyzed timestamptz;
    payload jsonb;
begin
    if (result->>'user_id')::uuid is distinct from owner_id then
        raise sqlstate 'PT404' using message = 'not_found';
    end if;

    session := safemove_evidence.lock_squat_capture(owner_id, result, 'check', true);
    requested_analysis := (result->>'analysis_id')::uuid;
    requested_attempt := (result->>'attempt_id')::uuid;
    measured := (result->>'measured_at')::timestamptz;
    analyzed := (result->>'analyzed_at')::timestamptz;
    payload := result - array['user_id','session_id','safety_decision_id','analysis_id','attempt_id',
        'movement','data_mode','measured_at','analyzed_at'];

    select a.* into stored from safemove_evidence.squat_analyses as a where a.attempt_id = requested_attempt;
    if found then
        select r.* into receipt from safemove_evidence.squat_publication_receipts as r
        where r.analysis_id = stored.analysis_id;
        if not found then
            raise sqlstate 'PT409' using message = 'attempt_used';
        end if;
        if row(requested_analysis, measured, analyzed, payload)
            is distinct from row(stored.analysis_id, stored.measured_at, stored.analyzed_at, stored.payload) then
            raise sqlstate 'PT409' using message = 'publication_conflict';
        end if;
    else
        if session.data_mode <> 'synthetic' or payload->>'source' is distinct from 'synthetic_fixture'
            or requested_analysis is null or measured is null or analyzed is null
            or measured < session.created_at or analyzed < measured
            or analyzed >= session.expires_at or analyzed > clock_timestamp() then
            raise check_violation using message = 'Invalid synthetic squat publication';
        end if;
        insert into safemove_evidence.squat_analyses (
            user_id, session_id, safety_decision_id, attempt_id, analysis_id, movement, data_mode,
            measured_at, analyzed_at, payload
        ) values (
            owner_id, session.session_id, session.safety_decision_id, requested_attempt, requested_analysis,
            session.movement, session.data_mode, measured, analyzed, payload
        ) on conflict (analysis_id) do nothing;
        if not found then
            raise sqlstate 'PT409' using message = 'publication_conflict';
        end if;
        insert into safemove_evidence.squat_publication_receipts (analysis_id)
        values (requested_analysis) returning * into receipt;
    end if;

    return jsonb_build_object('receipt_id', receipt.receipt_id, 'published_at', receipt.published_at,
        'session_id', session.session_id, 'safety_decision_id', session.safety_decision_id,
        'analysis_id', receipt.analysis_id, 'data_mode', session.data_mode, 'attempt_id', requested_attempt);
end;
$$;

revoke all on function safemove_evidence.publish_synthetic_squat(uuid,jsonb)
    from public, anon, authenticated, service_role;
grant execute on function safemove_evidence.publish_synthetic_squat(uuid,jsonb) to safemove_squat_publisher;

-- Cut over the former writer in the same migration. Retain SELECT for the
-- current trusted completion and guidance RPCs and preserve historical rows.
revoke insert, update, delete, truncate on safemove_evidence.squat_analyses
    from public, anon, authenticated, service_role, safemove_squat_publisher;
