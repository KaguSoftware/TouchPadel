/**
 * A coach's account whose coach_me did not load on a cold start: try again, or
 * go on as a player meanwhile. Never the player's app unasked: it would read
 * as the coach's side having gone.
 */
import { View } from 'react-native';
import { useLocale } from '../../../i18n/LocaleProvider';
import { space } from '../../../theme';
import { Button, Screen } from '../../../components/ui';
import { ErrorState } from '../../../components/states';
import { useCoachStatus } from '../CoachStatusProvider';
import { setCoachPlaying } from '../coachApp';

export function CoachAppError() {
  const { t } = useLocale();
  const { retry } = useCoachStatus({ read: true });
  return (
    <Screen edges={['top', 'bottom']}>
      <View style={{ flex: 1, justifyContent: 'center', gap: space.l }}>
        <ErrorState
          testID="coach-app.error"
          title={t('coaching.coach.status.errorTitle')}
          message={t('coaching.coach.status.error')}
          retryLabel={t('common.retry')}
          onRetry={retry}
        />
        <Button
          testID="coach-app.play"
          label={t('coaching.coach.account.play')}
          variant="ghost"
          onPress={() => setCoachPlaying(true)}
        />
      </View>
    </Screen>
  );
}
