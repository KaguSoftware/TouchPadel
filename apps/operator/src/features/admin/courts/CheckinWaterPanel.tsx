/**
 * Courts › Water with each booking (0454, Majed 2026-12-07): every padel
 * booking includes water bottles. The stock item that is the bottle and how
 * many leave the café store once a booking has started AND the desk marked
 * its players arrived (app.checkin_water_sweep, within two minutes). Nothing
 * leaves when a booking is made or when its start time passes without a
 * check-in. A manager or the owner sets it (app.set_checkin_water).
 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../../lib/supabase';
import { appRpc } from '../../../lib/appRpc';
import { can, useAuth } from '../../../lib/auth';
import { useLocale, pickName } from '../../../lib/i18n';
import { useVenue } from '../../../lib/venue';
import { useToast } from '../../../components/toast';
import { Button, ErrorText, Field, Select } from '../../../components/ui';
import { Panel } from '../../../components/kit';

interface WaterSetting {
  checkin_water_ingredient_id: string | null;
  checkin_water_qty: number;
}
interface StockItem {
  id: string;
  name_en: string;
  name_ar: string;
}

const QTY_CHOICES = Array.from({ length: 12 }, (_, i) => i + 1);

export function CheckinWaterPanel() {
  const { tr, locale } = useLocale();
  const { staff } = useAuth();
  const { branchId } = useVenue();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canEdit = can(staff, 'setCheckinWater');
  const key = ['checkinWater', branchId] as const;

  const settingQ = useQuery({
    queryKey: key,
    enabled: !!branchId,
    queryFn: async (): Promise<WaterSetting | null> => {
      const { data, error } = await supabase
        .from('venue_settings')
        .select('checkin_water_ingredient_id, checkin_water_qty')
        .eq('venue_id', branchId!)
        .maybeSingle();
      if (error) throw error;
      return (data as WaterSetting | null) ?? null;
    },
  });
  const itemsQ = useQuery({
    queryKey: ['checkinWaterItems', branchId],
    enabled: !!branchId && canEdit,
    queryFn: async (): Promise<StockItem[]> => {
      const { data, error } = await supabase
        .from('ingredients')
        .select('id, name_en, name_ar')
        .eq('is_active', true)
        .neq('kind', 'prepared')
        .order('name_en');
      if (error) throw error;
      return (data ?? []) as StockItem[];
    },
  });

  const [item, setItem] = useState('');
  const [qty, setQty] = useState(4);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!settingQ.data) return;
    setItem(settingQ.data.checkin_water_ingredient_id ?? '');
    setQty(settingQ.data.checkin_water_qty);
  }, [settingQ.data]);

  const dirty =
    !!settingQ.data &&
    (item !== (settingQ.data.checkin_water_ingredient_id ?? '') || qty !== settingQ.data.checkin_water_qty);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await appRpc('set_checkin_water', { p_venue_id: branchId, p_ingredient_id: item || null, p_qty: qty });
      toast.ok(tr('ws.manager.checkinWater.saved'));
      await queryClient.invalidateQueries({ queryKey: key });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const items = itemsQ.data ?? [];
  return (
    <Panel title={tr('ws.manager.checkinWater.title')} data-testid="checkin-water-panel">
      <p style={{ marginBlockStart: 0, fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>{tr('ws.manager.checkinWater.lead')}</p>
      <div style={{ display: 'flex', gap: 'var(--tp-sp-3)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Field label={tr('ws.manager.checkinWater.item')} style={{ marginBlockEnd: 0, minInlineSize: '16rem' }}>
          <Select<string>
            value={item}
            disabled={!canEdit || busy}
            onChange={setItem}
            options={[
              { value: '', label: tr('ws.manager.checkinWater.none') },
              ...items.map((i) => ({ value: i.id, label: pickName(locale, i) })),
            ]}
          />
        </Field>
        <Field label={tr('ws.manager.checkinWater.qty')} style={{ marginBlockEnd: 0, maxInlineSize: '8rem' }}>
          <Select<string>
            value={String(qty)}
            disabled={!canEdit || busy}
            onChange={(v) => setQty(Number(v))}
            options={QTY_CHOICES.map((n) => ({ value: String(n), label: String(n) }))}
          />
        </Field>
        {canEdit && (
          <Button kind="primary" icon="check" busy={busy} disabled={!dirty} onClick={() => void save()}>
            {tr('common.save')}
          </Button>
        )}
      </div>
      <ErrorText error={error} />
    </Panel>
  );
}
