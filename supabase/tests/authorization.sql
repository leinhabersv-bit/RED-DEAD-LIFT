-- Run as an administrator against a disposable database with the SafeMove migrations applied.
begin;

insert into auth.users (id) values
    ('00000000-0000-4000-8000-000000002001'), ('00000000-0000-4000-8000-000000002002');

insert into public.user_profiles (
    user_id, classification, age, activity_level, training_experience, training_days_per_week
)
select id, 'non_athlete', 28, 'moderate', 'beginner', 2
from auth.users where id in ('00000000-0000-4000-8000-000000002001', '00000000-0000-4000-8000-000000002002');

insert into public.injury_history (user_id, region, injury_type, side, injury_date, recovery_status, professional_clearance_status)
select user_id, 'wrist', 'synthetic', 'left', '2024-01-01', 'recovered', 'cleared'
from public.user_profiles where user_id in ('00000000-0000-4000-8000-000000002001', '00000000-0000-4000-8000-000000002002');

insert into public.pain_logs (
    user_id, region, side, intensity, pain_type, duration_minutes, onset, progression, activity_related_symptoms, red_flags
)
select user_id, 'wrist', 'left', 1, 'aching', 5, 'gradual', 'improving',
    '{"timing":"unrelated"}',
    '{"chest_pain":false,"difficulty_breathing":false,"fainting_or_loss_of_consciousness":false,
      "new_numbness_or_weakness":false,"unable_to_bear_weight":false}'
from public.user_profiles where user_id in ('00000000-0000-4000-8000-000000002001', '00000000-0000-4000-8000-000000002002');

insert into public.assessment_sessions (user_id, safety_status, safety_reason_codes, allowed_movements)
select user_id, 'caution', array['synthetic'], array['squat']::public.safemove_movement[]
from public.user_profiles where user_id in ('00000000-0000-4000-8000-000000002001', '00000000-0000-4000-8000-000000002002');

insert into public.movement_results (user_id, session_id, movement)
select user_id, id, 'squat'
from public.assessment_sessions where user_id in ('00000000-0000-4000-8000-000000002001', '00000000-0000-4000-8000-000000002002');

insert into public.recommendations (user_id, session_id, safety_status, movement, explanation)
select user_id, id, safety_status, 'squat', 'Synthetic recommendation'
from public.assessment_sessions where user_id in ('00000000-0000-4000-8000-000000002001', '00000000-0000-4000-8000-000000002002');

insert into public.practice_plans (user_id, recommendation_id, title, steps)
select user_id, id, 'Synthetic plan', '["synthetic"]'
from public.recommendations where user_id in ('00000000-0000-4000-8000-000000002001', '00000000-0000-4000-8000-000000002002');

insert into public.progress_records (user_id, plan_id, completion_percent)
select user_id, id, 20
from public.practice_plans where user_id in ('00000000-0000-4000-8000-000000002001', '00000000-0000-4000-8000-000000002002');

insert into public.safety_alerts (user_id, session_id, safety_status, reason_codes, escalation_message)
select user_id, id, safety_status, array['synthetic'], 'Synthetic alert'
from public.assessment_sessions where user_id in ('00000000-0000-4000-8000-000000002001', '00000000-0000-4000-8000-000000002002');

insert into public.reports (user_id, session_id, title, content)
select user_id, id, 'Synthetic report', '{}'
from public.assessment_sessions where user_id in ('00000000-0000-4000-8000-000000002001', '00000000-0000-4000-8000-000000002002');

insert into public.device_records (user_id, device_type)
select user_id, 'synthetic'
from public.user_profiles where user_id in ('00000000-0000-4000-8000-000000002001', '00000000-0000-4000-8000-000000002002');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000002001","is_anonymous":false}', true);

do $$
declare
    owner_id constant uuid := '00000000-0000-4000-8000-000000002001';
    other_id constant uuid := '00000000-0000-4000-8000-000000002002';
    table_name text;
    visible_rows integer;
    other_rows integer;
    history jsonb;
begin
    foreach table_name in array array[
        'user_profiles', 'injury_history', 'pain_logs', 'assessment_sessions', 'movement_results',
        'recommendations', 'practice_plans', 'progress_records', 'safety_alerts', 'reports', 'device_records'
    ] loop
        execute format('select count(*), count(*) filter (where user_id <> $1) from public.%I', table_name)
            into visible_rows, other_rows using owner_id;
        if visible_rows <> 1 or other_rows <> 0 then
            raise exception 'Unexpected visible rows in %', table_name;
        end if;
    end loop;

    update public.user_profiles set age = 29 where user_id = other_id;
    if found then raise exception 'Cross-user profile update succeeded'; end if;
    update public.injury_history set injury_type = 'updated own injury' where user_id = owner_id;
    if not found then raise exception 'Own injury update failed'; end if;

    begin
        insert into public.injury_history (user_id, region, injury_type, side, injury_date, recovery_status, professional_clearance_status)
        values (other_id, 'wrist', 'cross-user test', 'left', '2024-01-01', 'ongoing', 'not_assessed');
        raise exception 'Cross-user injury insert succeeded';
    exception when insufficient_privilege then null;
    end;
    begin
        update public.injury_history set user_id = other_id where user_id = owner_id;
        raise exception 'Ownership transfer succeeded';
    exception when insufficient_privilege then null;
    end;
    begin
        update public.pain_logs set recorded_at = now() - interval '2 days' where user_id = owner_id;
        raise exception 'Pain timestamp modification succeeded';
    exception when insufficient_privilege then null;
    end;
    begin
        update public.assessment_sessions set safety_status = 'eligible' where user_id = owner_id;
        raise exception 'User modified a generated safety outcome';
    exception when insufficient_privilege then null;
    end;

    history := public.safemove_screening_history(now() - interval '1 hour');
    if history -> 'profile' ->> 'user_id' is distinct from owner_id::text
        or jsonb_array_length(history -> 'injuries') <> 1
        or jsonb_array_length(history -> 'recent_pain') <> 1
        or history -> 'injuries' -> 0 ->> 'user_id' is distinct from owner_id::text
        or history -> 'recent_pain' -> 0 ->> 'user_id' is distinct from owner_id::text then
        raise exception 'Screening history returned incorrect ownership or row counts';
    end if;
end;
$$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000002001","is_anonymous":true}', true);
do $$
begin
    if exists (select 1 from public.user_profiles)
        or public.safemove_screening_history(now()) -> 'profile' <> 'null'::jsonb then
        raise exception 'Anonymous sign-in exposed a profile';
    end if;
end;
$$;

reset role;
set local role anon;
do $$
begin
    begin
        perform 1 from public.user_profiles;
        raise exception 'Unauthenticated user read profiles';
    exception when insufficient_privilege then null;
    end;
    begin
        perform public.safemove_screening_history(now());
        raise exception 'Unauthenticated user called the history RPC';
    exception when insufficient_privilege then null;
    end;
end;
$$;

reset role;
set local role service_role;
do $$
declare
    owner_id constant uuid := '00000000-0000-4000-8000-000000002001';
    other_id constant uuid := '00000000-0000-4000-8000-000000002002';
    session_id uuid;
    blocked_status public.safemove_status;
begin
    select id into session_id from public.assessment_sessions where user_id = other_id;
    begin
        insert into public.movement_results (user_id, session_id, movement) values (owner_id, session_id, 'jump');
        raise exception 'Cross-user foreign key accepted';
    exception when foreign_key_violation then null;
    end;

    foreach blocked_status in array array['consult', 'urgent']::public.safemove_status[] loop
        insert into public.assessment_sessions (user_id, safety_status, safety_reason_codes)
        values (owner_id, blocked_status, array['synthetic']) returning id into session_id;
        begin
            insert into public.recommendations (user_id, session_id, safety_status, movement, explanation)
            values (owner_id, session_id, blocked_status, 'jump', 'Must be rejected');
            raise exception 'Recommendation accepted for %', blocked_status;
        exception when check_violation then null;
        end;
        begin
            insert into public.recommendations (user_id, session_id, safety_status, movement, explanation)
            values (owner_id, session_id, 'eligible', 'jump', 'Cannot override session status');
            raise exception 'Recommendation accepted with a falsified safety status';
        exception when foreign_key_violation then null;
        end;
    end loop;
end;
$$;

rollback;
