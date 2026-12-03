import { CATEGORIES } from '@/data/seed';
import { lineKey, selectionLabels, unitPriceCents } from '@/lib/pricing';
import { isPosOrderingConfigured, PosIntakeError, submitPosOrder, translateOrderLines, type PosIntakeLine } from '@/lib/pos-intake';
import { OrderValidationError, parseOrderRequest, type ValidatedOrderRequest } from '@/lib/order-validation';
import { getSessions } from '@/lib/server-session';
import { createSquarePayment, SquarePaymentError, squareConfig } from '@/lib/square';
import { getState, updateState } from '@/lib/store';
import type { Order, OrderLine } from '@/lib/types';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

/**
 * THE ordering door. Every website order is forwarded to the TK POS
 * (onlineOrderIntake) — the POS validates and re-prices it from its own
 * book and works it from its Orders tab. Two ways to pay:
 *  - pickup (default): the order lands at the POS unpaid; the customer
 *    pays at the shop.
 *  - square: the POS quotes the exact total first, Square charges the
 *    card, and ONLY on Square's confirmation does the order go to the
 *    POS marked paid with the Square payment id as its reference.
 * The record saved in this site's own store afterwards is a receipt
 * copy (customer history + admin list) — the POS is the working book.
 */

const SHOP_PHONE = '(321) 972-1239';

export async function POST(request: Request) {
  if (!isPosOrderingConfigured()) {
    return NextResponse.json({ error: `Online ordering is currently unavailable. Please call ${SHOP_PHONE} to order.`, needsOrderCheck: false }, { status: 503 });
  }
  const raw: unknown = await request.json().catch(() => null);
  const [sessions, state] = await Promise.all([getSessions(), getState()]);
  let body: ValidatedOrderRequest;
  try {
    body = parseOrderRequest(raw, state);
  } catch (error) {
    if (error instanceof OrderValidationError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }

  let customerId: string | undefined;
  let customerName = body.name ?? '';
  let customerPhone = body.phone ?? '';
  let customerEmail: string | undefined;
  if (body.customerType === 'account') {
    const customer = sessions.customer?.id ? state.customers.find((candidate) => candidate.id === sessions.customer?.id) : undefined;
    if (!customer) return NextResponse.json({ error: 'Log in or create an account first, or check out as guest.' }, { status: 401 });
    customerId = customer.id;
    customerName = customer.name;
    customerPhone = customer.phone;
    customerEmail = customer.email;
  } else if (!customerName || !customerPhone) {
    return NextResponse.json({ error: 'Guest checkout needs a name and phone for pickup.' }, { status: 400 });
  }

  const lines: OrderLine[] = [];
  for (const incoming of body.lines) {
    const item = state.items.find((candidate) => candidate.id === incoming.itemId);
    if (!item) return NextResponse.json({ error: 'One item is no longer on the menu.' }, { status: 400 });
    const { quantity, selections, variant } = incoming;
    const category = CATEGORIES.find((candidate) => candidate.id === item.categoryId);
    lines.push({
      key: lineKey(item.id, variant, selections),
      itemId: item.id,
      name: item.name,
      categoryId: item.categoryId,
      categoryName: category?.name ?? item.categoryId,
      variant,
      quantity,
      unitPriceCents: unitPriceCents(item, variant, selections, state.modifiers),
      selections,
      selectionLabels: selectionLabels(item, selections, state.modifiers),
    });
  }

  // Translate website lines → POS intake lines (names the POS book knows).
  let intakeLines: PosIntakeLine[];
  try {
    intakeLines = translateOrderLines(lines, state.modifiers);
  } catch (error) {
    if (error instanceof PosIntakeError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
  const pickupNote = body.note;
  const baseIntake = { customerName, phone: customerPhone, pickupNote, lines: intakeLines };

  let created: Awaited<ReturnType<typeof submitPosOrder>>;
  if (body.payMethod === 'square') {
    const cfg = squareConfig();
    if (!cfg.active) {
      return NextResponse.json(
        { error: 'Paying by card online is not turned on yet — please choose pay at the shop, or call us.', needsOrderCheck: false },
        { status: 503 },
      );
    }
    const sourceId = body.sourceId;
    if (!sourceId) return NextResponse.json({ error: 'Card details are missing — please try again.' }, { status: 400 });

    // 1) The POS quotes the exact total from its own book.
    let quote: Awaited<ReturnType<typeof submitPosOrder>>;
    try {
      quote = await submitPosOrder({ ...baseIntake, quoteOnly: true });
    } catch (error) {
      if (error instanceof PosIntakeError) return NextResponse.json({ error: error.message, needsOrderCheck: false }, { status: 502 });
      throw error;
    }
    // 2) Square charges that exact total. No confirmation, no order.
    let payment: { paymentId: string; status: string };
    try {
      payment = await createSquarePayment({
        sourceId,
        amountC: quote.totalC,
        note: `TK Coffee & Donuts online order — ${customerName} · ${customerPhone}`,
      });
    } catch (error) {
      if (error instanceof SquarePaymentError) return NextResponse.json({ error: error.message, needsOrderCheck: error.outcomeUnknown }, { status: error.outcomeUnknown ? 502 : 402 });
      throw error;
    }
    // 3) Only now does the order reach the POS, marked paid.
    try {
      created = await submitPosOrder({
        ...baseIntake,
        paid: { processor: 'square', ref: payment.paymentId },
        clientQuotedTotalC: quote.totalC,
      });
    } catch (error) {
      console.error('Square payment confirmed but POS intake failed', payment.paymentId, error);
      return NextResponse.json(
        {
          error: `Your card payment was confirmed, but we could not confirm the order with the shop. Please call ${SHOP_PHONE} and give payment number ${payment.paymentId} before ordering again.`,
          needsOrderCheck: true,
        },
        { status: 500 },
      );
    }
  } else {
    try {
      created = await submitPosOrder(baseIntake);
    } catch (error) {
      if (error instanceof PosIntakeError) return NextResponse.json({ error: error.message, needsOrderCheck: error.outcomeUnknown }, { status: 502 });
      throw error;
    }
  }

  // Receipt copy for customer history + the site admin list. The POS
  // order number and POS total are the real ones.
  const order: Order = {
    id: `pos_${created.orderId}`,
    number: created.orderNumber,
    createdAt: new Date().toISOString(),
    customerType: body.customerType,
    customerId,
    customerName,
    customerPhone,
    customerEmail,
    lines,
    totalCents: created.totalC,
    status: 'New',
    posOrderId: created.orderId,
    posPaymentRef: created.paymentRef || undefined,
    paidOnline: created.paid,
  };
  let receiptSaved = true;
  try {
    await updateState((draft) => { draft.orders.unshift(order); });
  } catch {
    receiptSaved = false;
    console.error('POS order accepted but website receipt could not be saved', created.orderId);
  }

  return NextResponse.json({ ok: true, order, receiptSaved });
}
