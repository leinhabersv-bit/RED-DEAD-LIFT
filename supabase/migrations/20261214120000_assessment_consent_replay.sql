-- Request receipts are immutable and private. The event remains the revision
-- source. An old request can acknowledge its receipt but cannot append an event.
create table safemove_evidence.assessment_consent_receipts (
    request_id uuid primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    event_id bigint not null unique references safemove_evidence.consent_events(event_id) on delete cascade,
    request_payload jsonb not null
);
alter table safemove_evidence.assessment_consent_receipts enable row level security;
revoke all on safemove_evidence.assessment_consent_receipts from public, anon, authenticated, service_role;

create function safemove_evidence.assessment_consent_snapshot(owner_id uuid, mode text)
returns jsonb language sql stable set search_path = '' as $$
    select jsonb_build_object(
        'scope', 'assessment', 'data_mode', mode,
        'policy_version', safemove_evidence.assessment_policy(),
        'consent_revision', coalesce(latest.event_id, 0),
        'status', case
            when latest.status = 'withdrawn' then 'withdrawn'
            when latest.request_id is not null and latest.policy_version = safemove_evidence.assessment_policy()
                then 'granted'
            else 'unknown'
        end
    )
    from (select 1) as base left join lateral (
        select e.event_id, e.status, e.policy_version, r.request_id
        from safemove_evidence.consent_events e
        left join safemove_evidence.assessment_consent_receipts r
            on r.event_id = e.event_id and r.user_id = e.user_id
        where e.user_id = owner_id and e.scope = 'assessment' and e.data_mode = mode
        order by e.event_id desc limit 1
    ) latest on true;
$$;
revoke all on function safemove_evidence.assessment_consent_snapshot(uuid,text)
    from public, anon, authenticated, service_role;

create function public.safemove_assessment_consent_state(data_mode text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
    if auth.uid() is null or auth.jwt()->>'is_anonymous' is distinct from 'false' then
        raise insufficient_privilege;
    end if;
    if (data_mode in ('real','synthetic')) is not true then
        raise check_violation;
    end if;
    return safemove_evidence.assessment_consent_snapshot(auth.uid(), data_mode);
end;
$$;
revoke all on function public.safemove_assessment_consent_state(text)
    from public, anon, authenticated, service_role;
grant execute on function public.safemove_assessment_consent_state(text) to authenticated;

create function public.safemove_record_assessment_consent(
    request_id uuid, expected_consent_revision bigint, status text, policy_version text, scope text, data_mode text
) returns void language plpgsql security definer set search_path = '' as $$
declare
    actor uuid := auth.uid();
    current_policy text := safemove_evidence.assessment_policy();
    snapshot jsonb;
    receipt safemove_evidence.assessment_consent_receipts;
    new_event bigint;
    payload jsonb := jsonb_build_object(
        'expected_consent_revision', $2, 'status', $3,
        'policy_version', $4, 'scope', $5, 'data_mode', $6
    );
begin
    if actor is null or auth.jwt()->>'is_anonymous' is distinct from 'false' then
        raise insufficient_privilege;
    end if;
    if request_id is null or request_id = '00000000-0000-0000-0000-000000000000'::uuid
        or expected_consent_revision is null or expected_consent_revision < 0
        or (status in ('granted','withdrawn') and scope = 'assessment' and data_mode in ('real','synthetic')) is not true
        or policy_version is null or char_length(btrim(policy_version)) not between 1 and 120 then
        raise check_violation;
    end if;

    -- Same lock order as issuance, publication and intake changes.
    insert into safemove_evidence.safety_revisions (user_id, revision)
    values (actor, 1) on conflict (user_id) do nothing;
    perform 1 from safemove_evidence.safety_revisions where user_id = actor for update;

    select * into receipt from safemove_evidence.assessment_consent_receipts r where r.request_id = $1;
    if found then
        if receipt.user_id = actor and receipt.request_payload = payload then
            return;
        end if;
        raise sqlstate 'PT409' using message = 'consent_request_conflict';
    end if;

    snapshot := safemove_evidence.assessment_consent_snapshot(actor, data_mode);
    if expected_consent_revision <> (snapshot->>'consent_revision')::bigint then
        raise sqlstate 'PT409' using message = 'stale_consent';
    end if;
    if status = 'granted' then
        if policy_version is distinct from current_policy then
            raise sqlstate 'PT409' using message = 'consent_policy_changed';
        end if;
        if not exists (select 1 from public.user_profiles where user_id = actor) then
            raise sqlstate 'PT409' using message = 'consent_profile_required';
        end if;
    end if;

    insert into safemove_evidence.consent_events (user_id, status, policy_version, scope, data_mode)
    values (actor, status, current_policy, scope, data_mode) returning event_id into new_event;
    insert into safemove_evidence.assessment_consent_receipts (request_id, user_id, event_id, request_payload)
    values ($1, actor, new_event, payload) on conflict on constraint assessment_consent_receipts_pkey do nothing;
    if not found then
        -- A competing owner reserved this request ID. Roll back the event.
        raise sqlstate 'PT409' using message = 'consent_request_conflict';
    end if;
    if status = 'withdrawn' then
        update safemove_evidence.safety_revisions set revision = revision + 1 where user_id = actor;
        update safemove_evidence.squat_authorizations set state = 'revoked'
        where user_id = actor and state = 'active';
    end if;
end;
$$;
revoke all on function public.safemove_record_assessment_consent(uuid,bigint,text,text,text,text)
    from public, anon, authenticated, service_role;
grant execute on function public.safemove_record_assessment_consent(uuid,bigint,text,text,text,text)
    to authenticated;

-- The legacy RPC cannot distinguish a fresh choice from a replay.
revoke all on function public.safemove_assessment_consent(text,text,text,text)
    from public, anon, authenticated, service_role;

create or replace function safemove_evidence.current_synthetic_consent(owner_id uuid) returns bigint
language sql stable set search_path = '' as $$
    select (snapshot->>'consent_revision')::bigint
    from (select safemove_evidence.assessment_consent_snapshot(owner_id, 'synthetic') as snapshot) current
    where snapshot->>'status' = 'granted';
$$;

create or replace function safemove_evidence.require_assessment_consent() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
    locked_revision bigint;
begin
    if tg_op = 'UPDATE' then
        if new.state = 'active' and old.state <> 'active' then
            raise check_violation;
        end if;
        return new;
    end if;
    select revision into locked_revision from safemove_evidence.safety_revisions
        where user_id = new.user_id for update;
    if locked_revision is distinct from new.safety_revision
        or (safemove_evidence.assessment_consent_snapshot(new.user_id, new.data_mode)->>'status')
            is distinct from 'granted' then
        raise check_violation using message = 'Current assessment consent and revision required';
    end if;
    return new;
end;
$$;

-- Existing analyses and receipts stay readable. Active legacy authority has no
-- replay-safe proof of consent and must be reissued after a fresh explicit choice.
update safemove_evidence.squat_authorizations set state = 'revoked' where state = 'active';
