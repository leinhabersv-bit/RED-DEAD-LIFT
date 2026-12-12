-- One stable report reference per assessment. Existing completion inserts use the default.
-- The assessment owner RLS policy also controls reads of this reference.
alter table public.assessment_sessions
    add column report_id uuid not null default gen_random_uuid(),
    add constraint assessment_sessions_report_id_key unique (report_id),
    add constraint assessment_report_distinct_id check (report_id <> id);

create index assessment_sessions_completed_report_history_idx
    on public.assessment_sessions (user_id, completed_at desc, id desc)
    where completed_at is not null;

create index injury_history_report_date_idx
    on public.injury_history (user_id, injury_date desc, id desc);

create index safety_alerts_pending_report_idx
    on public.safety_alerts (user_id, safety_status desc, created_at desc, id desc)
    where acknowledged_at is null;
