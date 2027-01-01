/**
 * An action the assistant proposed, on the phone (the desktop's ActionCard,
 * same shared logic). The card lists exactly what will change, read by the
 * server from the records themselves; nothing runs until Confirm, which calls
 * `assistant-action` and runs the steps as the person who pressed, through the
 * same RPCs the pages call. A PIN card (a refund, a void) takes their PIN
 * here; it goes to the server once and is never kept.
 */
import { memo, useState } from 'react';
import { View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { asciiDigits } from '@touch/i18n';
import type { ActionProposal } from '@touch/core/assistant/actions';
import { cardView, pinOk } from '@touch/core/assistant/actionCard';
import { Text } from '../../i18n/text';
import { useLocale } from '../../i18n/LocaleProvider';
import { radius, space, useTheme } from '../../theme';
import { Button, Field } from '../../components/ui';
import { captureException } from '../../lib/telemetry';
import { mapErrorToKey } from '../booking/errors';
import { useStaffStatus } from '../staff/StaffStatusProvider';
import { ActionRefused, assistantKeys, decideAction } from './api';

export const ActionCard = memo(function ActionCard({
  testID,
  messageId,
  conversationId,
  proposal,
}: {
  testID: string;
  messageId: string;
  conversationId: string;
  proposal: ActionProposal;
}) {
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const qc = useQueryClient();
  const { venueId } = useStaffStatus();
  // The answer of this card's own press, ahead of the refetched row.
  const [shown, setShown] = useState<ActionProposal>(proposal);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState<'confirm' | 'cancel' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const current = shown.status === 'proposed' && proposal.status !== 'proposed' ? proposal : shown;
  const view = cardView(current, Date.now());

  const press = async (decision: 'confirm' | 'cancel') => {
    setBusy(decision);
    setError(null);
    try {
      const res = await decideAction({
        messageId,
        proposalId: current.id,
        decision,
        pin: view.needsPin && decision === 'confirm' ? pin.trim() : undefined,
        venueId,
      });
      setShown(res.proposal);
      setPin('');
      // What changed may be on any page; the chat's own rows first.
      void qc.invalidateQueries({ queryKey: assistantKeys.messages(conversationId) });
      if (decision === 'confirm') void qc.invalidateQueries();
    } catch (e) {
      // A refusal is an answer; anything else (a lost connection) is worth a report.
      if (!(e instanceof ActionRefused)) captureException(e, { scope: 'assistant.decideAction' });
      setError(e);
      setPin('');
      // The stored card says what really happened, whoever pressed first.
      void qc.invalidateQueries({ queryKey: assistantKeys.messages(conversationId) });
    } finally {
      setBusy(null);
    }
  };

  const small = { fontFamily: fonts.body400, fontSize: 14, lineHeight: 20, color: colors.mut };
  const edge = current.risk === 'normal' ? colors.blue : current.risk === 'money' ? colors.ambtext : colors.danger;
  const riskWord =
    current.risk === 'normal'
      ? null
      : t(current.risk === 'money' ? 'staff.assistant.action.riskMoney' : 'staff.assistant.action.riskFinal');

  return (
    <View
      testID={testID}
      style={{
        backgroundColor: colors.card,
        borderWidth: 1,
        borderColor: colors.line,
        borderStartWidth: 4,
        borderStartColor: edge,
        borderRadius: radius.card,
        paddingVertical: space.m,
        paddingHorizontal: space.l,
        gap: space.m,
      }}
    >
      <View style={{ gap: 2 }}>
        <Text style={{ fontFamily: fonts.body700, fontSize: 16.5, lineHeight: 23, color: colors.ink }}>
          {locale === 'ar' ? current.title_ar : current.title_en}
        </Text>
        <Text testID={`${testID}.status`} style={{ fontFamily: fonts.body600, fontSize: 13.5, lineHeight: 19, color: colors.mut }}>
          {t(`staff.assistant.action.status.${view.state}`)}
          {riskWord ? ` · ${riskWord}` : ''}
        </Text>
      </View>

      <View style={{ gap: space.s }}>
        {current.lines.map((l, i) => (
          <View key={i} style={{ gap: 1 }}>
            <Text style={small}>{l.label}</Text>
            <Text style={{ fontFamily: fonts.body600, fontSize: 15.5, lineHeight: 22, color: colors.ink }}>{l.value}</Text>
          </View>
        ))}
      </View>

      {view.state === 'done' ? (
        <Text testID={`${testID}.done`} style={{ ...small, color: colors.ink }}>
          {t('staff.assistant.action.done')}
        </Text>
      ) : null}

      {view.failure ? (
        <View testID={`${testID}.failure`} accessibilityRole="alert" style={{ gap: 2 }}>
          <Text style={{ fontFamily: fonts.body600, fontSize: 14.5, lineHeight: 21, color: colors.redtext }}>
            {t(mapErrorToKey(new ActionRefused(view.failure.code)))}
          </Text>
          <Text style={small}>
            {t('staff.assistant.action.failed', { step: view.failure.step, total: view.failure.total })}
          </Text>
          {view.failure.done > 0 ? (
            <Text style={small}>{t('staff.assistant.action.partial', { done: view.failure.done })}</Text>
          ) : null}
        </View>
      ) : null}

      {view.canDecide ? (
        <>
          <Text style={small}>{t('staff.assistant.action.lead')}</Text>
          {view.needsPin ? (
            <Field
              testID={`${testID}.pin`}
              label={t('staff.assistant.action.pinLabel')}
              value={pin}
              onChangeText={(next) => setPin(asciiDigits(next).replace(/\D/g, '').slice(0, 12))}
              keyboardType="number-pad"
              secureTextEntry
              autoComplete="off"
              textContentType="none"
              editable={busy === null}
              latin
            />
          ) : null}
          {error !== null ? (
            <Text
              testID={`${testID}.error`}
              accessibilityRole="alert"
              style={{ fontFamily: fonts.body600, fontSize: 14.5, lineHeight: 21, color: colors.redtext }}
            >
              {t(mapErrorToKey(error))}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', gap: space.s }}>
            <Button
              testID={`${testID}.confirm`}
              label={t('staff.assistant.action.confirm')}
              variant={current.risk === 'final' ? 'danger' : 'primary'}
              size="medium"
              style={{ flex: 1 }}
              busy={busy === 'confirm'}
              disabled={busy !== null || (view.needsPin && !pinOk(pin))}
              onPress={() => void press('confirm')}
            />
            <Button
              testID={`${testID}.cancel`}
              label={t('staff.assistant.action.cancel')}
              variant="secondary"
              size="medium"
              style={{ flex: 1 }}
              busy={busy === 'cancel'}
              disabled={busy !== null}
              onPress={() => void press('cancel')}
            />
          </View>
        </>
      ) : null}
    </View>
  );
});
