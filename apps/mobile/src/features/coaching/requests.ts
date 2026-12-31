/**
 * Lesson requests on the phone (0463): a player asks a coach for a free time,
 * the coach says yes or no, and a yes takes the court. PURE (vitest).
 *
 * One request has two readers: the player's row (`my_lesson_requests`,
 * `lesson_request_create`) carries the coach and, once accepted, the
 * enrolment; the coach's row (`coach_requests`, `coach_answer_request`,
 * features/coach/requests.ts) carries who asks, a name and never a number.
 * Both share `parseRequestBase`. No request takes a court or money: it is
 * always paid at the desk.
 */
import { displayCoachName, pick, type CoachCard } from './logic';
import { formatDateTime, formatWeekdayShort, type Locale, type MessageKey } from '@touch/i18n';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const int = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null;
const instant = (v: unknown): string | null => {
  const s = str(v);
  return s && Number.isFinite(Date.parse(s)) ? s : null;
};

export const REQUEST_STATUSES = [
  'pending',
  'accepted',
  'declined',
  'taken',
  'no_court',
  'expired',
  'withdrawn',
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export interface RequestBase {
  requestId: string;
  status: RequestStatus;
  venueId: string | null;
  venueNameEn: string;
  venueNameAr: string;
  timezone: string;
  lessonTypeId: string | null;
  typeNameEn: string;
  typeNameAr: string;
  startAt: string;
  endAt: string;
  partySize: number;
  priceIqd: number | null;
  expiresAt: string | null;
  answeredAt: string | null;
  lessonId: string | null;
}

/** The part both sides read, or null for a row this build cannot show (no id, start or known status). */
export function parseRequestBase(raw: unknown): RequestBase | null {
  if (!isObj(raw)) return null;
  const requestId = str(raw.request_id);
  const startAt = instant(raw.start_at);
  const status = REQUEST_STATUSES.find((s) => s === raw.status);
  if (!requestId || !startAt || !status) return null;
  return {
    requestId,
    status,
    venueId: str(raw.venue_id),
    venueNameEn: str(raw.venue_name_en) ?? '',
    venueNameAr: str(raw.venue_name_ar) ?? '',
    timezone: str(raw.timezone) ?? 'Asia/Baghdad',
    lessonTypeId: str(raw.lesson_type_id),
    typeNameEn: str(raw.type_name_en) ?? '',
    typeNameAr: str(raw.type_name_ar) ?? '',
    startAt,
    endAt: instant(raw.end_at) ?? startAt,
    partySize: Math.max(1, int(raw.party_size) ?? 1),
    priceIqd: int(raw.price_iqd),
    expiresAt: instant(raw.expires_at),
    answeredAt: instant(raw.answered_at),
    lessonId: str(raw.lesson_id),
  };
}

/** The player's own request. */
export interface MyLessonRequest extends RequestBase {
  coach: CoachCard | null;
  /** Accepted: My lessons' row. */
  enrolmentId: string | null;
}

function parseCoach(raw: unknown): CoachCard | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id);
  if (!id) return null;
  return {
    id,
    displayNameEn: str(raw.display_name_en) ?? '',
    displayNameAr: str(raw.display_name_ar) ?? '',
    photoPath: str(raw.photo_path),
  };
}

function parseMyRequest(raw: unknown): MyLessonRequest | null {
  const base = parseRequestBase(raw);
  if (!base) return null;
  const o = raw as Obj;
  return { ...base, coach: parseCoach(o.coach), enrolmentId: str(o.enrolment_id) };
}

/** app.my_lesson_requests: waiting ones first, then the last week's answers. */
export function parseMyLessonRequests(json: unknown): MyLessonRequest[] {
  const list = isObj(json) && Array.isArray(json.requests) ? json.requests : [];
  return list.flatMap((r) => parseMyRequest(r) ?? []);
}

export interface RequestWrite extends MyLessonRequest {
  duplicate: boolean;
}

/** `lesson_request_create` / `lesson_request_withdraw`: the request as it stands now. */
export function parseRequestWrite(json: unknown): RequestWrite {
  const row = parseMyRequest(json);
  if (!row) throw new Error('MALFORMED_LESSON_REQUEST');
  return { ...row, duplicate: (json as Obj).duplicate === true };
}

/**
 * A waiting request past its `expires_at` reads as expired before the server's
 * sweep has closed it (at most two minutes later): nobody can answer it.
 */
export function requestStatusNow(
  r: Pick<RequestBase, 'status' | 'expiresAt'>,
  now: Date,
): RequestStatus {
  return r.status === 'pending' && r.expiresAt !== null && Date.parse(r.expiresAt) <= now.getTime()
    ? 'expired'
    : r.status;
}

/** The player's word for each status. */
export function myRequestStatusKey(status: RequestStatus): MessageKey {
  switch (status) {
    case 'pending':
      return 'coaching.guest.request.status.pending';
    case 'accepted':
      return 'coaching.guest.request.status.accepted';
    case 'declined':
      return 'coaching.guest.request.status.declined';
    case 'taken':
      return 'coaching.guest.request.status.taken';
    case 'no_court':
      return 'coaching.guest.request.status.noCourt';
    case 'expired':
      return 'coaching.guest.request.status.expired';
    case 'withdrawn':
      return 'coaching.guest.request.status.withdrawn';
  }
}

/** The lesson's day and start, at the branch: "Thu, Oct 9, 2026, 6:00 PM". Both sides, and the second question. */
export function requestWhen(r: Pick<RequestBase, 'startAt' | 'timezone'>, locale: Locale): string {
  const start = new Date(r.startAt);
  const day = formatWeekdayShort(start, locale, r.timezone);
  return `${day}${locale === 'ar' ? '، ' : ', '}${formatDateTime(start, locale, r.timezone)}`;
}

/** "Sara · Private lesson" for a request card. */
export function requestTitle(r: MyLessonRequest, locale: Locale): string {
  return [displayCoachName(r.coach, locale), pick(r.typeNameEn, r.typeNameAr, locale)]
    .filter((x) => x.length > 0)
    .join(' · ');
}

/**
 * One request's idempotency intent: everything the call sends except the price
 * (PRICE_CHANGED keeps the key). A changed friend's name is another request.
 */
export function requestIntent(a: {
  coachId: string;
  lessonTypeId: string;
  startAt: string;
  partySize: number;
  friendNames: readonly string[];
}): string {
  return `request:${a.coachId}|${a.lessonTypeId}|${a.startAt}|${a.partySize}|${a.friendNames.join(',')}`;
}
