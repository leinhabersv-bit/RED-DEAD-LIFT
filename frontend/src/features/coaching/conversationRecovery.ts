import type { Movement } from '../../types/contracts.ts';
import { MOVEMENTS_META } from '../assessment/p3Logic.ts';
import { adaptServerSafety } from '../assessment/p3Api.ts';
import type { TrustedGuidanceReference } from './practicePlan.ts';

export type RecoveryStage = 'idle' | 'required' | 'checking' | 'ready';
export const RECOVERY_NOTICE = 'Conversation unavailable. Previous answers are no longer current. Refresh your safety context, then explicitly ask a new question.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function conversationId(value: unknown): string | null {
  return typeof value === 'string' && UUID.test(value) ? value : null;
}
type Language = 'en' | 'es';
type Context = { safety_intake: Record<string, unknown> } & Partial<TrustedGuidanceReference>;
export function chatTurn(language: Language, question: string, id: string | null, context: Context) {
  const valid = conversationId(id);
  return valid ? { language, question, conversation_id: valid } : { language, question, context };
}
export function speechTurn(language: Language, id: string | null, context: Context, held: boolean) {
  const category = held ? 'safety_message' : 'assessment_summary';
  const valid = conversationId(id);
  return valid ? { language, category, conversation_id: valid } : { language, category, ...context };
}
export function recoverySafety(raw: unknown, movement: Movement) {
  const decision = adaptServerSafety(raw);
  if (!decision) return { status: 'unknown' as const, message: 'Current safety could not be verified. No new conversation is authorized.' };
  if (decision.status === 'urgent' || decision.status === 'consult' || !decision.permitted_movements.includes(movement)) {
    return { status: 'hold' as const, message: decision.referral?.message ?? decision.reasons.join(' ') };
  }
  // A fresh safety response permits a new explicit question, not movement guidance.
  const envelope = raw as Record<string, unknown>;
  const isMovementList = (value: unknown) =>
    Array.isArray(value) && value.every(id => MOVEMENTS_META.some(item => item.id === id));
  if (!isMovementList(envelope.allowed_movements) || !isMovementList(envelope.restricted_movements))
    return { status: 'unknown' as const, message: 'Current movement permission is incomplete. No new conversation is authorized.' };
  return { status: 'ready' as const, message: 'Current safety refreshed. Ask a new question to begin a separate conversation.' };
}
