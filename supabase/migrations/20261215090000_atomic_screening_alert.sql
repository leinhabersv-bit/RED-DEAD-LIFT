-- Preserve the existing service-only grants and trusted squat wrapper.
-- Only a session retry may reuse a receipt. An alert collision must abort the entire write.
create or replace function public.safemove_complete_assessment(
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

    if found then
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
            );
        end if;
    elsif not exists (
        select from public.assessment_sessions as stored
        where stored.id = assessment_id and stored.user_id = owner_id
          and stored.completion_fingerprint = fingerprint and stored.safety_status = status
    ) then
        raise unique_violation using message = 'This assessment ID is already in use.';
    elsif alert is not null and alert <> 'null'::jsonb and not exists (
        select from public.safety_alerts as stored
        where stored.id = (alert ->> 'id')::uuid and stored.user_id = owner_id
          and stored.session_id = assessment_id and stored.source = 'screening'
          and stored.safety_status = status and to_jsonb(stored.reason_codes) = alert -> 'reason_codes'
          and stored.escalation_message = alert ->> 'escalation_message'
    ) then
        raise unique_violation using message = 'This screening alert receipt is missing or differs.';
    end if;
end;
$$;
