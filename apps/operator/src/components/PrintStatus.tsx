/**
 * F-30: what happened to a print, said where it was pressed, with "Print
 * again" every time (lib/print.ts). A failure says why in words and offers
 * "Use another printer" (the system dialog) as the person's own choice;
 * nothing opens a dialog on its own any more.
 *
 *   const printer = usePrint('till_bill', () => receiptHtml());
 *   <Button onClick={() => void printer.print()}>Print</Button>
 *   <PrintStatus printer={printer} />
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useLocale } from '../lib/i18n';
import { isElectron } from '../lib/mutate';
import { inPrintOrder, joinReceipts, printMessageKey, printReceipt, printWithSystemDialog, type PrintOutcome, type PrintWhat } from '../lib/print';
import { MessagePresenter } from './kit';
import { Button } from './ui';

export type PrintState = 'idle' | 'printing' | PrintOutcome;

/** Builds one receipt; `copy` is the words that say whose copy it is, null for a plain bill. */
export type ReceiptHtml = (copy: string | null) => string | null;

export interface Printer {
  state: PrintState;
  /**
   * Print every copy. With `from`, that receipt (a payment just taken); without,
   * the last one again, or only the copies that did not come out when it failed
   * part way. Resolves with the outcome; never throws.
   */
  print: (from?: ReceiptHtml) => Promise<PrintOutcome | null>;
  /** The system dialog, for the same receipts. */
  printElsewhere: () => void;
}

const ONE_PLAIN: readonly (string | null)[] = [null];

/** The two receipts of a payment: the customer's, then the venue's. */
export function useReceiptCopies(): readonly string[] {
  const { tr } = useLocale();
  return useMemo(() => [tr('ws.kit.print.customerCopy'), tr('ws.kit.print.venueCopy')], [tr]);
}

/** One printable document: `getHtml` builds the receipt at the moment of printing (null = nothing to print). */
export function usePrint(
  what: PrintWhat,
  getHtml: ReceiptHtml,
  browser: 'page' | 'document' = 'page',
  copies: readonly (string | null)[] = ONE_PLAIN,
): Printer {
  const [state, setState] = useState<PrintState>('idle');
  const count = useRef(0);
  const html = useRef(getHtml);
  html.current = getHtml;
  /** The payment's own receipt, when one was handed in. */
  const source = useRef<ReceiptHtml | null>(null);
  /** The copies a failure left unprinted. */
  const unprinted = useRef<readonly string[] | null>(null);

  const docsNow = useCallback((): readonly string[] => {
    if (unprinted.current) return unprinted.current;
    const build = source.current ?? html.current;
    return copies.map((copy) => build(copy)).filter((doc): doc is string => Boolean(doc));
  }, [copies]);

  const print = useCallback(
    async (from?: ReceiptHtml) => {
      if (from) {
        source.current = from;
        unprinted.current = null;
      }
      const again = !from && count.current > 0;
      const docs = docsNow();
      if (docs.length === 0) return null;
      count.current += 1;
      setState('printing');
      const outcome = await inPrintOrder(async () => {
        // A browser has one dialog, not a printer: the copies go into it together.
        const jobs = isElectron() ? docs : [joinReceipts(docs) ?? ''];
        let last: PrintOutcome = { ok: true, via: 'printer' };
        for (const [i, doc] of jobs.entries()) {
          last = await printReceipt({ html: doc, what, again, browser });
          if (!last.ok) {
            unprinted.current = docs.slice(i);
            return last;
          }
        }
        unprinted.current = null;
        return last;
      });
      setState(outcome);
      return outcome;
    },
    [what, browser, docsNow],
  );
  const printElsewhere = useCallback(() => printWithSystemDialog(joinReceipts(docsNow())), [docsNow]);
  return { state, print, printElsewhere };
}

export function PrintStatus({ printer }: { printer: Printer }) {
  const { tr } = useLocale();
  const { state } = printer;
  if (state === 'idle') return null;
  if (state === 'printing') {
    return (
      <p data-no-print role="status" data-testid="print-status" data-state="printing" style={{ margin: 0, fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>
        {tr('ws.kit.print.printing')}
      </p>
    );
  }
  const failed = printMessageKey(state);
  return (
    <div data-no-print data-testid="print-status" data-state={state.ok ? 'printed' : state.reason} style={{ display: 'grid', gap: 'var(--tp-sp-2)' }}>
      {failed ? (
        <MessagePresenter tone="error" icon="printer" message={tr(failed)} />
      ) : state.ok && state.via === 'printer' ? (
        <MessagePresenter tone="success" icon="printer" message={tr('ws.kit.print.printed')} />
      ) : null}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--tp-sp-2)' }}>
        <Button size="sm" icon="printer" data-testid="print-again" onClick={() => void printer.print()}>
          {tr('ws.kit.print.again')}
        </Button>
        {failed && (
          <Button size="sm" kind="ghost" data-testid="print-elsewhere" onClick={printer.printElsewhere}>
            {tr('ws.kit.print.otherPrinter')}
          </Button>
        )}
      </div>
    </div>
  );
}
