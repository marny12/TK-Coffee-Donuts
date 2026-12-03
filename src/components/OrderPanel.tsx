'use client';

import { BalloonStripe, DoughSketch } from '@/components/Art';
import { CATEGORIES } from '@/data/seed';
import { canOrderItem, canOrderModifier } from '@/lib/menu-availability';
import { defaultSelections, lineKey, money, optionsFor, selectionLabels, unitPriceCents } from '@/lib/pricing';
import type { BootstrapState, CartSelection, CategoryId, MenuItem, Order, OrderLine } from '@/lib/types';
import { useEffect, useMemo, useRef, useState } from 'react';

export type PanelView = 'categories' | 'review' | 'confirmation';

interface Props {
  open: boolean;
  view: PanelView;
  category: CategoryId;
  confirmation: Order | null;
  data: BootstrapState;
  cart: OrderLine[];
  onClose: () => void;
  onViewChange: (view: PanelView) => void;
  onCategoryChange: (category: CategoryId) => void;
  onConfirmation: (order: Order | null) => void;
  onCartChange: React.Dispatch<React.SetStateAction<OrderLine[]>>;
  onRefresh: () => Promise<void>;
  onNotify: (message: string) => void;
  onAdminTools: () => void;
}

interface Draft {
  item: MenuItem;
  variant: 'single' | 'dozen';
  quantity: number;
  selections: CartSelection;
}

interface SquareCard {
  attach: (selector: string) => Promise<void>;
  tokenize: () => Promise<{ status: string; token?: string }>;
  destroy: () => Promise<void>;
}

const sdkLoads = new Map<string, Promise<void>>();
function loadSquareSdk(url: string): Promise<void> {
  const existing = sdkLoads.get(url);
  if (existing) return existing;
  const loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.onload = () => resolve();
    script.onerror = () => { script.remove(); sdkLoads.delete(url); reject(new Error('sdk')); };
    document.head.appendChild(script);
  });
  sdkLoads.set(url, loading);
  return loading;
}

const upsert = (cart: OrderLine[], line: OrderLine): OrderLine[] => {
  const existing = cart.find((candidate) => candidate.key === line.key);
  if (!existing) return [...cart, line];
  return cart.map((candidate) => candidate.key === line.key ? { ...candidate, quantity: candidate.quantity + line.quantity } : candidate);
};

export function makeLine(item: MenuItem, data: BootstrapState, variant: 'single' | 'dozen', quantity: number, selections: CartSelection): OrderLine {
  const category = CATEGORIES.find((candidate) => candidate.id === item.categoryId);
  return {
    key: lineKey(item.id, variant, selections),
    itemId: item.id,
    name: item.name,
    categoryId: item.categoryId,
    categoryName: category?.name ?? item.categoryId,
    variant,
    quantity,
    unitPriceCents: unitPriceCents(item, variant, selections, data.modifiers),
    selections,
    selectionLabels: selectionLabels(item, selections, data.modifiers),
  };
}

export default function OrderPanel(props: Props) {
  const { data, cart } = props;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [checkoutPath, setCheckoutPath] = useState<'guest' | 'account'>('guest');
  const [payMethod, setPayMethod] = useState<'pickup' | 'square'>('pickup');
  const [note, setNote] = useState('');
  const [squareReady, setSquareReady] = useState(false);
  const squareCardRef = useRef<SquareCard | null>(null);
  const submittingRef = useRef(false);
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authName, setAuthName] = useState('');
  const [authPhone, setAuthPhone] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [placing, setPlacing] = useState(false);
  const [error, setError] = useState('');
  const [needsOrderCheck, setNeedsOrderCheck] = useState(false);

  const total = cart.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
  const count = cart.reduce((sum, line) => sum + line.quantity, 0);
  const selectedItems = useMemo(() => data.items.filter((item) => item.categoryId === props.category), [data.items, props.category]);
  const orderingEnabled = data.ordering.enabled;
  const cardFormVisible = props.open && props.view === 'review' && cart.length > 0
    && orderingEnabled && payMethod === 'square' && data.payments.squarePayEnabled;

  function changeLineQty(key: string, delta: number) {
    if (placing) return;
    props.onCartChange(cart.flatMap((line) => {
      if (line.key !== key) return [line];
      const quantity = line.quantity + delta;
      return quantity > 0 ? [{ ...line, quantity }] : [];
    }));
  }

  function simpleQty(item: MenuItem): number {
    const selections = defaultSelections(item, data.modifiers);
    const key = lineKey(item.id, 'single', selections);
    return cart.find((line) => line.key === key)?.quantity ?? 0;
  }

  function addSimple(item: MenuItem, delta: number) {
    if (placing) return;
    if (delta > 0 && (!orderingEnabled || !canOrderItem(item))) return;
    const selections = defaultSelections(item, data.modifiers);
    const line = makeLine(item, data, 'single', delta, selections);
    if (delta > 0) props.onCartChange(upsert(cart, line));
    else changeLineQty(line.key, delta);
  }

  function openCustomize(item: MenuItem) {
    if (placing) return;
    setDraft({ item, variant: 'single', quantity: 1, selections: defaultSelections(item, data.modifiers) });
  }

  function saveDraft() {
    if (!draft || placing) return;
    if (!orderingEnabled || !canOrderItem(draft.item, draft.variant)) return;
    const selectedIds = [draft.selections.sizeId, draft.selections.sugarId, draft.selections.iceId,
      ...Object.keys(draft.selections.flavors), ...Object.keys(draft.selections.addons)].filter(Boolean);
    if (selectedIds.some((id) => !data.modifiers.some((option) => option.id === id && canOrderModifier(option)))) {
      props.onNotify('One of these choices is available by phone. Please call (321) 972-1239.');
      return;
    }
    props.onCartChange(upsert(cart, makeLine(draft.item, data, draft.variant, draft.quantity, draft.selections)));
    setDraft(null);
    props.onNotify(`${draft.item.name} added to your order.`);
  }

  async function submitCustomerAuth(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    const response = await fetch('/api/auth/customer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: authMode, name: authName, phone: authPhone, email: authEmail, password: authPassword }),
    });
    const result = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      setError(result.error ?? 'Could not sign in.');
      return;
    }
    setAuthPassword('');
    await props.onRefresh();
    setCheckoutPath('account');
    props.onNotify(authMode === 'register' ? 'Account created — you’re signed in.' : 'Signed in. Welcome back!');
  }

  // Square Web Payments SDK — loaded only when the customer picks
  // "Pay now with card" AND the server says card pay is fully on
  // (data.payments). The application id + location id are public ids;
  // the access token never reaches the browser.
  useEffect(() => {
    if (!cardFormVisible) return;
    let cancelled = false;
    let card: SquareCard | null = null;
    let destroyed = false;
    const dispose = () => {
      if (card && !destroyed) {
        destroyed = true;
        void card.destroy().catch(() => undefined);
      }
    };
    setSquareReady(false);
    (async () => {
      try {
        const win = window as unknown as { Square?: { payments: (appId: string, locationId: string) => Promise<{ card: () => Promise<SquareCard> }> } };
        if (!win.Square) await loadSquareSdk(data.payments.squareSdkUrl!);
        if (cancelled || !win.Square) return;
        const payments = await win.Square.payments(data.payments.squareApplicationId!, data.payments.squareLocationId!);
        if (cancelled) return;
        card = await payments.card();
        if (cancelled) { dispose(); return; }
        await card.attach('#tk-square-card');
        if (cancelled) { dispose(); return; }
        squareCardRef.current = card;
        setSquareReady(true);
      } catch {
        dispose();
        if (!cancelled) setError('The card box could not load — please pay at the shop instead.');
      }
    })();
    return () => {
      cancelled = true;
      if (squareCardRef.current === card) squareCardRef.current = null;
      setSquareReady(false);
      dispose();
    };
  }, [cardFormVisible, data.payments.squareSdkUrl, data.payments.squareApplicationId, data.payments.squareLocationId]);

  async function placeOrder() {
    if (submittingRef.current || needsOrderCheck || !orderingEnabled || !cart.length) return;
    if (checkoutPath === 'guest' && (!guestName.trim() || !guestPhone.trim())) {
      setError('Please enter your name and phone for pickup.');
      return;
    }
    if (checkoutPath === 'account' && !data.session.customer) {
      setError('Please sign in first, or continue as a guest.');
      return;
    }
    setError('');
    submittingRef.current = true;
    setPlacing(true);
    const submittedCart = cart;
    let requestSent = false;
    try {
      let sourceId: string | undefined;
      if (payMethod === 'square') {
        if (!data.payments.squarePayEnabled || !squareReady || !squareCardRef.current) {
          setError('The card box is not ready. Please wait or choose pay at the shop.');
          return;
        }
        try {
          const result = await squareCardRef.current.tokenize();
          if (result.status !== 'OK' || !result.token) throw new Error('tokenize');
          sourceId = result.token;
        } catch {
          setError('The card did not check out — please re-enter it, or choose pay at the shop.');
          return;
        }
      }
      requestSent = true;
      const response = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          customerType: checkoutPath, name: checkoutPath === 'guest' ? guestName : undefined,
          phone: checkoutPath === 'guest' ? guestPhone : undefined, note, payMethod, sourceId,
          lines: submittedCart.map((line) => ({ itemId: line.itemId, variant: line.variant, quantity: line.quantity, selections: line.selections })),
        }),
      });
      const result = (await response.json().catch(() => ({}))) as { order?: Order; error?: string; needsOrderCheck?: boolean; receiptSaved?: boolean };
      if (!response.ok || !result.order) {
        const uncertain = result.needsOrderCheck ?? (response.status >= 500 || (response.ok && !result.order));
        setNeedsOrderCheck(uncertain);
        setError(result.error ?? (uncertain
          ? 'We could not confirm your order. Please call (321) 972-1239 before placing it again.'
          : 'The order could not be placed. Please check your details.'));
        return;
      }
      props.onCartChange((current) => current.flatMap((line) => {
        const sent = submittedCart.find((candidate) => candidate.key === line.key);
        if (!sent) return [line];
        const remaining = line.quantity - sent.quantity;
        return remaining > 0 ? [{ ...line, quantity: remaining }] : [];
      }));
      props.onConfirmation(result.order);
      props.onViewChange('confirmation');
      if (result.receiptSaved === false) props.onNotify('Your order is confirmed. Account history is temporarily unavailable.');
      // The order is already accepted. A history refresh must not turn a
      // successful order into a checkout error or invite a second submission.
      try { await props.onRefresh(); } catch { /* Keep the confirmation visible. */ }
    } catch {
      setNeedsOrderCheck(requestSent);
      setError(requestSent
        ? 'The connection ended before we could confirm your order. Please call (321) 972-1239 before placing it again.'
        : 'We could not prepare your order. Please try again.');
    } finally {
      submittingRef.current = false;
      setPlacing(false);
    }
  }

  if (!props.open) return null;

  return (
    <div className="panel-backdrop">
      <aside className="order-panel" data-floating-layer aria-label="Menu and order panel" aria-busy={placing}>
        <header className="panel-header">
          <button className="panel-order-summary" onClick={() => props.onViewChange(props.view === 'review' ? 'categories' : 'review')}>
            <span>{orderingEnabled ? 'Order & Checkout' : 'Browse the menu'}</span>
            <strong>{count ? `${count} item${count === 1 ? '' : 's'} · ${money(total)}` : 'your order is empty so far'}</strong>
          </button>
          <button className="icon-button light" onClick={props.onClose} aria-label="Close menu panel">×</button>
        </header>

        {!orderingEnabled && (
          <div className="ordering-notice" role="status">
            <strong>Call us to order</strong>
            <p>Online ordering is currently unavailable. Explore the menu, then call the shop for your order.</p>
            <a href="tel:+13219721239">Call (321) 972-1239</a>
          </div>
        )}

        {data.session.admin && (
          <div className="panel-admin-strip">
            <span>Signed in as owner</span>
            <button onClick={props.onAdminTools}>Admin — shop tools</button>
          </div>
        )}

        {props.view === 'categories' && (
          <div className="panel-scroll">
            <p className="panel-label">Menu categories</p>
            <div className="category-grid">
              {CATEGORIES.map((category) => (
                <button key={category.id} className={`category-tile ${category.id === props.category ? 'active' : ''}`} onClick={() => props.onCategoryChange(category.id)}>
                  <strong>{category.name}</strong>
                  <span>{category.tagline}</span>
                </button>
              ))}
            </div>

            <section className="panel-category">
              <CategoryHeader category={props.category} media={data.media} />
              {[...new Set(selectedItems.map((item) => item.subgroup))].map((subgroup) => (
                <div key={subgroup} className="subgroup-block">
                  <h4>{subgroup}</h4>
                  {selectedItems.filter((item) => item.subgroup === subgroup).map((item) => (
                    <ItemRow key={item.id} item={item} qty={simpleQty(item)} orderingEnabled={orderingEnabled} onAdd={() => addSimple(item, 1)} onRemove={() => addSimple(item, -1)} onCustomize={() => openCustomize(item)} />
                  ))}
                </div>
              ))}
            </section>
          </div>
        )}

        {props.view === 'review' && (
          <div className="panel-scroll review-view">
            <button className="back-button" onClick={() => props.onViewChange('categories')}>← Back to menu</button>
            <h3>Your order</h3>
            {cart.length === 0 && <p className="empty-note">Your order is empty so far. Pick a category and add something delicious.</p>}
            {CATEGORIES.map((category) => {
              const lines = cart.filter((line) => line.categoryId === category.id);
              if (!lines.length) return null;
              const subtotal = lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
              return (
                <div key={category.id} className="review-group">
                  <h4>{category.name}<span>{money(subtotal)}</span></h4>
                  {lines.map((line) => (
                    <div className="review-line" key={line.key}>
                      <div>
                        <strong>{line.name}{line.variant === 'dozen' ? ' — Dozen' : ''}</strong>
                        {line.selectionLabels.length > 0 && <small>{line.selectionLabels.join(' · ')}</small>}
                        <span>{money(line.unitPriceCents)} each</span>
                      </div>
                      <div className="stepper">
                        <button onClick={() => changeLineQty(line.key, -1)} aria-label={`One less ${line.name}`}>−</button>
                        <span>{line.quantity}</span>
                        <button onClick={() => changeLineQty(line.key, 1)} aria-label={`One more ${line.name}`}>+</button>
                      </div>
                      <strong>{money(line.unitPriceCents * line.quantity)}</strong>
                    </div>
                  ))}
                </div>
              );
            })}
            {cart.length > 0 && orderingEnabled && (
              <>
                <div className="review-total"><span>Estimated menu subtotal</span><strong>{money(total)}</strong></div>
                <p className="signed-in-note">
                  {payMethod === 'square'
                    ? 'Pay now and just give your name at the counter. Your confirmation shows the final total charged.'
                    : 'Order ahead — pay at the shop when you pick up. Tax is figured at the shop, and your confirmation shows the final total.'}
                </p>
                <div className="checkout-paths" role="tablist" aria-label="How to pay">
                  <button className={payMethod === 'pickup' ? 'active' : ''} onClick={() => setPayMethod('pickup')}>Pay at the shop when you pick up</button>
                  {data.payments?.squarePayEnabled && (
                    <button className={payMethod === 'square' ? 'active' : ''} onClick={() => setPayMethod('square')}>Pay now with card</button>
                  )}
                </div>
                {payMethod === 'square' && (
                  <div className="checkout-form">
                    <div id="tk-square-card" className="square-card-box" />
                    <p className="signed-in-note">{squareReady ? 'Card payment runs through Square — your card details never touch our site.' : 'Loading the secure card box…'}</p>
                  </div>
                )}
                <div className="checkout-form">
                  <label>Note for the shop (optional)<input value={note} maxLength={200} onChange={(event) => setNote(event.target.value)} placeholder="Anything we should know?" /></label>
                </div>
                <div className="checkout-paths" role="tablist" aria-label="Checkout path">
                  <button className={checkoutPath === 'guest' ? 'active' : ''} onClick={() => setCheckoutPath('guest')}>Continue as guest</button>
                  <button className={checkoutPath === 'account' ? 'active' : ''} onClick={() => setCheckoutPath('account')}>Log in / Create account</button>
                </div>
                {checkoutPath === 'guest' && (
                  <div className="checkout-form">
                    <label>Name for pickup<input value={guestName} maxLength={80} onChange={(event) => setGuestName(event.target.value)} autoComplete="name" required /></label>
                    <label>Phone<input type="tel" value={guestPhone} maxLength={40} onChange={(event) => setGuestPhone(event.target.value)} autoComplete="tel" required /></label>
                  </div>
                )}
                {checkoutPath === 'account' && !data.session.customer && (
                  <form className="checkout-form" onSubmit={submitCustomerAuth}>
                    <div className="auth-tabs">
                      <button type="button" className={authMode === 'login' ? 'active' : ''} onClick={() => setAuthMode('login')}>Log in</button>
                      <button type="button" className={authMode === 'register' ? 'active' : ''} onClick={() => setAuthMode('register')}>Create account</button>
                    </div>
                    {authMode === 'register' && <>
                      <label>Name<input value={authName} onChange={(event) => setAuthName(event.target.value)} autoComplete="name" /></label>
                      <label>Phone<input value={authPhone} onChange={(event) => setAuthPhone(event.target.value)} autoComplete="tel" /></label>
                    </>}
                    <label>Email<input type="email" value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} autoComplete="email" /></label>
                    <label>Password<input type="password" value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} autoComplete={authMode === 'register' ? 'new-password' : 'current-password'} /></label>
                    <button className="secondary-button">{authMode === 'register' ? 'Create account' : 'Log in'}</button>
                  </form>
                )}
                {checkoutPath === 'account' && data.session.customer && (
                  <p className="signed-in-note">Signed in as {data.session.customer.name} · {data.session.customer.phone} · {data.session.customer.email}. This order will be saved to your account for easy reordering.</p>
                )}
                {error && <p className="form-error" role="alert">{error}</p>}
                {needsOrderCheck && <p className="order-recovery" role="status">Please check with the shop before ordering again. Your selections are still here.</p>}
                <button className="primary-button place-order" disabled={placing || needsOrderCheck || (checkoutPath === 'account' && !data.session.customer) || (payMethod === 'square' && !squareReady)} onClick={placeOrder}>{placing ? 'Placing…' : needsOrderCheck ? 'Call to check this order' : payMethod === 'square' ? 'Pay now & place order' : 'Place order — pay at the shop'}</button>
                <a className="call-link" href="tel:+13219721239">Prefer to talk? Call (321) 972-1239</a>
              </>
            )}
          </div>
        )}

        {props.view === 'confirmation' && props.confirmation && (
          <div className="panel-scroll confirmation-view">
            <div className="confirmation-card">
              <p className="eyebrow">Order received!</p>
              <h3>Order #{props.confirmation.number} — we’ve got it</h3>
              {props.confirmation.paidOnline ? (
                <p>Paid online — {money(props.confirmation.totalCents)} charged to your card. Just give your name at the counter, {props.confirmation.customerName.split(' ')[0]}.</p>
              ) : (
                <p>{money(props.confirmation.totalCents)} — pay at the shop when you pick up. We’ll take care of you, {props.confirmation.customerName.split(' ')[0]}.</p>
              )}
              <ul>{props.confirmation.lines.map((line) => <li key={line.key}>{line.quantity} × {line.name}{line.variant === 'dozen' ? ' — Dozen' : ''}{line.selectionLabels.length ? ` — ${line.selectionLabels.join(' · ')}` : ''}</li>)}</ul>
              <a className="primary-button" href="tel:+13219721239">Call the shop: (321) 972-1239</a>
              <button className="secondary-button" onClick={() => { props.onConfirmation(null); props.onViewChange('categories'); }}>Start another order</button>
            </div>
          </div>
        )}
      </aside>

      {draft && (
        <div className="sheet-backdrop">
          <section className="customize-sheet" data-floating-layer role="dialog" aria-modal="true" aria-label={`Customize ${draft.item.name}`}>
            <header>
              <div><p className="eyebrow">Customize</p><h3>{draft.item.name}</h3></div>
              <button className="icon-button" onClick={() => setDraft(null)} aria-label="Close customize">×</button>
            </header>
            <CustomizeBody draft={draft} setDraft={setDraft} data={data} />
            <footer>
              <div className="stepper big">
                <button onClick={() => setDraft({ ...draft, quantity: Math.max(1, draft.quantity - 1) })}>−</button>
                <span>{draft.quantity}</span>
                <button onClick={() => setDraft({ ...draft, quantity: Math.min(99, draft.quantity + 1) })}>+</button>
              </div>
              <button className="primary-button" disabled={!orderingEnabled || !canOrderItem(draft.item, draft.variant)} onClick={saveDraft}>Add {draft.quantity} · {money(unitPriceCents(draft.item, draft.variant, draft.selections, data.modifiers) * draft.quantity)}</button>
            </footer>
          </section>
        </div>
      )}
    </div>
  );
}

function CategoryHeader({ category, media }: { category: CategoryId; media: BootstrapState['media'] }) {
  const found = CATEGORIES.find((candidate) => candidate.id === category)!;
  if (category === 'coffee') {
    return <div className="category-art pop-art"><img src={media.icedCoffeeArt} alt="Iced coffee mural drawing" /><span className="pop-badge">POP!</span><div><h3>{found.name}</h3><p>Bold, cold &amp; crowned</p></div></div>;
  }
  if (category === 'rolls') {
    return <div className="category-art"><img src={media.kolacheArt} alt="Texas-style kolache mural drawing" /><div><p className="eyebrow">Texas-style kolache · Breakfast sweet roll</p><h3>{found.name}</h3></div></div>;
  }
  if (category === 'donuts') {
    return <div className="category-art sketch-art"><DoughSketch className="dough-sketch" /><div><h3>{found.name}</h3><p>Hand-rolled · hand-cut · made fresh daily</p></div></div>;
  }
  if (category === 'fancy') {
    return <div className="category-art sketch-art"><img className="cameo" src={media.bearArt} alt="TK bear mural" /><div><h3>{found.name}</h3><p>{found.tagline}</p></div></div>;
  }
  return <div className="category-art plain-art"><BalloonStripe /><div><h3>{found.name}</h3><p>{found.tagline}</p></div></div>;
}

function ItemRow({ item, qty, orderingEnabled, onAdd, onRemove, onCustomize }: { item: MenuItem; qty: number; orderingEnabled: boolean; onAdd: () => void; onRemove: () => void; onCustomize: () => void }) {
  const available = canOrderItem(item);
  return (
    <div className="item-row">
      <div className="item-main">
        <strong>{item.name}</strong>
        <span>{item.description}</span>
        <div className="item-tags">{item.tags.map((tag) => <em key={tag}>{tag}</em>)}</div>
      </div>
      <div className="item-side">
        <strong className="item-price">{item.pendingConfirmation ? 'Call for price' : item.priceLabel ?? money(item.priceCents)}{item.dozenPriceCents ? <small> · Dozen {money(item.dozenPriceCents)}</small> : null}</strong>
        <div className="item-actions">
          {(item.isDrink || item.dozenPriceCents) && available && <button className="customize-button" onClick={onCustomize}>{item.isDrink ? 'Customize' : 'Single or dozen'}</button>}
          {!available && <a className="item-call" href="tel:+13219721239">Call to order</a>}
          <div className="stepper">
            <button onClick={onRemove} disabled={qty === 0} aria-label={`One less ${item.name}`}>−</button>
            <span>{qty}</span>
            <button onClick={onAdd} disabled={!orderingEnabled || !available} aria-label={`One more ${item.name}`}>+</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function CustomizeBody({ draft, setDraft, data }: { draft: Draft; setDraft: (draft: Draft) => void; data: BootstrapState }) {
  const { item, selections } = draft;
  const setSingle = (field: 'sizeId' | 'sugarId' | 'iceId', id: string) => setDraft({ ...draft, selections: { ...selections, [field]: id } });
  const setQty = (field: 'flavors' | 'addons', id: string, delta: number) => {
    const next = { ...(selections[field] ?? {}) };
    const qty = Math.max(0, Math.min(10, (next[id] ?? 0) + delta));
    if (qty) next[id] = qty; else delete next[id];
    setDraft({ ...draft, selections: { ...selections, [field]: next } });
  };
  const singleGroup = (title: string, group: 'size' | 'sugar' | 'ice', field: 'sizeId' | 'sugarId' | 'iceId') => {
    const options = optionsFor(item, data.modifiers, group);
    if (!options.length) return null;
    return (
      <fieldset className="custom-group">
        <legend>{title}</legend>
        <div className="chip-row">
          {options.map((option) => (
            <button key={option.id} disabled={!canOrderModifier(option)} className={selections[field] === option.id ? 'chip active' : 'chip'} onClick={() => setSingle(field, option.id)}>
              {option.name}{canOrderModifier(option) ? option.priceCents ? ` +${money(option.priceCents)}` : '' : ' · call to order'}
            </button>
          ))}
        </div>
      </fieldset>
    );
  };
  const qtyGroup = (title: string, group: 'flavor' | 'addon', field: 'flavors' | 'addons') => {
    const options = optionsFor(item, data.modifiers, group);
    if (!options.length) return null;
    return (
      <fieldset className="custom-group">
        <legend>{title}</legend>
        {options.map((option) => {
          const qty = selections[field][option.id] ?? 0;
          return (
            <div className="custom-option" key={option.id}>
              <span>{option.name}<small>{canOrderModifier(option) ? `+${money(option.priceCents)} each` : 'Call to order'}</small></span>
              <div className="stepper">
                <button onClick={() => setQty(field, option.id, -1)} disabled={qty === 0}>−</button>
                <span>{qty}</span>
                <button onClick={() => setQty(field, option.id, 1)} disabled={!canOrderModifier(option) || qty >= 10} aria-label={`Add ${option.name}`}>+</button>
              </div>
            </div>
          );
        })}
      </fieldset>
    );
  };

  return (
    <div className="customize-body">
      <p className="custom-price">{item.priceLabel ?? money(item.priceCents)} · Unit with choices: {money(unitPriceCents(item, draft.variant, selections, data.modifiers))}</p>
      {item.dozenPriceCents && (
        <fieldset className="custom-group">
          <legend>Single or dozen</legend>
          <div className="chip-row">
            <button className={draft.variant === 'single' ? 'chip active' : 'chip'} onClick={() => setDraft({ ...draft, variant: 'single' })}>Single {money(item.priceCents)}</button>
            <button disabled={!canOrderItem(item, 'dozen')} className={draft.variant === 'dozen' ? 'chip active' : 'chip'} onClick={() => setDraft({ ...draft, variant: 'dozen' })}>Dozen {money(item.dozenPriceCents)}</button>
          </div>
        </fieldset>
      )}
      {singleGroup('Size', 'size', 'sizeId')}
      {singleGroup('Sugar level', 'sugar', 'sugarId')}
      {item.isIced && singleGroup('Ice level', 'ice', 'iceId')}
      {qtyGroup('Flavors — quantity each', 'flavor', 'flavors')}
      {qtyGroup('Add-ons — quantity each', 'addon', 'addons')}
    </div>
  );
}
