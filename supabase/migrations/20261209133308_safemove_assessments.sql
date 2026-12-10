create type public.safemove_status as enum ('eligible', 'caution', 'consult', 'urgent');
create type public.safemove_movement as enum ('squat', 'lunge', 'running', 'jump', 'deadlift');

create table public.assessment_sessions (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    safety_status public.safemove_status not null,
    safety_reason_codes text[] not null check (cardinality(safety_reason_codes) > 0),
    allowed_movements public.safemove_movement[] not null default '{}',
    created_at timestamptz not null default now(),
    completed_at timestamptz check (completed_at >= created_at),
    unique (user_id, id),
    unique (user_id, id, safety_status),
    check (safety_status in ('eligible', 'caution') or cardinality(allowed_movements) = 0)
);
create index assessment_sessions_user_created_idx on public.assessment_sessions (user_id, created_at desc);

-- The deadlift movement denotes an unloaded hip hinge throughout the prototype.
create table public.movement_results (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null,
    session_id uuid not null,
    movement public.safemove_movement not null,
    score numeric(5, 2) check (score between 0 and 100),
    observations jsonb not null default '{}' check (jsonb_typeof(observations) = 'object'),
    created_at timestamptz not null default now(),
    foreign key (user_id, session_id) references public.assessment_sessions(user_id, id) on delete cascade,
    unique (user_id, session_id, movement)
);

create table public.recommendations (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null,
    session_id uuid not null,
    safety_status public.safemove_status not null check (safety_status in ('eligible', 'caution')),
    movement public.safemove_movement not null,
    explanation text not null check (btrim(explanation) <> ''),
    created_at timestamptz not null default now(),
    foreign key (user_id, session_id, safety_status)
        references public.assessment_sessions(user_id, id, safety_status) on delete cascade,
    unique (user_id, id)
);
create index recommendations_session_idx on public.recommendations (user_id, session_id, safety_status);

create table public.practice_plans (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null,
    recommendation_id uuid not null,
    title text not null check (btrim(title) <> ''),
    steps jsonb not null check (jsonb_typeof(steps) = 'array' and steps <> '[]'::jsonb),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    foreign key (user_id, recommendation_id) references public.recommendations(user_id, id) on delete cascade,
    unique (user_id, id)
);
create index practice_plans_recommendation_idx on public.practice_plans (user_id, recommendation_id);
create trigger update_practice_plan_timestamp before update on public.practice_plans
for each row execute function public.safemove_update_timestamp();

create table public.progress_records (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null,
    plan_id uuid not null,
    completion_percent smallint not null check (completion_percent between 0 and 100),
    notes text,
    recorded_at timestamptz not null default now(),
    foreign key (user_id, plan_id) references public.practice_plans(user_id, id) on delete cascade
);
create index progress_records_plan_recorded_idx on public.progress_records (user_id, plan_id, recorded_at desc);

create table public.safety_alerts (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    session_id uuid,
    safety_status public.safemove_status not null check (safety_status <> 'eligible'),
    reason_codes text[] not null check (cardinality(reason_codes) > 0),
    escalation_message text not null check (btrim(escalation_message) <> ''),
    created_at timestamptz not null default now(),
    foreign key (user_id, session_id, safety_status)
        references public.assessment_sessions(user_id, id, safety_status) on delete cascade
);
create index safety_alerts_session_idx on public.safety_alerts (user_id, session_id, safety_status);
create index safety_alerts_user_created_idx on public.safety_alerts (user_id, created_at desc);

create table public.reports (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null,
    session_id uuid not null,
    title text not null check (btrim(title) <> ''),
    content jsonb not null check (jsonb_typeof(content) = 'object'),
    created_at timestamptz not null default now(),
    foreign key (user_id, session_id) references public.assessment_sessions(user_id, id) on delete cascade
);
create index reports_session_idx on public.reports (user_id, session_id);

create table public.device_records (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    device_type text not null check (char_length(btrim(device_type)) between 1 and 120),
    label text check (char_length(btrim(label)) between 1 and 120),
    created_at timestamptz not null default now()
);
create index device_records_user_created_idx on public.device_records (user_id, created_at desc);

do $$
declare
    table_name text;
    owner_check constant text := $predicate$
        user_id = (select auth.uid())
        and not (select coalesce(auth.jwt() ->> 'is_anonymous' = 'true', false))
    $predicate$;
begin
    foreach table_name in array array[
        'assessment_sessions', 'movement_results', 'recommendations', 'practice_plans',
        'progress_records', 'safety_alerts', 'reports', 'device_records'
    ] loop
        execute format('alter table public.%I enable row level security', table_name);
        execute format('revoke all on public.%I from public, anon, authenticated', table_name);
        execute format('grant select on public.%I to authenticated', table_name);
        execute format('grant select, insert, update, delete on public.%I to service_role', table_name);
        execute format('create policy read_own on public.%I for select to authenticated using (%s)', table_name, owner_check);
    end loop;
end;
$$;
