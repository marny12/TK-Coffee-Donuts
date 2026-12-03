import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createSeedState } from '@/data/seed';
import { canOrderItem, canOrderModifier } from '@/lib/menu-availability';
import { isPosOrderingConfigured, PosIntakeError, submitPosOrder, translateOrderLine, type PosSubmitRequest } from '@/lib/pos-intake';
import { shopStatus } from '@/lib/shop-hours';
import { createSquarePayment, SquarePaymentError } from '@/lib/square';
import type { OrderLine } from '@/lib/types';

const POS_URL = 'https://pos.example.invalid/api';
const SQUARE_URL = 'https://square.example.invalid';

/** Each test replaces fetch and service configuration; no request reaches a real service. */
function mockServices(t: TestContext, fetchImplementation: typeof fetch) {
  const variables: Record<string, string> = {
    TK_INTAKE_KEY: 'test-only-intake-key',
    TK_POS_API_URL: POS_URL,
    SQUARE_ENABLED: 'true',
    SQUARE_ENVIRONMENT: 'sandbox',
    SQUARE_APPLICATION_ID: 'test-only-application',
    SQUARE_LOCATION_ID: 'test-only-location',
    SQUARE_ACCESS_TOKEN: 'test-only-token',
    SQUARE_API_BASE_URL: SQUARE_URL,
  };
  const previous = Object.fromEntries(Object.keys(variables).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(variables)) process.env[key] = value;
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return t.mock.method(globalThis, 'fetch', fetchImplementation);
}

const orderRequest = (overrides: Partial<PosSubmitRequest> = {}): PosSubmitRequest => ({
  customerName: 'Test Customer', phone: '5555550100',
  lines: [{ itemName: 'Glazed Donut', qty: 1, mods: [], notes: [] }],
  ...overrides,
});

const acceptedOrder = () => ({
  ok: true, orderId: 'test-order-1', orderNumber: 42, subtotalC: 100, taxC: 7, totalC: 107,
  paid: false, paymentRef: '', message: 'Order received.',
});

const cardRequest = () => ({ sourceId: 'test-only-source', amountC: 107, note: 'Test order' });

function isPosError(outcomeUnknown: boolean) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof PosIntakeError, 'POS failures use the typed error rather than an unchecked exception');
    assert.equal(error.outcomeUnknown, outcomeUnknown);
    return true;
  };
}

function isSquareError(outcomeUnknown: boolean) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof SquarePaymentError, 'Square failures use the typed error rather than an unchecked exception');
    assert.equal(error.outcomeUnknown, outcomeUnknown);
    return true;
  };
}

test('menu availability excludes pending and unmapped items without hiding approved mapped choices', () => {
  const state = createSeedState();
  const glazed = state.items.find((item) => item.id === 'glazed')!;
  const latte = state.items.find((item) => item.id === 'latte')!;
  assert.equal(canOrderItem(glazed), true);
  assert.equal(canOrderItem(glazed, 'dozen'), true);
  assert.equal(canOrderItem({ ...glazed, pendingConfirmation: true }), false);
  assert.equal(canOrderItem({ ...glazed, pendingConfirmation: true }, 'dozen'), false);
  assert.equal(canOrderItem({ ...glazed, id: 'unmapped-item' }), false);
  assert.equal(canOrderItem({ ...glazed, id: 'unmapped-item' }, 'dozen'), false);
  assert.equal(canOrderItem({ ...glazed, dozenPriceCents: undefined }, 'dozen'), false);
  assert.equal(canOrderItem({ ...latte, dozenPriceCents: 1000 }, 'dozen'), false);
  assert.equal(canOrderItem(state.items.find((item) => item.id === 'dubai-donut')!), false);
  assert.equal(canOrderItem(state.items.find((item) => item.id === 'fancy-donut')!), false);
});

test('modifier availability excludes disabled, unmapped, and uncollectable priced-size choices', () => {
  const state = createSeedState();
  const caramel = state.modifiers.find((option) => option.id === 'flavor-caramel-syrup')!;
  assert.equal(canOrderModifier(caramel), true);
  assert.equal(canOrderModifier({ ...caramel, enabled: false }), false);
  assert.equal(canOrderModifier({ ...caramel, id: 'unmapped-syrup' }), false);
  assert.equal(canOrderModifier(state.modifiers.find((option) => option.id === 'addon-lychee-jelly')!), false);
  assert.equal(canOrderModifier(state.modifiers.find((option) => option.id === 'size-small-8oz')!), true);
  assert.equal(canOrderModifier(state.modifiers.find((option) => option.id === 'size-medium-12oz')!), false);
  assert.equal(canOrderModifier(state.modifiers.find((option) => option.id === 'size-large-22oz')!), false);
  assert.equal(canOrderModifier(state.modifiers.find((option) => option.group === 'sugar')!), true);
});

test('POS line translation rejects unsupported add-ons and priced sizes before submission', () => {
  const state = createSeedState();
  const line: OrderLine = {
    key: 'test-line', itemId: 'latte', name: 'Latte', categoryId: 'coffee', categoryName: 'Coffee',
    variant: 'single', quantity: 1, unitPriceCents: 439,
    selections: { flavors: {}, addons: {} }, selectionLabels: [],
  };
  assert.deepEqual(translateOrderLine(line, state.modifiers), { itemName: 'Latte', qty: 1, mods: [], notes: [] });
  assert.throws(() => translateOrderLine({ ...line, selections: { flavors: {}, addons: { 'addon-lychee-jelly': 1 } } }, state.modifiers), PosIntakeError);
  assert.throws(() => translateOrderLine({ ...line, selections: { sizeId: 'size-medium-12oz', flavors: {}, addons: {} } }, state.modifiers), PosIntakeError);
});

test('shop hours use the Eastern weekday, close on Tuesday, and honor opening and closing boundaries', () => {
  assert.equal(shopStatus(new Date('2026-12-07T11:59:00Z')).open, false);
  assert.equal(shopStatus(new Date('2026-12-07T12:00:00Z')).open, true);
  assert.equal(shopStatus(new Date('2026-12-07T19:29:59Z')).open, true);
  assert.deepEqual(shopStatus(new Date('2026-12-07T19:30:00Z')), { open: false, label: 'Closed now · opens Wednesday at 7 AM' });
  assert.deepEqual(shopStatus(new Date('2026-12-08T12:00:00Z')), { open: false, label: 'Closed today · opens Wednesday at 7 AM' });
  assert.equal(shopStatus(new Date('2026-12-09T12:00:00Z')).open, true);
  assert.equal(shopStatus(new Date('2026-12-09T19:30:00Z')).open, false);
  // It is already Tuesday in UTC, but still Monday evening at the shop.
  assert.match(shopStatus(new Date('2026-12-08T00:30:00Z')).label, /opens Wednesday/);
  // UTC Monday is still Sunday evening in Longwood.
  assert.match(shopStatus(new Date('2026-12-07T00:30:00Z')).label, /opens tomorrow/);
});

test('shop opening follows daylight saving changes instead of a fixed UTC offset', () => {
  // Spring-forward Sunday: 7 AM EDT is 11:00 UTC.
  assert.equal(shopStatus(new Date('2026-03-08T10:59:00Z')).open, false);
  assert.equal(shopStatus(new Date('2026-03-08T11:00:00Z')).open, true);
  assert.equal(shopStatus(new Date('2026-03-08T18:30:00Z')).open, false);
  // Fall-back Sunday: 7 AM EST is 12:00 UTC.
  assert.equal(shopStatus(new Date('2026-11-01T11:59:00Z')).open, false);
  assert.equal(shopStatus(new Date('2026-11-01T12:00:00Z')).open, true);
  assert.equal(shopStatus(new Date('2026-11-01T19:30:00Z')).open, false);
});

test('an absent or blank POS intake key prevents any fetch', async (t) => {
  const fetchMock = mockServices(t, async () => { throw new Error('No request should be made'); });
  for (const value of [undefined, '', '  \n\t ']) {
    if (value === undefined) delete process.env.TK_INTAKE_KEY;
    else process.env.TK_INTAKE_KEY = value;
    assert.equal(isPosOrderingConfigured(), false);
    await assert.rejects(submitPosOrder(orderRequest()), isPosError(false));
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('POS accepts a complete legitimate confirmation and sends only the expected mocked request', async (t) => {
  const request = orderRequest({ pickupNote: 'Test pickup note' });
  const response = acceptedOrder();
  const fetchMock = mockServices(t, async (input, init) => {
    assert.equal(String(input), POS_URL);
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('x-tk-intake-key'), 'test-only-intake-key');
    assert.deepEqual(JSON.parse(String(init?.body)), { action: 'onlineOrderIntake', ...request });
    return Response.json(response);
  });
  assert.equal(isPosOrderingConfigured(), true);
  const { ok: _ok, ...expected } = response;
  assert.deepEqual(await submitPosOrder(request), { ...expected, quote: false });
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('POS quote accepts exact totals without pretending that an order already exists', async (t) => {
  mockServices(t, async () => Response.json({ ok: true, quote: true, subtotalC: 100, taxC: 7, totalC: 107 }));
  const result = await submitPosOrder(orderRequest({ quoteOnly: true }));
  assert.equal(result.totalC, 107);
  assert.equal(result.quote, true);
  assert.equal(result.orderId, '');
  assert.equal(result.orderNumber, 0);
});

test('POS malformed success responses remain unknown order outcomes', async (t) => {
  const cases: [string, unknown][] = [
    ['missing totals', { ok: true, orderId: 'test-order', orderNumber: 1 }],
    ['missing order identity', { ...acceptedOrder(), orderId: undefined }],
    ['invalid order number', { ...acceptedOrder(), orderNumber: 0 }],
    ['string order number', { ...acceptedOrder(), orderNumber: '42' }],
    ['fractional amount', { ...acceptedOrder(), subtotalC: 100.5, totalC: 107.5 }],
    ['negative amount', { ...acceptedOrder(), subtotalC: -100, totalC: -93 }],
    ['string amount', { ...acceptedOrder(), totalC: '107' }],
    ['inconsistent total', { ...acceptedOrder(), totalC: 106 }],
    ['empty body object', {}],
    ['null body', null],
    ['array body', []],
    ['paid flag of the wrong type', { ...acceptedOrder(), paid: 'false' }],
    ['success flag of the wrong type', { ...acceptedOrder(), ok: 'yes' }],
  ];
  for (const [name, body] of cases) {
    await t.test(name, async (caseContext) => {
      mockServices(caseContext, async () => Response.json(body));
      await assert.rejects(submitPosOrder(orderRequest()), isPosError(true));
    });
  }
  await t.test('invalid JSON body', async (caseContext) => {
    mockServices(caseContext, async () => new Response('<html>not a receipt</html>', { status: 200 }));
    await assert.rejects(submitPosOrder(orderRequest()), isPosError(true));
  });
});

test('POS transport failures are ambiguous for submissions but not for quotes', async (t) => {
  const fetchMock = mockServices(t, async () => { throw new TypeError('Simulated connection failure'); });
  await assert.rejects(submitPosOrder(orderRequest()), isPosError(true));
  await assert.rejects(submitPosOrder(orderRequest({ quoteOnly: true })), isPosError(false));
  assert.equal(fetchMock.mock.callCount(), 2);
});

test('POS HTTP failures distinguish an explicit rejection from an ambiguous server failure', async (t) => {
  for (const status of [400, 401, 422, 500, 503]) {
    await t.test(String(status), async (caseContext) => {
      mockServices(caseContext, async () => Response.json({ ok: false, error: 'Mock shop error' }, { status }));
      await assert.rejects(submitPosOrder(orderRequest()), isPosError(status >= 500));
      await assert.rejects(submitPosOrder(orderRequest({ quoteOnly: true })), isPosError(false));
    });
  }
});

test('POS HTTP 200 business rejections remain definite failures that customers can correct', async (t) => {
  // tk-pos api/index.js returns HTTP 200 for handled onlineOrderIntake
  // validation failures, with ok:false before an order is created.
  const errorMessage = 'We need a 10-digit phone number for the pickup order.';
  mockServices(t, async () => Response.json({ ok: false, error: errorMessage }, { status: 200 }));
  await assert.rejects(submitPosOrder(orderRequest()), (error: unknown) => {
    assert.ok(error instanceof PosIntakeError);
    assert.equal(error.outcomeUnknown, false);
    assert.equal(error.message, errorMessage);
    return true;
  });
});

test('an invalid quote is rejected without claiming an order might have been placed', async (t) => {
  mockServices(t, async () => Response.json({ ok: true, subtotalC: 100, taxC: 7, totalC: 109 }));
  await assert.rejects(submitPosOrder(orderRequest({ quoteOnly: true })), isPosError(false));
});

test('Square disabled configuration fails before fetch', async (t) => {
  const fetchMock = mockServices(t, async () => { throw new Error('No payment request should be made'); });
  process.env.SQUARE_ENABLED = 'false';
  await assert.rejects(createSquarePayment(cardRequest()), isSquareError(false));
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('Square accepts a complete payment response using only a mocked endpoint and dummy token', async (t) => {
  mockServices(t, async (input, init) => {
    assert.equal(String(input), `${SQUARE_URL}/v2/payments`);
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-only-token');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.source_id, 'test-only-source');
    assert.deepEqual(body.amount_money, { amount: 107, currency: 'USD' });
    return Response.json({ payment: { id: 'test-payment-1', status: 'COMPLETED' } });
  });
  assert.deepEqual(await createSquarePayment(cardRequest()), { paymentId: 'test-payment-1', status: 'COMPLETED' });
});

test('Square transport failures remain an unknown charge outcome', async (t) => {
  mockServices(t, async () => { throw new TypeError('Simulated payment timeout'); });
  await assert.rejects(createSquarePayment(cardRequest()), isSquareError(true));
});

test('Square malformed responses and uncertain statuses do not invite a blind retry', async (t) => {
  const cases: [string, () => Response][] = [
    ['server failure', () => Response.json({ errors: [{ detail: 'Mock server failure' }] }, { status: 503 })],
    ['missing payment', () => Response.json({})],
    ['null body', () => Response.json(null)],
    ['invalid JSON', () => new Response('not JSON', { status: 200 })],
    ['pending payment', () => Response.json({ payment: { id: 'test-payment', status: 'PENDING' } })],
    ['missing status', () => Response.json({ payment: { id: 'test-payment' } })],
  ];
  for (const [name, response] of cases) {
    await t.test(name, async (caseContext) => {
      mockServices(caseContext, async () => response());
      await assert.rejects(createSquarePayment(cardRequest()), isSquareError(true));
    });
  }
});

test('Square explicitly declined or failed payments are definite failures', async (t) => {
  await t.test('declined request', async (caseContext) => {
    mockServices(caseContext, async () => Response.json({ errors: [{ detail: 'Mock decline' }] }, { status: 400 }));
    await assert.rejects(createSquarePayment(cardRequest()), isSquareError(false));
  });
  await t.test('failed payment', async (caseContext) => {
    mockServices(caseContext, async () => Response.json({ payment: { id: 'test-payment', status: 'FAILED' } }));
    await assert.rejects(createSquarePayment(cardRequest()), isSquareError(false));
  });
});
