export interface ShopStatus {
  open: boolean;
  label: string;
}

export function shopStatus(now: Date = new Date()): ShopStatus {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(now);
  const weekday = parts.find((part) => part.type === 'weekday')?.value;
  const minutes = Number(parts.find((part) => part.type === 'hour')?.value ?? 0) * 60
    + Number(parts.find((part) => part.type === 'minute')?.value ?? 0);

  if (weekday === 'Tue') return { open: false, label: 'Closed today · opens Wednesday at 7 AM' };
  if (minutes < 420) return { open: false, label: 'Closed now · opens today at 7 AM' };
  if (minutes < 870) return { open: true, label: 'Open now · until 2:30 PM' };
  return {
    open: false,
    label: weekday === 'Mon' ? 'Closed now · opens Wednesday at 7 AM' : 'Closed now · opens tomorrow at 7 AM',
  };
}
