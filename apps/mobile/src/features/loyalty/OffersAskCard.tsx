/**
 * The one-time question at the top of the deals on Points & rewards (0427; Majed, 2026-11-15):
 * "Get deals by notification?". Shown only to an account whose answer is read and was never
 * given (`shouldAskOffers`). "Yes, send me deals" turns deal notifications on and asks for push
 * permission (useOffersPushChoice); "Not now" saves a no, which is an answer too, so the card does
 * not come back. Either way the server's answer stamps `offers_push_asked_at` and the card leaves.
 * Settings' "Deals and offers" switch changes it later.
 *
 * Takes `testID` (`<route>.offers-ask`); its buttons are `${testID}.yes` and `${testID}.no`.
 */
import { View } from 'react-native';
import { Text } from '../../i18n/text';
import { useLocale } from '../../i18n/LocaleProvider';
import { Button, Card } from '../../components/ui';
import { BellIcon } from '../../components/icons';
import { useToast } from '../../components/overlays';
import { space, useTheme } from '../../theme';
import { useOffersPush } from '../profile/hooks';
import { useOffersPushChoice } from '../profile/useOffersPush';
import { shouldAskOffers } from '../profile/offersPush';

export function OffersAskCard({ testID, member }: { testID: string; member: boolean }) {
  const { t } = useLocale();
  const { colors, fonts } = useTheme();
  const toast = useToast();
  const offers = useOffersPush(member);
  const { choose, busy, pendingOn } = useOffersPushChoice();

  if (!shouldAskOffers({ member, prefs: offers.data })) return null;

  const answer = async (on: boolean) => {
    if (busy) return;
    const choice = await choose(on);
    if (!choice.saved) return;
    // A denied or failed registration has already said so; only a clean answer is confirmed.
    if (!on) toast(t('loyalty.guest.deals.ask.later'), 'info');
    else if (!choice.notice) toast(t('loyalty.guest.deals.ask.on'), 'info');
  };

  return (
    <View testID={testID}>
      <Card style={{ padding: space.m, gap: space.sm, marginTop: space.s }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <BellIcon size={16} color={colors.blue} />
          <Text style={{ flex: 1, fontFamily: fonts.body700, fontSize: 14.5, color: colors.ink }}>
            {t('loyalty.guest.deals.ask.title')}
          </Text>
        </View>
        <Text style={{ fontFamily: fonts.body400, fontSize: 12.5, lineHeight: 18, color: colors.mut }}>
          {t('loyalty.guest.deals.ask.body')}
        </Text>
        <View style={{ flexDirection: 'row', gap: space.sm, marginTop: 2 }}>
          <Button
            testID={`${testID}.yes`}
            label={t('loyalty.guest.deals.ask.yes')}
            variant="primary"
            size="compact"
            busy={pendingOn === true}
            disabled={busy}
            onPress={() => void answer(true)}
            style={{ flexGrow: 1 }}
          />
          <Button
            testID={`${testID}.no`}
            label={t('loyalty.guest.deals.ask.no')}
            variant="secondary"
            size="compact"
            busy={pendingOn === false}
            disabled={busy}
            onPress={() => void answer(false)}
            style={{ flexGrow: 1 }}
          />
        </View>
      </Card>
    </View>
  );
}
