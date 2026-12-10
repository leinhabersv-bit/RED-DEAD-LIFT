alter table public.assessment_sessions add column completion_fingerprint text;
alter table public.movement_results alter column score type numeric;

alter table public.progress_records alter column plan_id drop not null;
alter table public.progress_records add column movement public.safemove_movement;
alter table public.progress_records add constraint progress_records_owner_fk
    foreign key (user_id) references auth.users(id) on delete cascade;
create index progress_records_user_recorded_idx on public.progress_records (user_id, recorded_at, id);

alter table public.safety_alerts
    add column source text not null default 'legacy'
        check (source in ('legacy', 'screening', 'pain_report', 'pain_trend', 'injury')),
    add column evidence_id uuid,
    add column acknowledged_at timestamptz check (acknowledged_at >= created_at);

-- One transaction for the assessment, all observations, and any screening alert.
create function public.safemove_complete_assessment(
    owner_id uuid, assessment jsonb, fingerprint text, alert jsonb
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
    assessment_id uuid := (assessment ->> 'session_id')::uuid;
    observed_at timestamptz := (assessment ->> 'completed_at')::timestamptz;
    status public.safemove_status := (assessment ->> 'safety_status')::public.safemove_status;
begin
    insert into public.assessment_sessions (
        id, user_id, safety_status, safety_reason_codes, allowed_movements,
        created_at, completed_at, completion_fingerprint
    ) values (
        assessment_id, owner_id, status,
        array(select jsonb_array_elements_text(assessment -> 'safety_reason_codes')),
        array(select jsonb_array_elements_text(assessment -> 'allowed_movements')::public.safemove_movement),
        observed_at, observed_at, fingerprint
    ) on conflict (id) do nothing;

    if not found then
        -- A concurrent retry waits on the unique key and then reads the committed fingerprint.
        if exists (
            select 1 from public.assessment_sessions as stored
            where stored.id = assessment_id and stored.user_id = owner_id
              and stored.completion_fingerprint = fingerprint
        ) then
            return;
        end if;
        raise unique_violation using message = 'This assessment ID is already in use.';
    end if;

    insert into public.movement_results (user_id, session_id, movement, score, observations, created_at)
    select owner_id, assessment_id, (result ->> 'movement')::public.safemove_movement,
           (result ->> 'score')::numeric, result - 'movement' - 'score', observed_at
    from jsonb_array_elements(assessment -> 'movements') as items(result);

    if alert is not null and alert <> 'null'::jsonb then
        insert into public.safety_alerts (
            id, user_id, session_id, safety_status, reason_codes, escalation_message, created_at, source
        ) values (
            (alert ->> 'id')::uuid, owner_id, assessment_id, status,
            array(select jsonb_array_elements_text(alert -> 'reason_codes')),
            alert ->> 'escalation_message', (alert ->> 'created_at')::timestamptz, 'screening'
        ) on conflict (id) do nothing;
    end if;
end;
$$;

revoke all on function public.safemove_complete_assessment(uuid, jsonb, text, jsonb)
from public, anon, authenticated;
grant execute on function public.safemove_complete_assessment(uuid, jsonb, text, jsonb) to service_role;
