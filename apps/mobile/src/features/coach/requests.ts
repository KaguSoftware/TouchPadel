/**
 * The coach's side of a lesson request (0463): `coach_requests` and
 * `coach_answer_request`. PURE (vitest). The shared part of the row is
 * features/coaching/requests.ts's. A name and the friends' names, never a
 * number: the lesson's roster carries that once the coach has said yes (R54).
 */
import type { MessageKey } from '@touch/i18n';
import { parseRequestBase, type RequestBase, type RequestStatus } from '../coaching/requests';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

export interface CoachRequest extends RequestBase {
  playerName: string;
  friendNames: string[];
}

function parseRow(raw: unknown): CoachRequest | null {
  const base = parseRequestBase(raw);
  if (!base) return null;
  const o = raw as Obj;
  return {
    ...base,
    playerName: text(o.player_name),
    friendNames: Array.isArray(o.friend_names)
      ? o.friend_names.filter((n): n is string => typeof n === 'string' && n.length > 0)
      : [],
  };
}

export interface CoachRequests {
  /** Soonest lesson first. */
  pending: CoachRequest[];
  /** The last seven days' answers, latest first. */
  answered: CoachRequest[];
}

export function parseCoachRequests(json: unknown): CoachRequests {
  const o = isObj(json) ? json : {};
  const rows = (v: unknown) => (Array.isArray(v) ? v.flatMap((r) => parseRow(r) ?? []) : []);
  return { pending: rows(o.pending), answered: rows(o.answered) };
}

export interface AnswerResult extends CoachRequest {
  /** It had already been answered, or closed meanwhile: this is what happened. */
  duplicate: boolean;
  /** Accepted now: the court held for the lesson. */
  courtNameEn: string;
  courtNameAr: string;
}

export function parseAnswer(json: unknown): AnswerResult {
  const row = parseRow(json);
  if (!row) throw new Error('MALFORMED_LESSON_REQUEST');
  const o = json as Obj;
  return {
    ...row,
    duplicate: o.duplicate === true,
    courtNameEn: text(o.court_name_en),
    courtNameAr: text(o.court_name_ar),
  };
}

/** The coach's word for a request that is no longer waiting. */
export function answeredStatusKey(status: RequestStatus): MessageKey {
  switch (status) {
    case 'pending':
      return 'coaching.coach.requests.status.pending';
    case 'accepted':
      return 'coaching.coach.requests.status.accepted';
    case 'declined':
      return 'coaching.coach.requests.status.declined';
    case 'taken':
      return 'coaching.coach.requests.status.taken';
    case 'no_court':
      return 'coaching.coach.requests.status.noCourt';
    case 'expired':
      return 'coaching.coach.requests.status.expired';
    case 'withdrawn':
      return 'coaching.coach.requests.status.withdrawn';
  }
}

/**
 * What the coach reads after answering. `accepted` names the court when the
 * server did (a repeated tap answers without one).
 */
export function outcomeKey(
  r: Pick<AnswerResult, 'status' | 'courtNameEn' | 'courtNameAr'>,
): MessageKey {
  switch (r.status) {
    case 'accepted':
      return r.courtNameEn || r.courtNameAr
        ? 'coaching.coach.requests.outcome.acceptedCourt'
        : 'coaching.coach.requests.outcome.accepted';
    case 'declined':
      return 'coaching.coach.requests.outcome.declined';
    case 'taken':
      return 'coaching.coach.requests.outcome.taken';
    case 'no_court':
      return 'coaching.coach.requests.outcome.noCourt';
    case 'expired':
      return 'coaching.coach.requests.outcome.expired';
    case 'withdrawn':
      return 'coaching.coach.requests.outcome.withdrawn';
    case 'pending':
      return 'coaching.coach.requests.status.pending';
  }
}
