import type { Movement } from '../../types/contracts.ts';
import { permitsGuidance } from './p4Logic.ts';
import {
  parseTrustedGuidanceReference,
  type TrustedGuidanceReference,
} from '../assessment/trustedAssessment.ts';
export {
  parseTrustedGuidanceReference,
  type TrustedGuidanceReference,
} from '../assessment/trustedAssessment.ts';

const object = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 3000;
const list = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.length <= 50 && v.every(text);
export type ApprovedActivity = {
  id: string;
  name: string;
  objective: string;
  instructions: string[];
  amount: string;
  rest: string;
  progression: string[];
  restrictions: string[];
  findingCodes: string[];
};
export type PlanView = {
  status: 'available' | 'blocked' | 'insufficient_evidence' | 'no_matching_practice' | 'unverified';
  message: string;
  reason: string | null;
  activities: ApprovedActivity[];
};
const withheld = (message: string): PlanView => ({
  status: 'unverified',
  message,
  reason: null,
  activities: [],
});
export function parsePracticePlan(
  raw: unknown,
  movement: Movement,
  reference: TrustedGuidanceReference | null,
): PlanView {
  const envelope = object(raw),
    decision = object(envelope?.decision),
    safety = object(envelope?.safety);
  if (
    !envelope ||
    !decision ||
    !safety ||
    typeof decision.status !== 'string' ||
    !['available', 'blocked', 'insufficient_evidence', 'no_matching_practice'].includes(decision.status)
  )
    return withheld('The plan response could not be verified.');
  const reason = text(decision.reason_code) ? decision.reason_code : null;
  const message = text(decision.message)
    ? decision.message
    : 'The server did not provide a plan explanation.';
  if (safety.status === 'consult' || safety.status === 'urgent' || decision.status === 'blocked')
    return {
      status: 'blocked',
      message: text(safety.escalation_message) ? safety.escalation_message : message,
      reason,
      activities: [],
    };
  if (
    typeof safety.status !== 'string' ||
    !['eligible', 'caution'].includes(safety.status) ||
    !Array.isArray(safety.allowed_movements) ||
    !Array.isArray(safety.restricted_movements)
  )
    return withheld('Current safety permission is unverified.');
  if (decision.status === 'insufficient_evidence' || decision.status === 'no_matching_practice')
    return { status: decision.status, message, reason, activities: [] };
  if (!reference || !parseTrustedGuidanceReference(reference))
    return withheld('The response cannot authorize a plan without a trusted server analysis reference.');
  if (!permitsGuidance(envelope as Parameters<typeof permitsGuidance>[0], movement))
    return withheld('The current server decision does not authorize this movement.');
  const plan = object(envelope.plan);
  if (
    !plan ||
    plan.movement !== movement ||
    plan.recheck_before_practice !== true ||
    !Array.isArray(plan.activities) ||
    plan.activities.length === 0 ||
    plan.activities.length > 50
  )
    return withheld('A complete approved practice plan was not returned.');
  const activities: ApprovedActivity[] = [];
  const ids = new Set<string>();
  for (const rawActivity of plan.activities) {
    const activity = object(rawActivity),
      amount = object(activity?.suggested_amount);
    if (
      !activity ||
      !amount ||
      !text(activity.practice_id) ||
      ids.has(activity.practice_id) ||
      !text(activity.name) ||
      !text(activity.objective) ||
      !text(activity.rest_guidance) ||
      !list(activity.instructions) ||
      !list(activity.progression_conditions) ||
      !list(activity.safety_restrictions) ||
      !list(activity.finding_codes)
    )
      return withheld('The plan contains incomplete or inconsistent practice details.');
    const count = amount.repetitions,
      seconds = amount.duration_seconds;
    const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
    if (!((positive(count) && seconds === null) || (count === null && positive(seconds))))
      return withheld('The practice amount is ambiguous.');
    ids.add(activity.practice_id);
    activities.push({
      id: activity.practice_id,
      name: activity.name,
      objective: activity.objective,
      instructions: activity.instructions,
      amount: positive(count) ? count + ' repetitions' : seconds + ' seconds',
      rest: activity.rest_guidance,
      progression: activity.progression_conditions,
      restrictions: activity.safety_restrictions,
      findingCodes: activity.finding_codes,
    });
  }
  return { status: 'available', message, reason, activities };
}
