import { optionApplies } from '@/lib/pricing';
import type { AppState, CartSelection, MenuItem, ModifierGroup, ModifierOption } from '@/lib/types';

export class OrderValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrderValidationError';
  }
}

export interface ValidatedOrderLine {
  itemId: string;
  variant: 'single' | 'dozen';
  quantity: number;
  selections: CartSelection;
}

export interface ValidatedOrderRequest {
  customerType: 'guest' | 'account';
  name?: string;
  phone?: string;
  note?: string;
  payMethod: 'pickup' | 'square';
  sourceId?: string;
  lines: ValidatedOrderLine[];
}

type MenuState = Pick<AppState, 'items' | 'modifiers'>;
type RecordValue = Record<string, unknown>;

function record(value: unknown, message: string): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new OrderValidationError(message);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new OrderValidationError(message);
  }
  return value as RecordValue;
}

function knownFields(value: RecordValue, allowed: string[], message: string): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new OrderValidationError(message);
  }
}

function optionalText(value: unknown, label: string, maxLength: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new OrderValidationError(`${label} must be text.`);
  const text = value.trim();
  if (text.length > maxLength) {
    throw new OrderValidationError(`${label} must be ${maxLength} characters or fewer.`);
  }
  return text || undefined;
}

function integerQuantity(value: unknown, maximum: number, message: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > maximum) {
    throw new OrderValidationError(message);
  }
  return value;
}

function selectedOption(
  id: unknown,
  group: ModifierGroup,
  item: MenuItem,
  modifiers: ModifierOption[],
): ModifierOption {
  if (typeof id !== 'string' || !id) {
    throw new OrderValidationError(`Choose a valid ${group} option for ${item.name}.`);
  }
  const option = modifiers.find((candidate) => candidate.id === id);
  if (!option || option.group !== group || !optionApplies(option, item)) {
    throw new OrderValidationError(`A ${group} choice is no longer available for ${item.name}. Please choose again.`);
  }
  return option;
}

function quantitySelections(
  value: unknown,
  group: 'flavor' | 'addon',
  item: MenuItem,
  modifiers: ModifierOption[],
): Record<string, number> {
  if (value === undefined) return {};
  const choices = record(value, `Choose valid ${group === 'flavor' ? 'flavors' : 'add-ons'} for ${item.name}.`);
  const validated: [string, number][] = [];
  for (const [id, rawQuantity] of Object.entries(choices)) {
    const option = selectedOption(id, group, item, modifiers);
    const quantity = integerQuantity(rawQuantity, 10, `${option.name} quantity must be a whole number from 1 to 10.`);
    validated.push([id, quantity]);
  }
  return Object.fromEntries(validated);
}

function parseSelections(value: unknown, item: MenuItem, variant: ValidatedOrderLine['variant'], modifiers: ModifierOption[]): CartSelection {
  const choices = value === undefined ? {} : record(value, `Choose valid options for ${item.name}.`);
  knownFields(choices, ['sizeId', 'sugarId', 'iceId', 'flavors', 'addons'], `An option for ${item.name} was not recognized. Please choose again.`);

  const selections: CartSelection = {
    flavors: quantitySelections(choices.flavors, 'flavor', item, modifiers),
    addons: quantitySelections(choices.addons, 'addon', item, modifiers),
  };
  if (choices.sizeId !== undefined) {
    if (variant === 'dozen') throw new OrderValidationError('Size choices are not available for dozen orders.');
    selections.sizeId = selectedOption(choices.sizeId, 'size', item, modifiers).id;
  }
  if (choices.sugarId !== undefined) {
    if (!item.isDrink) throw new OrderValidationError(`Sugar choices are not available for ${item.name}.`);
    selections.sugarId = selectedOption(choices.sugarId, 'sugar', item, modifiers).id;
  }
  if (choices.iceId !== undefined) {
    if (!item.isDrink || !item.isIced) throw new OrderValidationError(`Ice choices are not available for ${item.name}.`);
    selections.iceId = selectedOption(choices.iceId, 'ice', item, modifiers).id;
  }
  return selections;
}

/** Validate the entire request before quoting, charging, or sending anything to the POS. */
export function parseOrderRequest(raw: unknown, state: MenuState): ValidatedOrderRequest {
  const body = record(raw, 'Send a valid order and try again.');
  knownFields(body, ['customerType', 'name', 'phone', 'note', 'payMethod', 'sourceId', 'lines'], 'The order contains an unrecognized field. Please refresh and try again.');
  if (body.customerType !== 'guest' && body.customerType !== 'account') {
    throw new OrderValidationError('Choose guest checkout or sign in to your account.');
  }
  const name = optionalText(body.name, 'Pickup name', 80);
  const phone = optionalText(body.phone, 'Phone number', 40);
  const note = optionalText(body.note, 'Note for the shop', 200);
  const sourceId = optionalText(body.sourceId, 'Card details', 200);
  if (body.customerType === 'guest' && (!name || !phone)) {
    throw new OrderValidationError('Guest checkout needs a name and phone for pickup.');
  }
  if (phone) {
    const digits = phone.replace(/\D/g, '');
    if (!/^\+?[\d ().-]+$/.test(phone) || digits.length < 7 || digits.length > 15) {
      throw new OrderValidationError('Enter a valid phone number so the shop can reach you.');
    }
  }
  const payMethod = body.payMethod === undefined ? 'pickup' : body.payMethod;
  if (payMethod !== 'pickup' && payMethod !== 'square') {
    throw new OrderValidationError('Choose pay at the shop or pay by card.');
  }
  if (payMethod === 'square' && !sourceId) {
    throw new OrderValidationError('Card details are missing. Please try again.');
  }
  if (!Array.isArray(body.lines) || body.lines.length === 0) {
    throw new OrderValidationError('Your order is empty. Add an item to continue.');
  }
  if (body.lines.length > 50) {
    throw new OrderValidationError('An online order can contain up to 50 different selections. Please call the shop for a larger order.');
  }

  const lines = body.lines.map((rawLine): ValidatedOrderLine => {
    const incoming = record(rawLine, 'An order item is invalid. Please remove it and choose again.');
    knownFields(incoming, ['itemId', 'variant', 'quantity', 'selections'], 'An order item contains an unrecognized choice. Please choose it again.');
    if (typeof incoming.itemId !== 'string' || !incoming.itemId) {
      throw new OrderValidationError('Choose an item from the current menu.');
    }
    const item = state.items.find((candidate) => candidate.id === incoming.itemId);
    if (!item || item.pendingConfirmation) {
      throw new OrderValidationError('One item is not available for online ordering. Please remove it and choose again.');
    }
    const variant = incoming.variant === undefined ? 'single' : incoming.variant;
    if (variant !== 'single' && variant !== 'dozen') {
      throw new OrderValidationError(`Choose single or dozen for ${item.name}.`);
    }
    if (variant === 'dozen' && (!Number.isInteger(item.dozenPriceCents) || (item.dozenPriceCents ?? 0) <= 0)) {
      throw new OrderValidationError(`A dozen ${item.name} is not available. Please choose a single item.`);
    }
    const quantity = integerQuantity(incoming.quantity, 99, `${item.name} quantity must be a whole number from 1 to 99.`);
    return {
      itemId: item.id,
      variant,
      quantity,
      selections: parseSelections(incoming.selections, item, variant, state.modifiers),
    };
  });

  return { customerType: body.customerType, name, phone, note, payMethod, sourceId, lines };
}
