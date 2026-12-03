import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OrderValidationError, parseOrderRequest } from '@/lib/order-validation';
import type { AppState, MenuItem, ModifierOption } from '@/lib/types';

function menu(): Pick<AppState, 'items' | 'modifiers'> {
  const item = (overrides: Partial<MenuItem>): MenuItem => ({
    id: 'latte', categoryId: 'coffee', subgroup: 'Hot', name: 'Latte', priceCents: 400,
    description: '', tags: [], isDrink: true, isIced: false, source: 'repo-index.html', ...overrides,
  });
  const modifier = (overrides: Partial<ModifierOption>): ModifierOption => ({
    id: 'vanilla', group: 'flavor', subgroup: 'Syrups', name: 'Vanilla', priceCents: 79,
    enabled: true, categoryIds: ['coffee'], source: 'repo-index.html', ...overrides,
  });
  return {
    items: [
      item({}),
      item({ id: 'iced-latte', name: 'Iced Latte', isIced: true }),
      item({ id: 'glazed', name: 'Glazed', categoryId: 'donuts', isDrink: false, priceCents: 159, dozenPriceCents: 1590 }),
      item({ id: 'pending', name: 'Pending Item', pendingConfirmation: true }),
    ],
    modifiers: [
      modifier({}),
      modifier({ id: 'large', name: 'Large', group: 'size', priceCents: 100 }),
      modifier({ id: 'half-sugar', name: '50%', group: 'sugar', priceCents: 0 }),
      modifier({ id: 'less-ice', name: 'Less ice', group: 'ice', priceCents: 0 }),
      modifier({ id: 'oat', name: 'Oat Milk', group: 'addon' }),
      modifier({ id: 'disabled', name: 'Unavailable syrup', enabled: false }),
      modifier({ id: 'tea-only', name: 'Tea syrup', categoryIds: ['matcha'] }),
    ],
  };
}

function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    customerType: 'guest', name: 'Manny', phone: '(321) 972-1239',
    lines: [{ itemId: 'latte', quantity: 1 }], ...overrides,
  };
}

function rejects(raw: unknown, pattern?: RegExp): void {
  assert.throws(() => parseOrderRequest(raw, menu()), (error: unknown) => {
    assert.ok(error instanceof OrderValidationError);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

test('valid guest orders retain every line and receive only documented defaults', () => {
  const state = menu();
  const raw = request({ name: '  Manny  ', note: '  Please call on arrival.  ', lines: [
    { itemId: 'latte', quantity: 2 },
    { itemId: 'glazed', variant: 'dozen', quantity: 1 },
  ] });
  const original = structuredClone(raw);
  const validated = parseOrderRequest(raw, state);
  assert.equal(validated.name, 'Manny');
  assert.equal(validated.phone, '(321) 972-1239');
  assert.equal(validated.note, 'Please call on arrival.');
  assert.equal(validated.payMethod, 'pickup');
  assert.deepEqual(validated.lines, [
    { itemId: 'latte', variant: 'single', quantity: 2, selections: { flavors: {}, addons: {} } },
    { itemId: 'glazed', variant: 'dozen', quantity: 1, selections: { flavors: {}, addons: {} } },
  ]);
  assert.deepEqual(raw, original, 'validation does not mutate the customer request');
});

test('account checkout allows absent or empty guest contact fields', () => {
  const validated = parseOrderRequest(request({ customerType: 'account', name: undefined, phone: '' }), menu());
  assert.equal(validated.customerType, 'account');
  assert.equal(validated.name, undefined);
  assert.equal(validated.phone, undefined);
});

test('valid card requests and applicable drink selections are preserved', () => {
  const selections = { sizeId: 'large', sugarId: 'half-sugar', iceId: 'less-ice', flavors: { vanilla: 2 }, addons: { oat: 1 } };
  const validated = parseOrderRequest(request({ payMethod: 'square', sourceId: 'test-card-source', lines: [
    { itemId: 'iced-latte', variant: 'single', quantity: 1, selections },
  ] }), menu());
  assert.equal(validated.payMethod, 'square');
  assert.equal(validated.sourceId, 'test-card-source');
  assert.deepEqual(validated.lines[0].selections, selections);
});

test('null, scalar, and malformed order bodies fail with a customer-safe error', () => {
  for (const raw of [null, undefined, 'order', 2, true, [], new Date(), {}]) rejects(raw);
  for (const lines of [null, {}, [], [null], [1], ['latte']]) rejects(request({ lines }));
});

test('line count and item quantities are rejected instead of truncated or clamped', () => {
  const fifty = Array.from({ length: 50 }, () => ({ itemId: 'latte', quantity: 1 }));
  assert.equal(parseOrderRequest(request({ lines: fifty }), menu()).lines.length, 50);
  rejects(request({ lines: [...fifty, { itemId: 'latte', quantity: 1 }] }), /up to 50/);
  for (const quantity of [undefined, null, '2', 0, -1, 1.5, 100, NaN, Infinity, -Infinity]) {
    rejects(request({ lines: [{ itemId: 'latte', quantity }] }), /whole number from 1 to 99/);
  }
  assert.equal(parseOrderRequest(request({ lines: [{ itemId: 'latte', quantity: 99 }] }), menu()).lines[0].quantity, 99);
});

test('guest contact, optional fields, and payment choices have strict runtime types and lengths', () => {
  for (const field of ['name', 'phone', 'note', 'sourceId']) {
    for (const value of [null, 123, {}, []]) rejects(request({ [field]: value }), /must be text/);
  }
  for (const name of ['', ' ', 'a'.repeat(81)]) rejects(request({ name }));
  for (const phone of ['', ' ', 'call me', '123', '1234567890123456', '321\n9721239']) rejects(request({ phone }));
  rejects(request({ note: 'x'.repeat(201) }), /200 characters/);
  rejects(request({ sourceId: 'x'.repeat(201) }), /200 characters/);
  for (const customerType of [undefined, null, '', 'admin', 1]) rejects(request({ customerType }));
  for (const payMethod of [null, '', 'cash', 1]) rejects(request({ payMethod }));
  rejects(request({ payMethod: 'square' }), /Card details are missing/);
  rejects(request({ payMethod: 'square', sourceId: ' ' }), /Card details are missing/);
  assert.equal(parseOrderRequest(request({ phone: '+44 20 7946 0958' }), menu()).phone, '+44 20 7946 0958');
});

test('unknown and pending items or unavailable variants are never silently substituted', () => {
  for (const itemId of [undefined, null, {}, 'not-on-menu', 'pending']) {
    rejects(request({ lines: [{ itemId, quantity: 1 }] }));
  }
  for (const variant of [null, 'half-dozen', '', 2]) {
    rejects(request({ lines: [{ itemId: 'glazed', variant, quantity: 1 }] }), /Choose single or dozen/);
  }
  rejects(request({ lines: [{ itemId: 'latte', variant: 'dozen', quantity: 1 }] }), /not available/);
  const invalidDozen = menu();
  invalidDozen.items.find((item) => item.id === 'glazed')!.dozenPriceCents = NaN;
  assert.throws(() => parseOrderRequest(request({ lines: [{ itemId: 'glazed', variant: 'dozen', quantity: 1 }] }), invalidDozen), OrderValidationError);
});

test('malformed selections and unknown selection fields are rejected', () => {
  for (const selections of [null, [], 1, 'large', { mysteryChoice: true }, { flavors: null }, { addons: [] }]) {
    rejects(request({ lines: [{ itemId: 'latte', quantity: 1, selections }] }));
  }
  rejects(request({ extraField: true }), /unrecognized field/);
  rejects(request({ lines: [{ itemId: 'latte', quantity: 1, price: 0 }] }), /unrecognized choice/);
});

test('modifier ids must have the correct group, be enabled, and apply to the item', () => {
  const badSelections = [
    { sizeId: null }, { sizeId: 'vanilla' }, { sugarId: 'large' }, { iceId: 'less-ice' },
    { flavors: { oat: 1 } }, { addons: { vanilla: 1 } },
    { flavors: { missing: 1 } }, { flavors: { disabled: 1 } }, { flavors: { 'tea-only': 1 } },
  ];
  for (const selections of badSelections) {
    rejects(request({ lines: [{ itemId: 'latte', quantity: 1, selections }] }));
  }
  rejects(request({ lines: [{ itemId: 'glazed', quantity: 1, selections: { flavors: { vanilla: 1 } } }] }));
  rejects(request({ lines: [{ itemId: 'glazed', quantity: 1, selections: { sugarId: 'half-sugar' } }] }));
});

test('modifier quantities cannot exploit pricing clamps or leave invalid selections in the receipt', () => {
  for (const quantity of [undefined, null, '1', 0, -1, 0.5, 11, NaN, Infinity]) {
    rejects(request({ lines: [{ itemId: 'latte', quantity: 1, selections: { flavors: { vanilla: quantity } } }] }), /whole number from 1 to 10/);
    rejects(request({ lines: [{ itemId: 'latte', quantity: 1, selections: { addons: { oat: quantity } } }] }), /whole number from 1 to 10/);
  }
  const validated = parseOrderRequest(request({ lines: [{ itemId: 'latte', quantity: 1, selections: { flavors: { vanilla: 10 } } }] }), menu());
  assert.equal(validated.lines[0].selections.flavors.vanilla, 10);
});

test('an invalid line aborts the entire order instead of dropping that line', () => {
  rejects(request({ lines: [
    { itemId: 'latte', quantity: 1 },
    { itemId: 'pending', quantity: 1 },
  ] }), /not available/);
});
