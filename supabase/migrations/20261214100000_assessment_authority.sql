-- R3 synthetic unloaded squat authority. The session holds owner, movement,
-- mode, revision and expiry. The attempt adds the evaluated decision and consent.
create table safemove_evidence.squat_capture_attempts (
    session_id uuid primary key references safemove_evidence.squat_authorizations(session_id) on delete cascade,
    attempt_id uuid not null unique default gen_random_uuid(),
    consent_event_id bigint not null references safemove_evidence.consent_events(event_id),
    protocol text not null default 'bodyweight_v1' check (protocol = 'bodyweight_v1'),
    provenance text not null default 'synthetic_fixture' check (provenance = 'synthetic_fixture'),
    decision jsonb not null
);
alter table safemove_evidence.squat_capture_attempts enable row level security;
revoke all on safemove_evidence.squat_capture_attempts from public, anon, authenticated, service_role;

alter table safemove_evidence.squat_analyses
    add column attempt_id uuid unique references safemove_evidence.squat_capture_attempts(attempt_id) on delete cascade;

create function safemove_evidence.current_synthetic_consent(owner_id uuid) returns bigint
language sql stable set search_path = '' as $$
    select case when status = 'granted' and policy_version = safemove_evidence.assessment_policy()
                then event_id end
    from safemove_evidence.consent_events
    where user_id = owner_id and scope = 'assessment' and data_mode = 'synthetic'
    order by event_id desc limit 1;
$$;
revoke all on function safemove_evidence.current_synthetic_consent(uuid) from public, anon, authenticated, service_role;

-- R2 already revokes on withdrawal. A new synthetic grant also replaces the
-- earlier consent event, including for existing evidence consumers.
create function safemove_evidence.revoke_replaced_synthetic_grant() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    update safemove_evidence.squat_authorizations as s set state = 'revoked'
    from safemove_evidence.squat_capture_attempts as a
    where s.session_id = a.session_id and s.user_id = new.user_id and s.state = 'active'
      and a.consent_event_id <> new.event_id;
    return null;
end;
$$;
revoke all on function safemove_evidence.revoke_replaced_synthetic_grant() from public, anon, authenticated, service_role;
create trigger revoke_replaced_synthetic_grant after insert on safemove_evidence.consent_events
    for each row when (new.status = 'granted' and new.data_mode = 'synthetic')
    execute function safemove_evidence.revoke_replaced_synthetic_grant();

create function public.safemove_assessment_issuance_snapshot(owner_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('safety_revision', revision,
        'consent_event_id', safemove_evidence.current_synthetic_consent(owner_id))
    from safemove_evidence.safety_revisions where user_id = owner_id;
$$;

-- The server evaluates SAFE-GATE between the snapshot RPC and this write.
-- The owner lock serializes issuance with changes to consent and safety history.
create function public.safemove_issue_squat_assessment(
    owner_id uuid, safety_revision bigint, consent_event_id bigint, intake jsonb, decision jsonb
) returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
    locked_revision bigint;
    accepted_event bigint;
    checked_at timestamptz;
    session safemove_evidence.squat_authorizations;
    attempt safemove_evidence.squat_capture_attempts;
begin
    select revision into locked_revision from safemove_evidence.safety_revisions where user_id = owner_id for update;
    -- An urgent hold never issues authority. Serialize it against the latest
    -- owner revision so a concurrent intake write cannot suppress the hold.
    if decision->>'status' = 'urgent' then
        update safemove_evidence.safety_revisions set revision = revision + 1 where user_id = owner_id;
        update safemove_evidence.squat_authorizations as s set state = 'revoked'
        from safemove_evidence.squat_capture_attempts as a
        where s.session_id = a.session_id and s.user_id = owner_id and s.state = 'active';
        return null;
    end if;
    accepted_event := safemove_evidence.current_synthetic_consent(owner_id);
    if locked_revision is null or locked_revision is distinct from safety_revision
        or accepted_event is distinct from consent_event_id then
        raise sqlstate 'PT409' using message = 'stale_safety';
    end if;

    if ((decision->>'status') in ('eligible', 'caution') and (decision->'allowed_movements' ? 'squat')) is not true then
        update safemove_evidence.safety_revisions set revision = revision + 1 where user_id = owner_id;
        return null;
    end if;
    if accepted_event is null then
        raise sqlstate 'PT409' using message = 'consent_required';
    end if;

    checked_at := clock_timestamp();
    select s.* into session from safemove_evidence.squat_authorizations as s
    join safemove_evidence.squat_capture_attempts as a on a.session_id = s.session_id
    where s.user_id = owner_id and s.state = 'active' and s.expires_at > checked_at
      and s.safety_revision = locked_revision and s.safety_intake = intake
      and a.consent_event_id = accepted_event and a.decision = $5
      and not exists (select from safemove_evidence.squat_analyses as e where e.attempt_id = a.attempt_id);
    if found then
        select a.* into strict attempt from safemove_evidence.squat_capture_attempts as a where a.session_id = session.session_id;
    else
        update safemove_evidence.squat_authorizations as s set state = 'revoked'
        from safemove_evidence.squat_capture_attempts as a
        where s.session_id = a.session_id and s.user_id = owner_id and s.state = 'active';

        insert into safemove_evidence.squat_authorizations
            (user_id, safety_revision, data_mode, safety_intake, created_at, expires_at)
        values (owner_id, locked_revision, 'synthetic', intake, checked_at, checked_at + interval '15 minutes')
        returning * into session;
        insert into safemove_evidence.squat_capture_attempts (session_id, consent_event_id, decision)
        values (session.session_id, accepted_event, $5) returning * into attempt;
    end if;

    return jsonb_build_object('session_id', session.session_id, 'safety_decision_id', session.safety_decision_id,
        'attempt_id', attempt.attempt_id, 'movement', session.movement, 'variant', 'unloaded',
        'protocol', attempt.protocol, 'data_mode', session.data_mode, 'provenance', attempt.provenance,
        'expires_at', session.expires_at);
end;
$$;

-- A preflight is useful before processing. The insert trigger calls the same
-- check again, with the owner lock held through the evidence commit.
create function public.safemove_assessment_capture(owner_id uuid, reference jsonb, action text) returns void
language plpgsql security definer set search_path = '' as $$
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
      and a.protocol = reference->>'protocol';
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
        return;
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
    if exists (select from safemove_evidence.squat_analyses as e where e.attempt_id = attempt.attempt_id) then
        raise sqlstate 'PT409' using message = 'attempt_used';
    end if;
end;
$$;

create function safemove_evidence.check_squat_capture_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if new.data_mode = 'synthetic' or new.attempt_id is not null or exists (
        select from safemove_evidence.squat_capture_attempts where session_id = new.session_id
    ) then
        perform public.safemove_assessment_capture(new.user_id,
            jsonb_build_object('session_id', new.session_id, 'safety_decision_id', new.safety_decision_id,
                'attempt_id', new.attempt_id, 'movement', new.movement, 'data_mode', new.data_mode,
                'protocol', new.payload->>'protocol'), 'check');
        if new.measured_at < (select created_at from safemove_evidence.squat_authorizations where session_id = new.session_id)
            or new.analyzed_at > clock_timestamp() then
            raise check_violation using message = 'Capture timestamps are outside the authorization window';
        end if;
    end if;
    return new;
end;
$$;
create trigger check_squat_capture_write before insert on safemove_evidence.squat_analyses
    for each row execute function safemove_evidence.check_squat_capture_write();

revoke all on function safemove_evidence.check_squat_capture_write() from public, anon, authenticated, service_role;
revoke all on function public.safemove_assessment_issuance_snapshot(uuid),
    public.safemove_issue_squat_assessment(uuid,bigint,bigint,jsonb,jsonb),
    public.safemove_assessment_capture(uuid,jsonb,text) from public, anon, authenticated;
grant execute on function public.safemove_assessment_issuance_snapshot(uuid),
    public.safemove_issue_squat_assessment(uuid,bigint,bigint,jsonb,jsonb),
    public.safemove_assessment_capture(uuid,jsonb,text) to service_role;
