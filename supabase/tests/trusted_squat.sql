-- Run on a disposable database after the SafeMove migrations. All fixtures roll back.
begin;

insert into auth.users (id) values
    ('00000000-0000-4000-8000-000000004001'), ('00000000-0000-4000-8000-000000004002');

insert into public.user_profiles (
    user_id, classification, age, activity_level, training_experience, training_days_per_week
) select id, 'non_athlete', 28, 'moderate', 'beginner', 2 from auth.users
  where id in ('00000000-0000-4000-8000-000000004001', '00000000-0000-4000-8000-000000004002');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000004001","is_anonymous":false}', true);
select public.safemove_record_assessment_consent(
    gen_random_uuid(), 0, 'granted','assessment-v1','assessment','synthetic');
set local role service_role;
do $$
declare
    owner constant uuid := '00000000-0000-4000-8000-000000004001';
    other_owner constant uuid := '00000000-0000-4000-8000-000000004002';
    alert_id constant uuid := '00000000-0000-4000-8000-000000004003';
    reference jsonb;
    assessment jsonb;
    session_id uuid;
    decision_id uuid;
    analysis_id uuid;
    issued jsonb;
    collision_session uuid;
    payload constant jsonb := '{"source":"synthetic_fixture","protocol":"bodyweight_v1","score":82.5,"confidence":0.94}';
    alert constant jsonb := jsonb_build_object(
        'id', alert_id, 'reason_codes', array['synthetic_caution'],
        'escalation_message', 'Synthetic caution action.', 'created_at', now()
    );
begin
    for second in 0..1 loop
        issued := public.safemove_issue_squat_assessment(owner, 1,
            (public.safemove_assessment_issuance_snapshot(owner)->>'consent_event_id')::bigint,
            '{}', '{"status":"caution","allowed_movements":["squat"]}');
        session_id := (issued->>'session_id')::uuid;
        decision_id := (issued->>'safety_decision_id')::uuid;

        -- Seed as the migration owner now that R4 removes direct service writes.
        reset role;
        insert into safemove_evidence.squat_analyses
            (user_id, session_id, safety_decision_id, attempt_id, data_mode, measured_at, analyzed_at, payload)
        values (owner, session_id, decision_id, (issued->>'attempt_id')::uuid,
                'synthetic', clock_timestamp(), clock_timestamp(), payload)
        returning squat_analyses.analysis_id into analysis_id;
        set local role service_role;

        reference := jsonb_build_object('session_id', session_id, 'analysis_id', analysis_id,
                                       'safety_decision_id', decision_id, 'data_mode', 'synthetic');
        assessment := jsonb_build_object(
            'session_id', session_id, 'analysis_id', analysis_id, 'completed_at', now(), 'observation_status', 'measured',
            'safety_status', 'caution', 'safety_reason_codes', array['synthetic_caution'], 'allowed_movements', array['squat'],
            'movements', jsonb_build_array(jsonb_build_object('movement', 'squat', 'score', 82.5))
        );

        if second = 0 then
            if public.safemove_squat_evidence(owner, reference) #>> '{analysis,score}' is distinct from '82.5'
                or public.safemove_squat_evidence(other_owner, reference) is not null
                or public.safemove_squat_evidence(owner, reference || jsonb_build_object('analysis_id', gen_random_uuid())) is not null
                or public.safemove_squat_evidence(owner, reference || '{"data_mode":"real"}') is not null then
                raise exception 'Evidence scope failed';
            end if;
            begin
                set local role safemove_squat_publisher;
                perform safemove_evidence.publish_synthetic_squat(owner, issued ||
                    jsonb_build_object('user_id', owner, 'analysis_id', analysis_id));
                raise exception 'A legacy analysis was assigned a publication receipt';
            exception when sqlstate 'PT409' then
                if sqlerrm <> 'attempt_used' then
                    raise;
                end if;
            end;
            begin
                reset role;
                insert into safemove_evidence.squat_analyses
                    (user_id, session_id, safety_decision_id, attempt_id, data_mode, measured_at, payload)
                values (other_owner, session_id, decision_id, (issued->>'attempt_id')::uuid, 'synthetic', now(), payload);
                raise exception 'An analysis was linked to another owner';
            exception when sqlstate 'PT404' then null;
            end;
            set local role service_role;
            perform public.safemove_complete_trusted_squat(owner, reference, assessment, 'synthetic', alert);
            perform public.safemove_complete_trusted_squat(owner, reference, assessment, 'synthetic', alert);
        else
            collision_session := session_id;
            begin
                perform public.safemove_complete_trusted_squat(owner, reference, assessment, 'synthetic-second', alert);
                raise exception 'A foreign alert receipt was accepted';
            exception when unique_violation then null;
            end;
            begin
                perform public.safemove_complete_trusted_squat(owner, reference,
                    jsonb_set(assessment, '{movements,0,score}', '101'), 'invalid-result', null);
                raise exception 'An invalid observation was accepted';
            exception when check_violation then null;
            end;
            update public.user_profiles set age = 29 where user_id = owner;
            if public.safemove_squat_evidence(owner, reference) ->> 'current_revision' <> '2' then
                raise exception 'Intake did not advance the safety revision';
            end if;
            begin
                perform public.safemove_complete_trusted_squat(owner, reference, assessment, 'stale', null);
                raise exception 'A stale safety revision was accepted';
            exception when sqlstate 'PT409' then null;
            end;
        end if;
    end loop;

    if (select count(*) from public.assessment_sessions where user_id = owner and observation_status = 'measured') <> 1
        or (select count(*) from public.movement_results where user_id = owner) <> 1
        or (select count(*) from public.safety_alerts where user_id = owner) <> 1
        or exists (select 1 from public.assessment_sessions where id = collision_session) then
        raise exception 'Completion was not atomic or retry-safe';
    end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000004001","is_anonymous":false}', true);
do $$
begin
    perform public.safemove_record_assessment_consent(gen_random_uuid(),
        (public.safemove_assessment_consent_state('synthetic')->>'consent_revision')::bigint,
        'withdrawn','assessment-v1','assessment','synthetic');
    if has_schema_privilege(current_user, 'safemove_evidence', 'USAGE')
        or has_function_privilege(current_user, 'public.safemove_squat_evidence(uuid,jsonb)', 'EXECUTE')
        or has_function_privilege(current_user, 'public.safemove_complete_trusted_squat(uuid,jsonb,jsonb,text,jsonb)', 'EXECUTE')
        or has_function_privilege('anon', 'public.safemove_squat_evidence(uuid,jsonb)', 'EXECUTE') then
        raise exception 'Private evidence is exposed to browser roles';
    end if;
    if (select count(*) from public.assessment_sessions where analysis_id is not null) <> 1 then
        raise exception 'The owner cannot read their own receipt';
    end if;
end;
$$;

rollback;
