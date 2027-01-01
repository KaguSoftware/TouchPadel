/** Who, where and which driver: the fields of a delivery, for the new order and for editing one (0479). */
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocale } from '../../lib/i18n';
import { ErrorText, Field, Select, inputStyle } from '../../components/ui';
import { WizardNote } from '../../components/StepWizard';
import { sanitizePhone } from '../desk/deskLogic';
import { DRIVERS_QUERY, type DeliveryDraft } from './deliveries';

export function DeliveryFields({ value, onChange, disabled }: { value: DeliveryDraft; onChange: (next: DeliveryDraft) => void; disabled: boolean }) {
  const { tr } = useLocale();
  const driversQ = useQuery({ ...DRIVERS_QUERY });
  const drivers = driversQ.data ?? [];
  const set = (patch: Partial<DeliveryDraft>) => onChange({ ...value, ...patch });

  // One driver is no choice: picked for the cashier.
  const only = drivers.length === 1 ? drivers[0]!.staff_id : null;
  useEffect(() => {
    if (only && !value.driverId) onChange({ ...value, driverId: only });
  }, [only, value, onChange]);

  const text = (key: 'name' | 'address' | 'note', max: number, autoFocus = false) => (
    <input
      style={inputStyle}
      value={value[key]}
      maxLength={max}
      autoFocus={autoFocus}
      autoComplete="off"
      disabled={disabled}
      data-testid={`delivery.${key}`}
      onChange={(e) => set({ [key]: e.target.value })}
    />
  );
  return (
    <div style={{ display: 'grid', gap: 'var(--tp-sp-3)' }}>
      <Field label={tr('ws.cashier.customerDelivery.name')} required style={{ marginBlockEnd: 0 }}>
        {text('name', 60, true)}
      </Field>
      <Field label={tr('ws.cashier.customerDelivery.phone')} required style={{ marginBlockEnd: 0 }}>
        <input
          style={inputStyle}
          type="tel"
          dir="ltr"
          inputMode="tel"
          autoComplete="off"
          maxLength={30}
          value={value.phone}
          disabled={disabled}
          data-testid="delivery.phone"
          onChange={(e) => set({ phone: sanitizePhone(e.target.value) })}
        />
      </Field>
      <Field label={tr('ws.cashier.customerDelivery.address')} required style={{ marginBlockEnd: 0 }}>
        {text('address', 300)}
      </Field>
      <Field label={tr('ws.cashier.customerDelivery.note')} optional style={{ marginBlockEnd: 0 }}>
        {text('note', 300)}
      </Field>
      {driversQ.isSuccess && drivers.length === 0 ? (
        <WizardNote tone="refused">{tr('ws.cashier.customerDelivery.noDrivers')}</WizardNote>
      ) : (
        <Field label={tr('ws.cashier.customerDelivery.driver')} required style={{ marginBlockEnd: 0 }}>
          <div data-testid="delivery.driver">
            <Select
              value={value.driverId}
              onChange={(driverId) => set({ driverId })}
              placeholder={tr('ws.cashier.customerDelivery.driverPick')}
              disabled={disabled}
              options={drivers.map((d) => ({ value: d.staff_id, label: d.name }))}
              style={{ inlineSize: '100%' }}
            />
          </div>
        </Field>
      )}
      <ErrorText error={driversQ.error} style={{ marginBlock: 0 }} />
    </div>
  );
}
