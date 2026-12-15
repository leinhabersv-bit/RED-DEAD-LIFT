-- Disposable database only. Run after the atomic screening alert migration.
begin;

insert into auth.users (id) values
    ('00000000-0000-4000-8000-000000006001'), ('00000000-0000-4000-8000-000000006002');

set local role service_role;
do $$
declare
    first_owner constant uuid := '00000000-0000-4000-8000-000000006001';
    second_owner constant uuid := '00000000-0000-4000-8000-000000006002';
    first_session constant uuid := gen_random_uuid();
    second_session constant uuid := gen_random_uuid();
    payload jsonb := jsonb_build_object(
        'session_id', first_session, 'completed_at', now(), 'safety_status', 'consult',
        'safety_reason_codes', array['synthetic_screening'], 'allowed_movements', '[]'::jsonb,
        'movements', '[{"movement":"squat","score":75}]'::jsonb
    );
    alert jsonb := jsonb_build_object(
        'id', gen_random_uuid(), 'created_at', now(), 'reason_codes', array['synthetic_screening'],
        'escalation_message', 'Synthetic action'
    );
    receipt uuid;
begin
    if has_function_privilege('anon', 'public.safemove_complete_assessment(uuid,jsonb,text,jsonb)', 'EXECUTE')
       or has_function_privilege('authenticated', 'public.safemove_complete_assessment(uuid,jsonb,text,jsonb)', 'EXECUTE') then
        raise exception 'Browser role can execute the completion writer';
    end if;
    perform public.safemove_complete_assessment(first_owner, payload, 'first', alert);
    payload := payload || jsonb_build_object('session_id', second_session);
    begin
        perform public.safemove_complete_assessment(second_owner, payload, 'second', alert);
        raise exception 'A colliding alert was silently discarded';
    exception when unique_violation then null;
    end;
    if exists (select from public.assessment_sessions where id = second_session)
       or exists (select from public.movement_results where session_id = second_session)
       or exists (select from public.safety_alerts where session_id = second_session)
       or not exists (select from public.safety_alerts where id = (alert->>'id')::uuid
                      and user_id = first_owner and session_id = first_session) then
        raise exception 'Alert collision did not roll back atomically';
    end if;

    alert := alert || jsonb_build_object('id', gen_random_uuid());
    perform public.safemove_complete_assessment(second_owner, payload, 'second', alert);
    select report_id into strict receipt from public.assessment_sessions where id = second_session;
    perform public.safemove_complete_assessment(second_owner, payload, 'second', alert);
    if receipt is null or receipt is distinct from
        (select report_id from public.assessment_sessions where id = second_session and user_id = second_owner)
       or (select count(*) from public.movement_results where session_id = second_session) <> 1
       or (select count(*) from public.safety_alerts where session_id = second_session) <> 1 then
        raise exception 'An identical retry changed the receipt or row counts';
    end if;
    begin
        perform public.safemove_complete_assessment(second_owner, payload, 'second',
            alert || jsonb_build_object('escalation_message', 'Changed'));
        raise exception 'A changed screening alert was accepted on retry';
    exception when unique_violation then null;
    end;
end;
$$;
rollback;
