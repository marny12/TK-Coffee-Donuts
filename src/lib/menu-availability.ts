import { POS_DOZEN_BY_SITE_ID, POS_ITEM_BY_SITE_ID, POS_MOD_BY_SITE_ID } from '@/lib/pos-menu-map';
import type { MenuItem, ModifierOption } from '@/lib/types';

// Shared presentation rules contain menu mappings only, never POS credentials.
export function canOrderItem(item: MenuItem, variant: 'single' | 'dozen' = 'single'): boolean {
  if (item.pendingConfirmation) return false;
  if (variant === 'dozen') return Boolean(item.dozenPriceCents && POS_DOZEN_BY_SITE_ID[item.id]);
  return Boolean(POS_ITEM_BY_SITE_ID[item.id]);
}

export function canOrderModifier(option: ModifierOption): boolean {
  if (!option.enabled) return false;
  if (option.group === 'flavor' || option.group === 'addon') return Boolean(POS_MOD_BY_SITE_ID[option.id]);
  // The POS currently treats sizes as kitchen notes. Do not sell an upsize
  // whose surcharge the POS cannot collect; the shop can take it by phone.
  if (option.group === 'size') return option.priceCents === 0;
  return true;
}
