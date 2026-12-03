# TK Coffee & Donuts website

The Next.js customer website for TK Coffee & Donuts in Longwood, Florida.
This work continues the existing `redesign` branch, including its TK POS intake
integration. `main` currently contains the older static maintenance site.

## Local development

Use Node.js 24 for the native TypeScript test runner.

```sh
npm ci
cp .env.example .env.local
npm run dev
```

Set `MAINTENANCE_MODE=false` in **local** `.env.local` to view the storefront,
or configure the preview access password and enter through `/access`.
Maintenance remains on by default. Keep real credentials out of Git.

`TK_INTAKE_KEY` controls whether online submission is configured. Without it,
customers can browse the menu and call the shop, and the server refuses orders.
Its presence does not prove the POS is reachable or that the menus agree.
For order testing, point `TK_POS_API_URL` to a local mock or an explicitly
designated test POS. Do not send test orders to the working shop.

## Authentication configuration

Production requires `AUTH_SECRET` with at least 32 characters after trimming.
Generate a random value for the deployment, for example:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Store that value only in your deployment environment. `SITE_ACCESS_PASSWORD`
and `ADMIN_PASSWORD` remain separate; their optional scrypt hashes take
precedence. Run `npm run hash-password` to generate a hash. Missing or short
production signing secrets reject all sessions and return 503 from sign-in
routes. Changing the secret invalidates existing cookies, so sign in again.
Development placeholders are never accepted in production.

## Verification

```sh
npm test
npm run typecheck
npm run build
```

Tests use Node's built-in test runner and local mocks. They cover production
authentication, strict order input validation, menu availability, shop hours,
and uncertain POS/payment responses. No real POS, card charge, or SMS is needed.

The update also makes donut dozens selectable, recreates Square's card form
when its container returns, preserves the cart after failed submissions, and
keeps accepted orders confirmed when a receipt/history refresh fails. Unknown
submission outcomes ask the customer to call before ordering again. This is
a recovery message, not a durable deduplication system.

The TK helper now uses its intended floating chat styles and respects the
same phone-order and pending-price restrictions as the menu.

## Release work still required

This branch is a reviewable update, not a claim that customer ordering is ready
for production. Keep maintenance and card payments in their current states
until the relevant deployment checks below are complete.

| Area | Remaining work |
| --- | --- |
| Menu and prices | `src/data/seed.ts` is explicitly an older build/test catalog. Reconcile it with the approved current POS catalog. Pending entries are now shown as call-for-price and cannot be ordered. |
| POS choices | Unmapped products/add-ons and sizes whose surcharge cannot be represented at the POS are blocked online. Complete the mapping before enabling those choices. |
| Card authorization | Show the POS subtotal, tax, and exact final total for customer approval **before** charging. The current card route quotes internally and can charge a different total from the website estimate. Leave `SQUARE_ENABLED=false`. |
| Payment recovery | Add a durable attempt identifier, reuse payment idempotency keys, and reconcile charged-but-unconfirmed orders. The current implementation is not safe for blind retries. |
| Persistent records | Configure and verify a durable database for accounts, applications, admin content and receipt history. The existing `/tmp` and memory fallbacks do not provide production persistence. The JSONB store also needs cross-instance concurrency protection. |
| Owner uploads | Replace writes to `public/uploads` with durable object storage for serverless deployment. |
| Pickup operations | Define pickup windows, store-hours enforcement, lead times and sold-out handling. The current hours label is informational only. |

The existing `/assets/tk-logo-icon-square.png` wallet-branding URL is preserved
under `public/assets/`. The redesign's original photos, art and menu structure
are retained. No new product prices are approved by this update.
