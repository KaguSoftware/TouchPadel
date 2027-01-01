/**
 * The guest bill — SOW L456, "Printed or on-screen bill for the guest".
 *
 * There was neither. The till could take the money and had no way to show the
 * guest what they were paying for, which is also the thing a cashier hands
 * across when a total is questioned.
 *
 * On-screen satisfies the clause today; the thermal path (L425-433, Arabic
 * composed as a rendered image because low-cost printers cannot shape it from
 * their built-in fonts) is the Electron half and lands with the print pipeline.
 * This component is deliberately the same markup either way: `GlobalStyles`
 * already carries a print stylesheet keyed on `data-no-print`. On a station
 * whose printer is missing or failing, the system dialog is offered as "Use
 * another printer" beside the message that says so (F-30), never opened by
 * itself.
 *
 * Money comes from `tabTotals`, the same computation the settle buttons use —
 * a bill that disagrees with the amount charged is worse than no bill. That
 * includes the court fee on a booking's bill (a server figure the caller put
 * into the totals): it is printed on its own line between the goods and the
 * total, so "one payment for court and cafe" reads as what it is. The receipt
 * document is built from this markup, so the line prints on paper as well.
 */
import { useEffect, useRef, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { formatIQD, formatTime } from '@touch/i18n';
import { BRAND_FAMILY, fontFaceCssFrom } from '@touch/ui';
// The two faces the receipt sets, carried as base64 rather than as a path — see
// buildReceiptDoc for why a path cannot work there. Imported from the canonical
// copies in packages/ui, not from this app's public/ mirror, because Vite refuses
// to import out of publicDir and because the mirror is a build artefact.
import lamaRegularSrc from '../../../../../packages/ui/fonts/lama/woff2/LamaSans-Regular.woff2?inline';
import lamaBoldSrc from '../../../../../packages/ui/fonts/lama/woff2/LamaSans-Bold.woff2?inline';
import { useLocale, pickName } from '../../lib/i18n';
import { Button, Modal } from '../../components/ui';
import { usePrint, useReceiptCopies, PrintStatus } from '../../components/PrintStatus';
import type { PrintWhat } from '../../lib/print';
import type { TabTotals } from './tabTotals';

/**
 * THE FONT CANNOT BE A PATH HERE. Main loads this document as
 * `data:text/html;charset=utf-8,…` (operator-shell print-receipt.ts), and a
 * `data:` URL has an opaque origin with no base to resolve against, so
 * `url('/fonts/lama/…')` — the form every other surface uses — resolves to
 * nothing and the receipt silently prints in Segoe UI. The bytes have to travel
 * inside the document, which is what the `?inline` imports above are for. Do not
 * "tidy" these back into paths.
 *
 * Two faces only. The bill sets 400 for lines and 700 for the totals row and the
 * venue name, nothing else, and each face costs ~60KB of base64 in a string that
 * is then percent-encoded into the URL.
 */
const RECEIPT_FACE_SRC: Readonly<Record<string, string>> = {
  'LamaSans-Regular': lamaRegularSrc,
  'LamaSans-Bold': lamaBoldSrc,
};

/**
 * `fontFaceCssFrom` walks all seven shipped faces; the five this document does
 * not carry are dropped by the sentinel rather than emitted with a dead `src`.
 * If that helper ever stops separating its rules with a blank line the filter
 * misses and those five ship pointing at `about:invalid` — inert, because the
 * receipt never selects a weight they would match.
 */
const UNCARRIED = 'about:invalid';
const receiptFontCss = fontFaceCssFrom((face) => RECEIPT_FACE_SRC[face.file] ?? UNCARRIED)
  .split('\n\n')
  .filter((rule) => !rule.includes(UNCARRIED))
  .join('\n');

/**
 * Wrap the on-screen bill markup as a self-contained document for the thermal
 * pipeline (main renders it at 576px in an offscreen window). The CSS vars the
 * screen styles lean on don't exist there — define the two that matter, on
 * paper-white with ink-black text. dir carries the Arabic layout, and the brand
 * family shapes it: the printer only ever receives pixels, so whatever Chromium
 * composes here is literally what the guest is handed.
 */
export function buildReceiptDoc(billHtml: string, dir: 'ltr' | 'rtl', copy: string | null = null): string {
  // Whose copy it is (fixed words from the catalogs), first on the paper.
  const label = copy ? `<div data-copy style="text-align:center;font-weight:700;margin-block-end:0.3rem">${copy}</div>` : '';
  return `<!doctype html><html dir="${dir}"><head><meta charset="utf-8"><style>
    ${receiptFontCss}
    :root { --tp-muted-fg: #444; --tp-border: #000; }
    html, body { margin: 0; padding: 0; background: #fff; color: #000; }
    body { font-family: '${BRAND_FAMILY}', system-ui, 'Segoe UI', Tahoma, sans-serif; font-size: 26px;
           padding: 12px 16px; }
    table { inline-size: 100%; }
  </style></head><body>${label}${billHtml}</body></html>`;
}

export interface BillLine {
  id: string;
  qty: number;
  line_total_iqd: number;
  voided: boolean;
  menu_item: { name_en: string; name_ar: string } | null;
  variant: { name_en: string; name_ar: string } | null;
  order_item_modifiers: {
    qty: number;
    price_delta_iqd: number;
    modifier: { name_en: string; name_ar: string } | null;
  }[];
}

export interface BillOrder {
  id: string;
  status: string;
  order_items: BillLine[];
}

interface BillPaperProps {
  venueName: string;
  /** Table number, guest name or tab label — whatever identifies this bill. */
  heading: string;
  orders: readonly BillOrder[];
  totals: TabTotals;
  /** "Court fee · Court 2" — printed when `totals.court` is above zero. */
  courtLabel?: string;
  payments: readonly { id: string; method: string; amount_iqd: number }[];
  taxInclusive: boolean;
  /**
   * A line printed under the heading (F-56): a receipt for a sale the server
   * has not confirmed yet says so on the paper itself.
   */
  note?: string;
  /** 0479: where it goes, for the driver and the bag. */
  delivery?: { customer_name: string; phone: string; address: string; note: string | null };
}

type Words = Pick<ReturnType<typeof useLocale>, 'tr' | 'locale'>;

/** The bill itself. No hooks: it is also drawn off the screen, for a receipt that prints by itself. */
function BillPaper({ venueName, heading, orders, totals, courtLabel, payments, taxInclusive, note, delivery, tr, locale, paperRef }: BillPaperProps & Words & { paperRef?: Ref<HTMLDivElement> }) {
  const lines = orders
    .filter((o) => o.status !== 'voided')
    .flatMap((o) => o.order_items.filter((i) => !i.voided));
  return (
    // data-bill so the print stylesheet can isolate it from the shell.
    <div data-bill ref={paperRef} style={{ fontSize: '0.9rem' }}>
      <div style={{ textAlign: 'center', marginBlockEnd: '0.6rem' }}>
        <div style={{ fontWeight: 700 }}>{venueName}</div>
        <div style={{ color: 'var(--tp-muted-fg)' }}>{heading}</div>
        {delivery && (
          <div data-delivery style={{ marginBlockStart: '0.3rem', overflowWrap: 'anywhere' }}>
            <div style={{ fontWeight: 700 }}>
              <bdi>{delivery.address}</bdi>
            </div>
            <div>
              <bdi>{delivery.customer_name}</bdi> · <bdi dir="ltr">{delivery.phone}</bdi>
            </div>
            {delivery.note && (
              <div>
                <bdi>{delivery.note}</bdi>
              </div>
            )}
          </div>
        )}
        <div style={{ color: 'var(--tp-muted-fg)', fontSize: '0.8rem' }}>
          {formatTime(new Date(), locale)}
        </div>
        {note && (
          <div data-testid="bill-note" style={{ fontWeight: 700, fontSize: '0.8rem', marginBlockStart: '0.3rem' }}>
            {note}
          </div>
        )}
      </div>

      <table style={{ inlineSize: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id}>
              <td style={{ textAlign: 'start', paddingBlock: '0.15rem' }}>
                {l.qty}× {pickName(locale, l.menu_item)}
                {l.variant && ` (${pickName(locale, l.variant)})`}
                {/* Modifiers are itemised: "why is this 1,000 more?" is the
                    most common question a bill has to answer by itself. */}
                {l.order_item_modifiers.length > 0 && (
                  <div style={{ color: 'var(--tp-muted-fg)', fontSize: '0.8rem' }}>
                    {l.order_item_modifiers
                      .map((m) => pickName(locale, m.modifier))
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                )}
              </td>
              <td style={{ textAlign: 'end', whiteSpace: 'nowrap', paddingBlock: '0.15rem' }}>
                {formatIQD(l.line_total_iqd, locale)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <hr style={{ border: 'none', borderBlockStart: '1px solid var(--tp-border)' }} />

      <BillRow label={tr('common.subtotal')} value={formatIQD(totals.subtotal, locale)} />
      {totals.discount > 0 && (
        <BillRow label={tr('common.discount')} value={`−${formatIQD(totals.discount, locale)}`} />
      )}
      {totals.tax > 0 && (
        <BillRow
          // SOW L708-710: the rate is configurable and shown SEPARATELY on the
          // bill. When it is inclusive it is stated as already contained
          // rather than added again.
          label={taxInclusive ? tr('op.till.taxIncluded') : tr('op.till.tax')}
          value={formatIQD(totals.tax, locale)}
        />
      )}
      {totals.court > 0 && (
        <BillRow label={courtLabel ?? tr('ws.cashier.detail.courtFee')} value={formatIQD(totals.court, locale)} />
      )}
      <BillRow label={tr('common.total')} value={formatIQD(totals.total, locale)} strong />

      {payments.map((p) => (
        <BillRow
          key={p.id}
          label={tr(p.method === 'cash' ? 'op.till.payCash' : 'op.till.payCard')}
          value={`−${formatIQD(p.amount_iqd, locale)}`}
        />
      ))}
      {/* Only after a payment: before one, "still to pay" is the total on
          the line above, printed twice. It also used to put the amount inside
          its label with an empty value column, so it sat out of line with
          every other figure on the bill. */}
      {payments.length > 0 && totals.due > 0 && (
        <BillRow label={tr('ws.cashier.payment.stillToPay')} value={formatIQD(totals.due, locale)} strong />
      )}

      <p style={{ textAlign: 'center', color: 'var(--tp-muted-fg)', marginBlockStart: '0.8rem' }}>
        {tr('op.till.billThanks')}
      </p>
    </div>
  );
}

/** The receipt document for a bill that is not on the screen (a payment just taken). */
export function billReceiptHtml(bill: BillPaperProps, words: Words & { dir: 'ltr' | 'rtl' }, copy: string | null): string {
  const host = document.createElement('div');
  const root = createRoot(host);
  flushSync(() => root.render(<BillPaper {...bill} tr={words.tr} locale={words.locale} />));
  const html = host.innerHTML;
  root.unmount();
  return buildReceiptDoc(html, words.dir, copy);
}

export function BillView({
  onClose,
  autoPrint = false,
  printWhat = 'till_bill',
  ...bill
}: BillPaperProps & {
  onClose(): void;
  /** Print once as it opens: the shop desk prints its receipts after every sale (0244). */
  autoPrint?: boolean;
  /** F-30: what the monitoring report calls a failed print of this bill. */
  printWhat?: PrintWhat;
}) {
  const { tr, locale, dir } = useLocale();
  const paper = { ...bill, tr, locale };

  // Thermal (SOW L425-433: Arabic as a rendered image). F-30: a missing or
  // failed printer is said under the buttons, reported to monitoring, and
  // offers Print again and the system dialog (lib/print.ts) — it no longer
  // opens the system dialog on its own. Browser mode prints with the browser.
  const billRef = useRef<HTMLDivElement>(null);
  // Paid: the customer's receipt and the venue's. Not paid yet: one bill, to show what is owed.
  const copies = useReceiptCopies();
  const printer = usePrint(
    printWhat,
    (copy) => (billRef.current ? buildReceiptDoc(billRef.current.outerHTML, dir, copy) : null),
    'page',
    bill.payments.length > 0 ? copies : undefined,
  );
  async function printBill() {
    await printer.print();
  }

  // Once per bill: the ref keeps a re-render (a query refresh) from printing twice.
  const printed = useRef(false);
  useEffect(() => {
    if (!autoPrint || printed.current) return;
    printed.current = true;
    void printBill();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- printBill reads the rendered bill, once
  }, [autoPrint]);

  return (
    <Modal title={tr('op.till.bill')} onClose={onClose}>
      <BillPaper paperRef={billRef} {...paper} />

      <div data-no-print style={{ display: 'grid', gap: '0.5rem' }}>
        <PrintStatus printer={printer} />
        <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
          <Button onClick={onClose}>{tr('common.close')}</Button>
          <Button kind="primary" icon="printer" busy={printer.state === 'printing'} onClick={() => void printBill()}>
            {tr('op.till.printBill')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function BillRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        gap: '0.5rem',
        fontWeight: strong ? 700 : 400,
        paddingBlock: '0.1rem',
      }}
    >
      <span>{label}</span>
      <span dir="ltr">{value}</span>
    </div>
  );
}
