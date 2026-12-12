-- Run after the SafeMove migrations on a disposable database.
begin;

insert into auth.users (id) values
    ('00000000-0000-4000-8000-000000005001'), ('00000000-0000-4000-8000-000000005002');

set local role service_role;
do $$
declare
    owner constant uuid := '00000000-0000-4000-8000-000000005001';
    session_id constant uuid := '00000000-0000-4000-8000-000000005003';
    assessment constant jsonb := jsonb_build_object(
        'session_id', session_id, 'completed_at', now(), 'safety_status', 'eligible',
        'safety_reason_codes', array['synthetic'], 'allowed_movements', array['squat'], 'movements', '[]'::jsonb
    );
    report_reference uuid;
begin
    perform public.safemove_complete_assessment(owner, assessment, 'synthetic-report', null);
    select report_id into strict report_reference from public.assessment_sessions where id = session_id;
    if report_reference is null or report_reference = session_id then
        raise exception 'Completion did not produce a distinct report reference';
    end if;
    perform public.safemove_complete_assessment(owner, assessment, 'synthetic-report', null);
    if (select report_id from public.assessment_sessions where id = session_id) is distinct from report_reference then
        raise exception 'Completion retry changed the report reference';
    end if;
    perform set_config('test.safemove_report_id', report_reference::text, true);
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000005001","is_anonymous":false}', true);
do $$
begin
    if not exists (select from public.assessment_sessions
                   where report_id = current_setting('test.safemove_report_id')::uuid and completed_at is not null) then
        raise exception 'Owner cannot resolve the report';
    end if;
end;
$$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000005002","is_anonymous":false}', true);
do $$
begin
    if exists (select from public.assessment_sessions where report_id = current_setting('test.safemove_report_id')::uuid) then
        raise exception 'Foreign account can resolve another owner''s report';
    end if;
end;
$$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000005001","is_anonymous":true}', true);
do $$
begin
    if exists (select from public.assessment_sessions where report_id = current_setting('test.safemove_report_id')::uuid) then
        raise exception 'Anonymous account can resolve a report';
    end if;
end;
$$;

set local role anon;
do $$
begin
    if has_column_privilege(current_user, 'public.assessment_sessions', 'report_id', 'SELECT') then
        raise exception 'Signed-out callers have direct report reference access';
    end if;
end;
$$;

rollback;
