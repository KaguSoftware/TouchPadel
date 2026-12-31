/**
 * Add coach (0460): an email and a password, nothing else. The coach joins the
 * branch on the rail, signs in to the phone app with them, and fills in their
 * own name, photo, lessons and hours there; until they do, the lists say what
 * is missing.
 *
 * The sign-in is made by the `coach-admin` edge function (the GoTrue admin API
 * is service-role only). An email that already has an account comes back as
 * EMAIL_IN_USE with whose it is: "Use this account" makes that person a coach
 * with the password they already have. The typed password is never set on it.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isolate } from '@touch/i18n';
import { EdgeError, callEdge } from '../../../lib/edge';
import { errorToMessageKey } from '../../../lib/errors';
import { useLocale } from '../../../lib/i18n';
import { useVenue } from '../../../lib/venue';
import { useToast } from '../../../components/toast';
import { Button, Field, Modal, inputStyle } from '../../../components/ui';
import { MessagePresenter } from '../../../components/kit';
import { obj, str } from '../../coaching/lessonPayloads';
import { invalidateCoachesAdmin } from '../../coaching/useCoaching';
import { looksLikeEmail } from '../staff/staffModel';
import { realEmail } from '../../desk/customers/deskAccount';

const A = 'ws.coaching.coachesAdmin.add';

/** coach-admin's bounds on the password (supabase/functions/coach-admin). */
export const COACH_PASSWORD = { min: 10, max: 72 } as const;

interface FoundAccount {
  profileId: string;
  name: string;
}

/** The account a 409 EMAIL_IN_USE names, or null when the refusal is something else. */
function foundAccount(error: unknown): FoundAccount | null {
  if (!(error instanceof EdgeError) || error.serverCode !== 'EMAIL_IN_USE') return null;
  const account = obj(obj(error.body)?.account);
  const profileId = str(account?.profile_id);
  return profileId ? { profileId, name: str(account?.name) ?? '' } : null;
}

export function AddCoachDialog({
  reachable,
  onClose,
  onAdded,
  onOpenCoach,
}: {
  reachable: boolean;
  onClose: () => void;
  onAdded: (coachId: string | null) => void;
  /** ALREADY_COACH: the coach that email already is. */
  onOpenCoach: (coachId: string) => void;
}) {
  const { tr } = useLocale();
  const toast = useToast();
  const qc = useQueryClient();
  const { branchId } = useVenue();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const emailOk = looksLikeEmail(email) && realEmail(email) !== null;
  const passwordOk = password.length >= COACH_PASSWORD.min && password.length <= COACH_PASSWORD.max;
  const found = foundAccount(error);
  const existingCoach =
    error instanceof EdgeError && error.serverCode === 'ALREADY_COACH' ? str(obj(error.body)?.coach_id) : null;

  async function send(body: Record<string, unknown>, done: string) {
    if (busy || !reachable || !branchId) return;
    setBusy(true);
    setError(null);
    try {
      const out = obj(await callEdge('coach-admin', { ...body, venue_id: branchId }));
      invalidateCoachesAdmin(qc, branchId);
      toast.ok(done);
      onAdded(str(obj(out?.coach)?.coach_id));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  function submit() {
    setTried(true);
    if (!emailOk || !passwordOk) return;
    void send({ action: 'create', email: email.trim(), password }, tr(`${A}.added`));
  }

  const offline = tr('ws.coaching.offline.needsConnection');
  return (
    <Modal
      title={tr(`${A}.title`)}
      subtitle={tr(`${A}.lead`)}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {tr(`${A}.cancel`)}
          </Button>
          <Button
            kind="primary"
            busy={busy && !found}
            disabled={busy || !reachable}
            disabledReason={reachable ? undefined : offline}
            onClick={submit}
          >
            {tr(`${A}.submit`)}
          </Button>
        </>
      }
    >
      <form
        data-testid="add-coach"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        style={{ display: 'grid', gap: 'var(--tp-sp-3)' }}>
        <Field label={tr(`${A}.email`)} error={tried && !emailOk ? tr(`${A}.emailBad`) : undefined} style={{ marginBlockEnd: 0 }}>
          <input
            type="email"
            dir="ltr"
            style={inputStyle}
            value={email}
            autoComplete="off"
            autoFocus
            disabled={busy}
            onChange={(e) => {
              setEmail(e.target.value);
              setError(null);
            }}
          />
        </Field>
        <Field
          label={tr(`${A}.password`)}
          hint={tr(`${A}.passwordHint`)}
          error={tried && !passwordOk ? tr(`${A}.passwordBad`) : undefined}
          style={{ marginBlockEnd: 0 }}
        >
          <input
            type={shown ? 'text' : 'password'}
            dir="ltr"
            style={inputStyle}
            value={password}
            maxLength={COACH_PASSWORD.max}
            autoComplete="new-password"
            disabled={busy}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <Button size="sm" kind="ghost" style={{ justifySelf: 'start' }} onClick={() => setShown((v) => !v)}>
          {tr(shown ? `${A}.hidePassword` : `${A}.showPassword`)}
        </Button>

        {found ? (
          <div data-testid="add-coach.found" style={{ display: 'grid', gap: 'var(--tp-sp-2)', justifyItems: 'start' }}>
            <MessagePresenter
              tone="refused" icon="alert"
              message={found.name ? tr(`${A}.found`, { name: isolate(found.name) }) : tr(`${A}.foundNoName`)}
            />
            <Button
              kind="primary"
              busy={busy}
              disabled={!reachable}
              onClick={() => void send({ action: 'link', profile_id: found.profileId }, tr(`${A}.linked`))}
            >
              {tr(`${A}.useAccount`)}
            </Button>
          </div>
        ) : error != null ? (
          <div style={{ display: 'grid', gap: 'var(--tp-sp-2)', justifyItems: 'start' }}>
            <MessagePresenter tone="error" message={tr(errorToMessageKey(error))} />
            {existingCoach && (
              <Button size="sm" onClick={() => onOpenCoach(existingCoach)}>
                {tr(`${A}.openCoach`)}
              </Button>
            )}
          </div>
        ) : null}
      </form>
    </Modal>
  );
}
