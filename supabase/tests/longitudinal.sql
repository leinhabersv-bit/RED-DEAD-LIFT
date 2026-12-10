-- Run as an administrator against a disposable database with the SafeMove migrations applied.
begin;

insert into auth.users (id) values
    ('00000000-0000-4000-8000-000000003001'), ('00000000-0000-4000-8000-000000003002');

set local role service_role;
do $$
declare
    owner_id constant uuid := '00000000-0000-4000-8000-000000003001';
    other_id constant uuid := '00000000-0000-4000-8000-000000003002';
    payload constant jsonb := '{
        "session_id":"00000000-0000-4000-8000-000000003003", "completed_at":"2026-12-01T12:00:00Z",
        "safety_status":"consult", "safety_reason_codes":["synthetic_screening"], "allowed_movements":[],
        "movements":[{"movement":"squat","score":91.125,"confidence":0.95},{"movement":"lunge","score":70}]
    }';
    alert constant jsonb := '{
        "id":"00000000-0000-4000-8000-000000003004", "reason_codes":["synthetic_screening"],
        "escalation_message":"Synthetic action", "created_at":"2026-12-01T12:00:00Z"
    }';
    invalid_payload jsonb;
begin
    perform public.safemove_complete_assessment(owner_id, payload, 'synthetic-v1', alert);
    perform public.safemove_complete_assessment(owner_id, payload, 'synthetic-v1', alert);
    if (select count(*) from public.assessment_sessions where user_id = owner_id) <> 1
        or (select count(*) from public.movement_results where user_id = owner_id) <> 2
        or (select count(*) from public.safety_alerts where user_id = owner_id) <> 1 then
        raise exception 'Assessment retry created duplicate rows';
    end if;
    if not exists (select from public.movement_results where user_id = owner_id
                   and movement = 'squat' and score = 91.125 and observations ->> 'confidence' = '0.95') then
        raise exception 'Assessment lost measurement precision';
    end if;
    begin
        perform public.safemove_complete_assessment(owner_id, payload, 'changed', alert);
        raise exception 'A changed payload reused a session ID';
    exception when unique_violation then null;
    end;
    begin
        perform public.safemove_complete_assessment(other_id, payload, 'synthetic-v1', alert);
        raise exception 'A second user reused an existing session ID';
    exception when unique_violation then null;
    end;
    invalid_payload := jsonb_set(payload, '{session_id}', '"00000000-0000-4000-8000-000000003005"'::jsonb);
    invalid_payload := jsonb_set(invalid_payload, '{movements,1,score}', '101'::jsonb);
    begin
        perform public.safemove_complete_assessment(owner_id, invalid_payload, 'invalid', null);
        raise exception 'An invalid movement was accepted';
    exception when check_violation then null;
    end;
    if exists (select from public.assessment_sessions where id = (invalid_payload ->> 'session_id')::uuid) then
        raise exception 'Assessment survived failed movement insertion';
    end if;
    insert into public.progress_records (user_id, completion_percent, movement)
    values (owner_id, 50, 'squat');
    update public.safety_alerts set acknowledged_at = '2026-12-02T12:00:00Z'
    where user_id = owner_id and id = (alert ->> 'id')::uuid and acknowledged_at is null;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000003001","is_anonymous":false}', true);
do $$
begin
    if (select count(*) from public.movement_results) <> 2
        or (select count(*) from public.safety_alerts where acknowledged_at is not null) <> 1
        or (select count(*) from public.progress_records where plan_id is null) <> 1 then
        raise exception 'The owner cannot read completed progress data';
    end if;
    begin
        perform public.safemove_complete_assessment(null, null, null, null);
        raise exception 'An authenticated client can call the server-only RPC';
    exception when insufficient_privilege then null;
    end;
    begin
        update public.safety_alerts set acknowledged_at = null;
        raise exception 'An authenticated client can write directly to the alert table';
    exception when insufficient_privilege then null;
    end;
end;
$$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000003002","is_anonymous":false}', true);
do $$
begin
    if exists (select from public.assessment_sessions) or exists (select from public.movement_results)
        or exists (select from public.safety_alerts) or exists (select from public.progress_records) then
        raise exception 'One user can see a second user''s longitudinal records';
    end if;
end;
$$;

rollback;
