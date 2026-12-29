/**
 * "Add as a new item" on a scanned receipt's line (ReceiptReview.tsx): the
 * supplier sold something the stock list does not know yet. Name, unit and what
 * one pack holds start from the line's own wording and price
 * (receiptLogic.newItemFrom); saving makes the ingredient (upsert_ingredient)
 * and the line is matched to it at once. Shelf life, levels and recipe maths
 * stay on the Ingredients page, where they always were.
 *
 * One name is enough here: the receipt is in one language, and the other name
 * can wait. Both columns are required, so the one given fills both. A name the
 * list already has is offered as the match instead of made twice.
 */
import { useState } from 'react';
import { isolate } from '@touch/i18n';
import { appRpc } from '../../../lib/appRpc';
import { pickName, useLocale } from '../../../lib/i18n';
import { Button, ErrorText, Field, Modal, inputStyle } from '../../../components/ui';
import { BilingualFields } from '../../../components/inputs';
import { MessagePresenter, SegmentedControl } from '../../../components/kit';
import { decimalKeystroke } from '../decimalInput';
import { parseQty } from '../stockLogic';
import { useStockFormat } from '../stockUi';
import type { IngredientRow } from '../stockKeys';
import { newItemFrom, sameNamed, type ReceiptLine } from './receiptLogic';

export function NewItemDialog({
  line,
  supplierName,
  items,
  onMatch,
  onClose,
}: {
  line: ReceiptLine;
  supplierName: string | null;
  /** Every item of the branch, switched-off ones too: a name is only used once. */
  items: readonly IngredientRow[];
  /** The line's item: the one just made, or the one that already had the name. */
  onMatch: (id: string, made: { unit: IngredientRow['unit']; pack_size: number | null; pack_cost_iqd: number | null } | null) => Promise<void> | void;
  onClose: () => void;
}) {
  const { tr, locale } = useLocale();
  const fmt = useStockFormat();
  const [start] = useState(() => newItemFrom(line));
  const [nameEn, setNameEn] = useState(start.nameEn);
  const [nameAr, setNameAr] = useState(start.nameAr);
  const [unit, setUnit] = useState(start.unit);
  const [pack, setPack] = useState(start.packSize);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const en = nameEn.trim();
  const ar = nameAr.trim();
  const size = parseQty(pack);
  const packBad = pack.trim() !== '' && (size === null || size <= 0);
  const same = sameNamed(items, en, ar);
  const usable = same !== null && same.is_active && (same.kind === 'purchased' || same.kind === 'retail');

  async function save() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      // The pack's price holds only for the pack it was worked out for.
      const cost = size !== null && pack === start.packSize && unit === start.unit ? start.packCost : null;
      const id = await appRpc<string>('upsert_ingredient', {
        p_name_en: en || ar,
        p_name_ar: ar || en,
        p_unit: unit,
        p_kind: 'purchased',
        p_pack_size: size,
        p_pack_cost_iqd: cost,
        p_supplier_name: supplierName,
      });
      await onMatch(id, { unit, pack_size: size, pack_cost_iqd: cost });
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={tr('ws.receipts.review.newItem.title')}
      subtitle={<bdi>{tr('ws.receipts.review.newItem.lead', { text: isolate(line.text_read) })}</bdi>}
      onClose={onClose}
      dismissible={!busy}
      footer={(close) => (
        <>
          <Button onClick={close} disabled={busy}>
            {tr('common.cancel')}
          </Button>
          <Button
            kind="primary"
            icon="plus"
            busy={busy}
            disabled={(en === '' && ar === '') || packBad || same !== null}
            onClick={() => void save()}
            data-testid="receipt.new-item.save"
          >
            {tr('ws.receipts.review.newItem.save')}
          </Button>
        </>
      )}
    >
      <BilingualFields
        labelEn={tr('ws.receipts.review.newItem.nameEn')}
        labelAr={tr('ws.receipts.review.newItem.nameAr')}
        en={nameEn}
        ar={nameAr}
        onEn={setNameEn}
        onAr={setNameAr}
        maxLength={80}
        disabled={busy}
      />
      <p style={{ marginBlockStart: 0, fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>{tr('ws.receipts.review.newItem.nameHint')}</p>
      {same && (
        <div style={{ display: 'grid', gap: 'var(--tp-sp-2)', justifyItems: 'start', marginBlockEnd: 'var(--tp-sp-3)' }}>
          <MessagePresenter tone="refused" message={tr('ws.receipts.review.newItem.exists', { name: isolate(pickName(locale, same)) })} />
          {usable && (
            <Button
              size="sm"
              kind="soft"
              icon="check"
              disabled={busy}
              onClick={() => {
                void onMatch(same.id, null);
                onClose();
              }}
              data-testid="receipt.new-item.use"
            >
              {tr('ws.receipts.review.newItem.useIt')}
            </Button>
          )}
        </div>
      )}
      <Field label={tr('ws.receipts.review.newItem.unit')} group>
        <SegmentedControl
          value={unit}
          onChange={setUnit}
          options={(['g', 'ml', 'pc'] as const).map((x) => ({ value: x, label: tr(`ws.manager.stock.ingredients.form.unitName.${x}`), disabled: busy }))}
        />
      </Field>
      <Field
        label={tr('ws.receipts.review.newItem.pack', { unit: fmt.unit(unit) })}
        optional
        style={{ marginBlockEnd: 0 }}
        hint={tr('ws.receipts.review.newItem.packHint')}
        error={packBad ? tr('ws.receipts.review.newItem.packBad') : undefined}
      >
        <input
          style={inputStyle}
          dir="ltr"
          inputMode="decimal"
          value={pack}
          disabled={busy}
          onChange={(e) => setPack(decimalKeystroke(e.target.value))}
          data-testid="receipt.new-item.pack"
        />
      </Field>
      <ErrorText error={error} />
    </Modal>
  );
}
