/**
 * The driver's calls (0478, 0479): their own deliveries and the cash they
 * hold. Steps are state-idempotent and take no key; a payment and a receipt's
 * total take one, kept across a lost signal (staffIntentKey).
 */
import { staffRpc } from '../api';
import {
  readDeliveries,
  readDriverCash,
  type Delivery,
  type DeliveryMethod,
  type DriverCash,
} from './logic';

export async function fetchDeliveries(venueId: string): Promise<Delivery[]> {
  return readDeliveries(await staffRpc<unknown>('my_deliveries', { p_venue_id: venueId }));
}

export async function fetchDriverCash(venueId: string): Promise<DriverCash> {
  return readDriverCash(await staffRpc<unknown>('my_driver_cash', { p_venue_id: venueId }));
}

export async function moveDelivery(id: string, step: 'on_the_way' | 'delivered'): Promise<void> {
  await staffRpc<unknown>('delivery_step', { p_delivery_id: id, p_step: step });
}

export async function payDelivery(
  id: string,
  method: DeliveryMethod,
  totalIqd: number,
  key: string,
): Promise<void> {
  await staffRpc<unknown>('delivery_pay', {
    p_delivery_id: id,
    p_method: method,
    p_expected_total_iqd: totalIqd,
    p_idempotency_key: key,
  });
}

export async function takeReceiptOffCash(
  receiptId: string,
  amountIqd: number,
  key: string,
): Promise<number> {
  const res = await staffRpc<{ balance_iqd: number }>('receipt_from_balance', {
    p_receipt_id: receiptId,
    p_amount_iqd: amountIqd,
    p_idempotency_key: key,
  });
  return res.balance_iqd;
}
