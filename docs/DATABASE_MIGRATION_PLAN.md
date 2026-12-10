# SafeMove database migration plan

**Review-only design proposal. The SQL below is non-executable documentation.**
P2 owns all files under `supabase/migrations/`. These fenced SQL excerpts
are for review and must stay out of an executable migration directory until
P2 approves and validates them. No migration or live project change is part
of Milestone 7C.

## Proposed order

| Review unit | Contents | Release gate |
| --- | --- | --- |
| 1. Core | Private schema, domains, auth-linked profiles, consent, injury, pain, wearable, safety, and sessions | Include enabled and forced RLS and restrictive grants in the same transaction as the tables. Keep the schema outside the Data API exposure list. |
| 2. Results | Baselines and sources, analysis, findings, forecasts, exposure, recommendations, reassessments, alerts, and report metadata | Create constraints and owner-leading indexes with the corresponding tables. Add the circular safety-session FK after both tables exist. Apply restrictive access before commit. |
| 3. Access and writers | Verify grants and policies, implement narrowly scoped writer transactions, verify trusted source IDs and state transitions | Stage owner-read and input-append grants only after clean-reset, negative permission, and role inventory tests pass. Review Data API exposure as a separate decision. |
| 4. Private report storage | Provision a private, bounded PDF bucket through approved Storage operations. Apply the restrictive object policy and test the authorized broker. | Keep delivery disabled until the object policy, metadata linkage and cleanup are verified. |
| 5. Local fixtures | Synthetic Auth identities, data, and objects in an isolated local seed/test step after policies | Lab-only. Exercise real roles and both accounts. A subsequent clean reset must reproduce the same result. |

Units 1 and 2 may ship together as one transaction. The combined sketch below
illustrates this option. If split, include equivalent deny-by-default protection
within each transaction. A migration revision never publishes personal tables
before RLS and grants. Keep worker credentials and shared handlers out of these
migrations until P2, P5, and affected owners approve them.

## Proposed SQL for review

### Schema, user input, and safety

```sql
begin;
create schema safemove;
revoke all on schema safemove from public, anon, authenticated, service_role;
alter default privileges in schema safemove
  revoke all on tables from public, anon, authenticated, service_role;
alter default privileges in schema safemove
  revoke execute on functions from public, anon, authenticated, service_role;

create type safemove.movement as enum ('squat','lunge','running','jump','deadlift');
create type safemove.origin as enum ('observed','estimated','predicted');
create type safemove.mode as enum ('real','synthetic');
create type safemove.safety_status as enum ('eligible','caution','consult','urgent');
create type safemove.side as enum ('left','right','bilateral','midline','unknown');
create domain safemove.confidence as numeric check (value between 0 and 1);
create domain safemove.score as numeric check (value between 0 and 100);
create domain safemove.nonnegative as numeric check (value >= 0 and value < 'Infinity'::numeric);
create domain safemove.wire_text as text check (char_length(value) between 1 and 4000 and btrim(value) <> '');

create table safemove.profiles (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete restrict,
  classification text not null check (classification in ('athlete','non_athlete')),
  experience_months integer check (experience_months >= 0),
  sessions_per_week safemove.nonnegative,
  language text not null check (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$' and char_length(language) <= 35),
  preferred_movements safemove.movement[] not null default '{}'
    check (array_position(preferred_movements, null) is null),
  wearable_availability text check (wearable_availability in ('available','unavailable','unknown')),
  updated_at timestamptz not null default now(),
  data_mode safemove.mode not null,
  retention_days integer check (retention_days > 0),
  deletion_requested_at timestamptz
);

create table safemove.profile_sports (
  user_id uuid not null references safemove.profiles on delete cascade,
  sport safemove.wire_text not null check (char_length(sport) <= 120),
  position integer not null check (position >= 0),
  primary key (user_id, sport),
  unique (user_id, position)
);

create table safemove.consent_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  event_no bigint generated always as identity unique,
  status text not null check (status in ('granted','declined','withdrawn','unknown')),
  policy_version safemove.wire_text not null,
  recorded_at timestamptz not null default now()
);
create index consent_owner_latest on safemove.consent_events (user_id, event_no desc);

create table safemove.injuries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references safemove.profiles on delete cascade,
  region safemove.wire_text not null, side safemove.side not null, detail safemove.wire_text,
  injury_type safemove.wire_text not null,
  recovery_status text not null check (recovery_status in ('active','recovering','resolved','unknown')),
  occurred_at timestamptz, recorded_at timestamptz not null default now(),
  data_mode safemove.mode not null
);
create index injury_owner_latest on safemove.injuries (user_id, recorded_at desc, id desc);

create table safemove.pain_assessments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references safemove.profiles on delete cascade,
  region safemove.wire_text not null, side safemove.side not null, detail safemove.wire_text,
  intensity smallint not null check (intensity between 0 and 10),
  duration_hours safemove.nonnegative,
  trend text not null check (trend in ('improving','unchanged','worsening','unknown')),
  persistent boolean, measured_at timestamptz not null, recorded_at timestamptz not null default now(),
  data_mode safemove.mode not null,
  unique (user_id,id)
);
create index pain_owner_latest on safemove.pain_assessments (user_id, measured_at desc, id desc);

create table safemove.wearable_summaries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  source_kind text not null check (source_kind in ('manual','imported','synthetic')),
  source_name safemove.wire_text, measured_at timestamptz not null,
  steps bigint check (steps >= 0),
  activity_seconds safemove.nonnegative, heart_rate_bpm safemove.nonnegative,
  resting_heart_rate_bpm safemove.nonnegative, sleep_seconds safemove.nonnegative,
  recovery_indicator safemove.wire_text, data_mode safemove.mode not null,
  check (source_kind <> 'synthetic' or data_mode = 'synthetic'),
  unique (user_id,id)
);
create index wearable_owner_latest on safemove.wearable_summaries (user_id, measured_at desc, id desc);

create table safemove.safety_decisions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  session_id uuid,
  status safemove.safety_status not null,
  assessed_at timestamptz not null default now(),
  permitted_movements safemove.movement[] not null,
  restricted_movements safemove.movement[] not null,
  restrictions jsonb not null check (jsonb_typeof(restrictions) = 'array'),
  reasons safemove.wire_text[] not null
    check (cardinality(reasons) >= 1 and array_position(reasons, null) is null),
  referral jsonb check (jsonb_typeof(referral) = 'object'),
  critical_information_complete boolean not null,
  data_mode safemove.mode not null,
  unique (user_id,id),
  check (array_position(permitted_movements, null) is null
    and array_position(restricted_movements, null) is null
    and not (permitted_movements && restricted_movements)),
  check ((status in ('consult','urgent') and cardinality(permitted_movements) = 0 and referral is not null)
      or (status in ('eligible','caution') and cardinality(permitted_movements) > 0
          and critical_information_complete))
);
create index safety_owner_session_latest on safemove.safety_decisions (user_id, session_id, assessed_at desc, id desc);

create table safemove.assessment_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  movement safemove.movement not null,
  entry_safety_id uuid not null,
  status text not null check (status in ('created','in_progress','completed','cancelled')),
  created_at timestamptz not null default now(), started_at timestamptz, ended_at timestamptz,
  data_mode safemove.mode not null,
  unique (user_id,id), unique (user_id,id,movement),
  foreign key (user_id,entry_safety_id) references safemove.safety_decisions (user_id,id)
    deferrable initially deferred,
  check (started_at >= created_at and ended_at >= created_at and ended_at >= started_at),
  check ((status = 'created' and started_at is null and ended_at is null)
      or (status = 'in_progress' and started_at is not null and ended_at is null)
      or (status = 'completed' and started_at is not null and ended_at is not null)
      or (status = 'cancelled' and ended_at is not null))
);
alter table safemove.safety_decisions add constraint safety_session_owner
  foreign key (user_id,session_id) references safemove.assessment_sessions (user_id,id)
  deferrable initially deferred;
create index session_owner_latest on safemove.assessment_sessions (user_id, created_at desc, id desc);
create index session_entry_safety on safemove.assessment_sessions (user_id, entry_safety_id);
```

### Analysis, coaching, and reports

```sql
create table safemove.movement_baselines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  movement safemove.movement not null, measured_at timestamptz not null,
  score_value safemove.score, score_confidence safemove.confidence,
  score_origin safemove.origin check (score_origin in ('observed','estimated')),
  angles jsonb not null check (jsonb_typeof(angles) = 'array'),
  data_mode safemove.mode not null,
  unique (user_id,id,movement),
  check (score_origin is not null or (score_value is null and score_confidence is null))
);
create index baseline_owner_latest on safemove.movement_baselines (user_id,movement,measured_at desc,id desc);

create table safemove.baseline_sources (
  user_id uuid not null references safemove.profiles on delete cascade,
  baseline_id uuid not null, session_id uuid not null, movement safemove.movement not null,
  position integer not null check (position >= 0),
  primary key (user_id,baseline_id,session_id), unique (user_id,baseline_id,position),
  foreign key (user_id,baseline_id,movement) references safemove.movement_baselines (user_id,id,movement)
    on delete cascade,
  foreign key (user_id,session_id,movement) references safemove.assessment_sessions (user_id,id,movement)
    deferrable initially deferred
);
create index baseline_source_session on safemove.baseline_sources (user_id,session_id);

create table safemove.movement_analyses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  session_id uuid not null, movement safemove.movement not null, safety_id uuid not null,
  baseline_id uuid, wearable_id uuid, pain_id uuid,
  analyzed_at timestamptz not null, data_mode safemove.mode not null,
  outcome text not null check (outcome in ('measured','abstained')),
  confidence safemove.confidence, repetitions integer check (repetitions >= 0),
  score_value safemove.score, score_confidence safemove.confidence,
  score_origin safemove.origin check (score_origin in ('observed','estimated')),
  stability_value safemove.score, stability_confidence safemove.confidence,
  stability_origin safemove.origin check (stability_origin in ('observed','estimated')),
  phases jsonb not null default '[]' check (jsonb_typeof(phases) = 'array'),
  angles jsonb not null default '[]' check (jsonb_typeof(angles) = 'array'),
  reason safemove.wire_text, retry_hint safemove.wire_text,
  unique (user_id,id), unique (user_id,id,movement), unique (user_id,id,session_id,movement),
  foreign key (user_id,session_id,movement) references safemove.assessment_sessions (user_id,id,movement)
    deferrable initially deferred,
  foreign key (user_id,safety_id) references safemove.safety_decisions (user_id,id)
    deferrable initially deferred,
  foreign key (user_id,baseline_id,movement) references safemove.movement_baselines (user_id,id,movement)
    deferrable initially deferred,
  foreign key (user_id,wearable_id) references safemove.wearable_summaries (user_id,id)
    deferrable initially deferred,
  foreign key (user_id,pain_id) references safemove.pain_assessments (user_id,id)
    deferrable initially deferred,
  check (score_origin is not null or (score_value is null and score_confidence is null)),
  check (stability_origin is not null or (stability_value is null and stability_confidence is null)),
  check ((outcome = 'measured' and confidence is not null and reason is null and retry_hint is null)
      or (outcome = 'abstained' and reason is not null and score_origin is null
          and stability_origin is null and repetitions is null and phases = '[]' and angles = '[]'))
);
create index analysis_owner_latest on safemove.movement_analyses (user_id,analyzed_at desc,id desc);
create index analysis_session_latest on safemove.movement_analyses (user_id,session_id,analyzed_at desc,id desc);
create index analysis_safety_ref on safemove.movement_analyses (user_id,safety_id);
create index analysis_baseline_ref on safemove.movement_analyses (user_id,baseline_id) where baseline_id is not null;
create index analysis_wearable_ref on safemove.movement_analyses (user_id,wearable_id) where wearable_id is not null;
create index analysis_pain_ref on safemove.movement_analyses (user_id,pain_id) where pain_id is not null;

create table safemove.movement_findings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  analysis_id uuid not null,
  category text not null check (category in
    ('deviation','bilateral_asymmetry','stability','kinetic_chain','deterioration','cross_movement')),
  observation safemove.wire_text not null, explanation safemove.wire_text not null,
  frame_indices integer[] not null
    check (0 <= all (frame_indices) and array_position(frame_indices,null) is null),
  confidence safemove.confidence, origin safemove.origin not null check (origin in ('observed','estimated')),
  foreign key (user_id,analysis_id) references safemove.movement_analyses (user_id,id) on delete cascade
);
create index finding_analysis on safemove.movement_findings (user_id,analysis_id,id);

create table safemove.movement_forecasts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  analysis_id uuid not null,
  generated_at timestamptz not null, data_mode safemove.mode not null,
  outcome text not null check (outcome in ('predicted','abstained')),
  horizon_ms integer not null check (horizon_ms between 1 and 5000),
  points jsonb not null default '[]' check (jsonb_typeof(points) = 'array'),
  deterioration jsonb check (jsonb_typeof(deterioration) = 'object'
    and (deterioration->>'origin') is not distinct from 'predicted'),
  confidence safemove.confidence, reason safemove.wire_text,
  foreign key (user_id,analysis_id) references safemove.movement_analyses (user_id,id)
    deferrable initially deferred,
  check ((outcome = 'predicted' and points <> '[]' and confidence is not null and reason is null)
      or (outcome = 'abstained' and points = '[]' and deterioration is null and reason is not null))
);
create index forecast_analysis_latest on safemove.movement_forecasts (user_id,analysis_id,generated_at desc,id desc);

create table safemove.movement_exposures (
  user_id uuid not null references safemove.profiles on delete cascade,
  analysis_id uuid not null, movement safemove.movement not null,
  window_start timestamptz not null, window_end timestamptz not null check (window_end > window_start),
  repetition_count integer check (repetition_count >= 0), active_seconds safemove.nonnegative,
  origin safemove.origin not null check (origin in ('observed','estimated')),
  primary key (user_id,analysis_id,movement,window_start,window_end),
  foreign key (user_id,analysis_id,movement) references safemove.movement_analyses (user_id,id,movement)
    on delete cascade
);
create index exposure_movement_latest on safemove.movement_exposures (user_id,movement,window_end desc);

create table safemove.coaching_sets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  session_id uuid not null, safety_id uuid not null,
  goal safemove.wire_text, sport safemove.wire_text, reassessment_at timestamptz,
  provenance jsonb not null check (jsonb_typeof(provenance) = 'object'),
  data_mode safemove.mode not null,
  unique (user_id,id),
  foreign key (user_id,session_id) references safemove.assessment_sessions (user_id,id)
    deferrable initially deferred,
  foreign key (user_id,safety_id) references safemove.safety_decisions (user_id,id)
    deferrable initially deferred,
  check (goal is not null or (sport is null and reassessment_at is null))
);
create index coaching_session on safemove.coaching_sets (user_id,session_id);
create index coaching_safety on safemove.coaching_sets (user_id,safety_id);

create table safemove.recommendations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  set_id uuid not null, movement safemove.movement,
  title safemove.wire_text not null, explanation safemove.wire_text not null, sport safemove.wire_text,
  steps jsonb not null check (jsonb_typeof(steps) = 'array'),
  restrictions jsonb not null check (jsonb_typeof(restrictions) = 'array'),
  list_position integer check (list_position >= 0),
  plan_position integer check (plan_position >= 0),
  unique (user_id,set_id,list_position), unique (user_id,set_id,plan_position),
  foreign key (user_id,set_id) references safemove.coaching_sets (user_id,id) on delete cascade,
  check (list_position is not null or plan_position is not null)
);

create table safemove.reassessments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  prior_analysis_id uuid not null, current_analysis_id uuid not null,
  movement safemove.movement not null, measured_at timestamptz not null,
  unique (user_id,prior_analysis_id,current_analysis_id),
  foreign key (user_id,prior_analysis_id,movement) references safemove.movement_analyses (user_id,id,movement)
    deferrable initially deferred,
  foreign key (user_id,current_analysis_id,movement) references safemove.movement_analyses (user_id,id,movement)
    deferrable initially deferred,
  check (prior_analysis_id <> current_analysis_id)
);
create index reassessment_current on safemove.reassessments (user_id,current_analysis_id);

create table safemove.safety_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  decision_id uuid not null, created_at timestamptz not null default now(),
  severity safemove.safety_status not null check (severity <> 'eligible'),
  message safemove.wire_text not null, action safemove.wire_text not null,
  data_mode safemove.mode not null,
  unique (user_id,decision_id),
  foreign key (user_id,decision_id) references safemove.safety_decisions (user_id,id) on delete cascade
);
create index alert_owner_latest on safemove.safety_alerts (user_id,created_at desc,id desc);

create table safemove.reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references safemove.profiles on delete cascade,
  analysis_id uuid not null, safety_id uuid not null,
  session_id uuid not null, movement safemove.movement not null,
  generated_at timestamptz not null, data_mode safemove.mode not null,
  summary safemove.wire_text not null,
  provenance jsonb not null check (jsonb_typeof(provenance) = 'object'),
  limitations safemove.wire_text[] not null
    check (cardinality(limitations) >= 1 and array_position(limitations,null) is null),
  pdf_object_key text unique,
  pdf_media_type text,
  foreign key (user_id,analysis_id,session_id,movement)
    references safemove.movement_analyses (user_id,id,session_id,movement) deferrable initially deferred,
  foreign key (user_id,safety_id) references safemove.safety_decisions (user_id,id)
    deferrable initially deferred,
  check ((pdf_object_key is null and pdf_media_type is null)
      or (pdf_object_key is not null and pdf_media_type is not distinct from 'application/pdf'
          and pdf_object_key = user_id::text || '/' || id::text || '.pdf'))
);
create index report_owner_latest on safemove.reports (user_id,generated_at desc,id desc);
create index report_analysis on safemove.reports (user_id,analysis_id);
create index report_safety on safemove.reports (user_id,safety_id);
```

### Access activation, part of the same transaction

The approved initial deployment may omit the authenticated grants entirely
until the data API exposure decision. RLS and revokes are mandatory either way.
This SQL deliberately includes no worker DML grants or implementation of
trusted routines. The security matrix explains the future grant review.

```sql
revoke all on all tables in schema safemove from public, anon, authenticated, service_role;
do $policy$
declare table_name text;
begin
  foreach table_name in array array[
    'profiles','profile_sports','consent_events','injuries','pain_assessments',
    'wearable_summaries','safety_decisions','assessment_sessions','movement_baselines',
    'baseline_sources','movement_analyses','movement_findings','movement_forecasts',
    'movement_exposures','coaching_sets','recommendations','reassessments','safety_alerts','reports'
  ]
  loop
    execute format('alter table safemove.%I enable row level security', table_name);
    execute format('alter table safemove.%I force row level security', table_name);
    if table_name = 'profiles' then
      execute 'create policy owner_read on safemove.profiles for select to authenticated
        using (user_id = (select auth.uid()) and deletion_requested_at is null)';
    else
      -- The profile subquery is itself subject to the profile's RLS.
      execute format(
        'create policy owner_read on safemove.%I for select to authenticated
          using (user_id = (select auth.uid()) and exists (
            select 1 from safemove.profiles p where p.user_id = (select auth.uid())
          ))', table_name
      );
    end if;
  end loop;
end;
$policy$;

grant usage on schema safemove to authenticated;
grant select (user_id,classification,experience_months,sessions_per_week,language,
              preferred_movements,wearable_availability,updated_at,data_mode)
  on safemove.profiles to authenticated;
grant select (id,user_id,analysis_id,safety_id,session_id,movement,generated_at,data_mode,
              summary,provenance,limitations)
  on safemove.reports to authenticated;
grant select on safemove.profile_sports,safemove.consent_events,safemove.injuries,
  safemove.pain_assessments,safemove.wearable_summaries,safemove.safety_decisions,
  safemove.assessment_sessions,safemove.movement_baselines,safemove.baseline_sources,
  safemove.movement_analyses,safemove.movement_findings,safemove.movement_forecasts,
  safemove.movement_exposures,safemove.coaching_sets,safemove.recommendations,
  safemove.reassessments,safemove.safety_alerts to authenticated;

create policy owner_injury_append on safemove.injuries for insert to authenticated
  with check (user_id = (select auth.uid()) and 'granted' = (
    select c.status from safemove.consent_events c
    where c.user_id = (select auth.uid()) order by c.event_no desc limit 1
  ));
create policy owner_pain_append on safemove.pain_assessments for insert to authenticated
  with check (user_id = (select auth.uid()) and 'granted' = (
    select c.status from safemove.consent_events c
    where c.user_id = (select auth.uid()) order by c.event_no desc limit 1
  ));
grant insert (region,side,detail,injury_type,recovery_status,occurred_at,data_mode)
  on safemove.injuries to authenticated;
grant insert (region,side,detail,intensity,duration_hours,trend,persistent,measured_at,data_mode)
  on safemove.pain_assessments to authenticated;
commit;
```

The two append grants are **proposed**, contingent on approval of data-mode,
consent, and account-deletion behavior. The consent subquery observes the
proposal's current row visibility. If withdrawal and append must serialize
under a profile lock, withhold direct grants and use an approved writer
transaction. Validate exact DTO shapes,
JSON value objects, collection sizes, cross-row safety, and idempotency in
the trusted transaction boundary. The DDL deliberately narrows stored
analysis exposures to the parent movement. Cross-movement outputs remain
projections until a separate policy is approved.

### Storage isolation proposal

P2 reviews a dedicated private bucket with PDF-only MIME type and an approved
size limit. Provision through the Storage API with private visibility and
restrictive access already in place. The SQL below confines anonymous and
ordinary authenticated roles even if an existing permissive Storage policy
would otherwise match. Confirm RLS on the managed objects table in the local
Supabase stack. Keep PDF delivery off until these tests pass.
[Supabase Storage access control](https://supabase.com/docs/guides/storage/security/access-control)

```sql
create policy safemove_reports_no_direct_access on storage.objects
  as restrictive for all to anon, authenticated
  using (bucket_id <> 'safemove-reports')
  with check (bucket_id <> 'safemove-reports');
```

Signed access is brokered only after ownership is proven against the exact
report and stored object key. See the [security matrix](DATABASE_SECURITY_MATRIX.md).
Object mutations use the Storage API rather than SQL changes to
`storage.objects`. Generated media expires or is removed under the reviewed
policy, and short-lived signed links are not stored in database rows.
[Supabase Storage schema](https://supabase.com/docs/guides/storage/schema/design)

## Reproducible local database validation

This workspace had Postgres.app 19.0 binaries on disk, but no `psql`, `postgres`,
`initdb`, Supabase CLI, Docker, Podman, or pgTAP runner on PATH. A standalone
PostgreSQL cluster can test SQL and constraints with fake Auth schemas, but
does not substitute for Supabase Auth, Storage, gateway roles, or bucket
behavior. No database was started and no SQL was executed for this milestone.

After P2 owns approved migrations and a synthetic seed, use an **unlinked**
disposable checkout with the project's agreed Supabase CLI release and a
local container runtime. Match PostgreSQL and Storage versions to the future
target. Install tools only with separate authorization. The following are
future commands for that scratch checkout:

```sh
supabase init
supabase start
supabase db reset --local
supabase test db --local
supabase stop
```

Run `supabase init` only if the scratch checkout lacks a local configuration.
The reset is destructive to that local stack. Keep the checkout unlinked and
use the local flags as shown. Use two deterministic test accounts, A and B,
created only in the isolated stack, synthetic rows from the draft fixtures,
and a tiny local fixture PDF. Hold all live credentials outside the lab.
Use the lab's configured admin connection only to seed data and inspect
catalog state. For RLS assertions, set `ROLE anon` or `ROLE authenticated`
and the local JWT subject through transaction settings, then also run API
smoke tests with actual local Auth-issued A and B JWTs and the local
publishable key. A pgTAP row test cannot prove gateway behavior.
[Supabase testing guide](https://supabase.com/docs/guides/local-development/cli/testing-and-linting) ·
[Local test flags](https://supabase.com/docs/reference/cli/supabase-test)

| Test group | Expected result to establish |
| --- | --- |
| Clean reset and order | Initialize an empty lab, apply reviewed migrations twice through clean resets, verify table, constraint, RLS, policy, and grant inventory, then independently run the fixture seed twice after resets with matching counts. An intentionally misordered scratch migration fails and rolls back. |
| Constraints and duplicates | Reject an invalid movement, out-of-range pain or confidence, wrong hold shape, duplicate sport order, baseline source or recommendation position, duplicate comparison, invalid forecast horizon, and invalid report key. Force deferred checks with `SET CONSTRAINTS ALL IMMEDIATE`. |
| Cross-user and same-owner scope | With A and B, attempt cross-owner references for sessions, decisions, wearable, baselines, forecasts, plans, findings, and reports. Test the constraints even using a lab admin. Also reject same-owner references with a mismatched movement, session, or disallowed hold state. |
| RLS and grants | Verify anon cannot select or mutate any personal rows. Verify A reads owned rows but sees no B rows and cannot alter or append as B. Verify permitted owner append fields, reject owner reassignment and immutable mutations, and check blocked columns. Exercise worker authorization with unauthorized actor, wrong scope, and approved actor. |
| State and retention | Reject illegal state transitions and stale or withdrawn consent. Prove urgent decisions and alerts commit together, blocked coaching never persists, and rollbacks leave no partial rows. Prove deleting A purges only A, retained evidence cannot be removed out of order, and Auth deletion is blocked until app cleanup. |
| Storage | Verify private bucket and MIME and size limits. Deny direct A, B, and anon operations. Verify the broker denies B access to A's report, matches the exact object key, and returns only a short-lived URL for an authorized owner. Verify signed expiry and deletion invalidate retrieval and unrelated buckets are unaffected. |

## P2 handoff and rollout

Review physical tables and contract projections with P1, P3, and P4. Decide
whether requests enter through the Data API or an approved application
repository, then pin the writer role, eligibility and ownership checks,
synthetic account fixtures, retention rules, and report broker. Add
concurrent tests for status and result writes and idempotent retries. Obtain
a review of all grants and RLS on the exact revision before any staging
apply. Any rollback that would lose data requires a separate recovery plan.
Use forward repair for released state and retain a versioned backup/restore
test with deletion replay. Record actual local and hosted checks separately.
