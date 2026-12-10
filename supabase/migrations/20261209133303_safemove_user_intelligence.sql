create type public.safemove_body_region as enum (
    'head', 'neck', 'shoulder', 'upper_arm', 'elbow', 'forearm', 'wrist', 'hand',
    'chest', 'abdomen', 'upper_back', 'lower_back', 'hip', 'groin', 'thigh',
    'knee', 'lower_leg', 'ankle', 'foot', 'other'
);
create type public.safemove_side as enum ('left', 'right', 'bilateral', 'midline', 'not_applicable', 'unknown');

create table public.user_profiles (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null unique references auth.users(id) on delete cascade,
    classification text not null check (classification in ('athlete', 'non_athlete')),
    age smallint not null check (age between 1 and 120),
    activity_level text not null check (activity_level in ('sedentary', 'light', 'moderate', 'high', 'very_high')),
    primary_sport text check (char_length(btrim(primary_sport)) between 1 and 120),
    training_experience text not null check (training_experience in ('none', 'beginner', 'intermediate', 'advanced')),
    training_days_per_week smallint not null check (training_days_per_week between 0 and 7),
    fitness_goals text[] not null default '{}' check (
        cardinality(fitness_goals) <= 10 and array_position(fitness_goals, null) is null
    ),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table public.injury_history (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    region public.safemove_body_region not null,
    injury_type text not null check (char_length(btrim(injury_type)) between 1 and 120),
    side public.safemove_side not null,
    injury_date date not null,
    recovery_status text not null check (recovery_status in ('recovering', 'recovered', 'ongoing', 'unknown')),
    professional_clearance_status text not null check (
        professional_clearance_status in ('cleared', 'cleared_with_restrictions', 'not_cleared', 'not_assessed', 'unknown')
    ),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint injury_date_at_entry check (injury_date <= (updated_at at time zone 'UTC')::date)
);
create index injury_history_user_created_idx on public.injury_history (user_id, created_at, id);

create table public.pain_logs (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    region public.safemove_body_region not null,
    side public.safemove_side not null,
    location_details text check (char_length(btrim(location_details)) between 1 and 120),
    intensity smallint not null check (intensity between 0 and 10),
    pain_type text not null check (pain_type in ('aching', 'sharp', 'burning', 'throbbing', 'tingling', 'cramping', 'other', 'unknown')),
    duration_minutes bigint not null check (duration_minutes >= 0),
    onset text not null check (onset in ('sudden', 'gradual', 'unknown')),
    progression text not null check (progression in ('improving', 'unchanged', 'worsening', 'fluctuating', 'unknown')),
    activity_related_symptoms jsonb not null check (
        jsonb_typeof(activity_related_symptoms) = 'object'
        and activity_related_symptoms ? 'timing'
        and (activity_related_symptoms ->> 'timing' in (
            'during_activity', 'after_activity', 'during_and_after_activity', 'unrelated', 'unknown'
        )) is true
        and (activity_related_symptoms - array['timing', 'activity', 'symptoms']) = '{}'::jsonb
        and coalesce(jsonb_typeof(activity_related_symptoms -> 'activity'), 'null') in ('string', 'null')
        and coalesce(jsonb_typeof(activity_related_symptoms -> 'symptoms'), 'null') in ('string', 'null')
        and coalesce(char_length(btrim(activity_related_symptoms ->> 'activity')) between 1 and 120, true)
        and coalesce(char_length(btrim(activity_related_symptoms ->> 'symptoms')) between 1 and 500, true)
    ),
    red_flags jsonb not null check (
        jsonb_typeof(red_flags) = 'object'
        and red_flags ?& array[
            'chest_pain', 'difficulty_breathing', 'fainting_or_loss_of_consciousness',
            'new_numbness_or_weakness', 'unable_to_bear_weight'
        ]
        and (red_flags - array[
            'chest_pain', 'difficulty_breathing', 'fainting_or_loss_of_consciousness',
            'new_numbness_or_weakness', 'unable_to_bear_weight'
        ]) = '{}'::jsonb
        and jsonb_typeof(red_flags -> 'chest_pain') in ('boolean', 'null')
        and jsonb_typeof(red_flags -> 'difficulty_breathing') in ('boolean', 'null')
        and jsonb_typeof(red_flags -> 'fainting_or_loss_of_consciousness') in ('boolean', 'null')
        and jsonb_typeof(red_flags -> 'new_numbness_or_weakness') in ('boolean', 'null')
        and jsonb_typeof(red_flags -> 'unable_to_bear_weight') in ('boolean', 'null')
    ),
    recorded_at timestamptz not null default now()
);
create index pain_logs_user_recorded_idx on public.pain_logs (user_id, recorded_at desc, id);

create function public.safemove_update_timestamp()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    new.updated_at := statement_timestamp();
    return new;
end;
$$;
revoke all on function public.safemove_update_timestamp() from public, anon, authenticated;

create trigger update_user_profile_timestamp before update on public.user_profiles
for each row execute function public.safemove_update_timestamp();
create trigger update_injury_timestamp before update on public.injury_history
for each row execute function public.safemove_update_timestamp();

-- Anonymous sign-ins use the authenticated role and still require an explicit check.
do $$
declare
    table_name text;
    owner_check constant text := $predicate$
        user_id = (select auth.uid())
        and not (select coalesce(auth.jwt() ->> 'is_anonymous' = 'true', false))
    $predicate$;
begin
    foreach table_name in array array['user_profiles', 'injury_history', 'pain_logs'] loop
        execute format('alter table public.%I enable row level security', table_name);
        execute format('revoke all on public.%I from public, anon, authenticated', table_name);
        execute format('grant select on public.%I to authenticated', table_name);
        execute format('create policy read_own on public.%I for select to authenticated using (%s)', table_name, owner_check);
        execute format('create policy insert_own on public.%I for insert to authenticated with check (%s)', table_name, owner_check);
    end loop;
    foreach table_name in array array['user_profiles', 'injury_history'] loop
        execute format(
            'create policy update_own on public.%I for update to authenticated using (%s) with check (%s)',
            table_name, owner_check, owner_check
        );
    end loop;
end;
$$;

grant insert (user_id, classification, age, activity_level, primary_sport,
              training_experience, training_days_per_week, fitness_goals)
    on public.user_profiles to authenticated;
grant update (classification, age, activity_level, primary_sport,
              training_experience, training_days_per_week, fitness_goals)
    on public.user_profiles to authenticated;
grant insert (user_id, region, injury_type, side, injury_date, recovery_status, professional_clearance_status)
    on public.injury_history to authenticated;
grant update (region, injury_type, side, injury_date, recovery_status, professional_clearance_status)
    on public.injury_history to authenticated;
grant insert (user_id, region, side, location_details, intensity, pain_type, duration_minutes,
              onset, progression, activity_related_symptoms, red_flags)
    on public.pain_logs to authenticated;

create function public.safemove_screening_history(since timestamptz)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
    select jsonb_build_object(
        'profile', (select to_jsonb(p) from public.user_profiles p where p.user_id = caller.user_id),
        'injuries', coalesce((
            select jsonb_agg(to_jsonb(i) order by i.created_at, i.id)
            from public.injury_history i where i.user_id = caller.user_id
        ), '[]'::jsonb),
        'recent_pain', coalesce((
            select jsonb_agg(to_jsonb(p) order by p.recorded_at desc, p.id)
            from public.pain_logs p where p.user_id = caller.user_id and p.recorded_at >= since
        ), '[]'::jsonb)
    )
    from (select auth.uid() as user_id) caller;
$$;
revoke all on function public.safemove_screening_history(timestamptz) from public, anon, authenticated;
grant execute on function public.safemove_screening_history(timestamptz) to authenticated;
