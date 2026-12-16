/**
 * The one way a screen answers "deal notifications?" (0427): Settings' switch and the one-time
 * question on Points & rewards both call `choose`.
 *
 * A yes is saved first (it is the guest's answer, whatever the phone allows), then the app asks
 * for push permission and registers the token through the same flow as Settings' "Enable
 * notifications" (registerPushToken), because a deal reaches only a profile that has a token.
 * If the OS says no, the guest is told plainly; the switch keeps the server's value. A no is saved
 * and nothing else happens. A failed write is shown through the shared error mapper.
 */
import { useLocale } from '../../i18n/LocaleProvider';
import { useToast } from '../../components/overlays';
import { mapErrorToKey } from '../booking/errors';
import { addBreadcrumb } from '../../lib/telemetry';
import { registerPushToken, type PushRegistrationResult } from './push';
import { useSetOffersPush } from './hooks';
import { offersOnNotice, type OffersNotice } from './offersPush';

export interface OffersChoice {
  /** The answer reached the server. */
  saved: boolean;
  /** After a saved yes: what the push registration ended in. */
  push?: PushRegistrationResult;
  /** After a saved yes: what the guest was told about it (null = nothing to tell). */
  notice?: OffersNotice;
}

export function useOffersPushChoice() {
  const { t } = useLocale();
  const toast = useToast();
  const set = useSetOffersPush();

  const choose = async (on: boolean): Promise<OffersChoice> => {
    try {
      await set.mutateAsync(on);
    } catch (err) {
      toast(t(mapErrorToKey(err)), 'error');
      return { saved: false };
    }
    if (!on) return { saved: true };
    const push = await registerPushToken();
    addBreadcrumb('push.register', { result: push, reason: 'offers-on' });
    const notice = offersOnNotice(push);
    if (notice === 'denied') toast(t('settings.offersDenied'), 'info');
    else if (notice === 'unavailable') toast(t('settings.pushUnavailable'), 'info');
    else if (notice === 'error') toast(t('errors.generic'), 'error');
    return { saved: true, push, notice };
  };

  return { choose, busy: set.isPending, pendingOn: set.isPending ? set.variables : undefined };
}
