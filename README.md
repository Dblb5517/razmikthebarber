# Razmik Danielyan Shop

React storefront with a Node.js API, SQLite product catalog, and password-protected product admin.

## Start locally

Requires Node.js 22.13 or newer.

1. Install packages:

   ```powershell
   npm install
   ```

2. Create a local environment file and set a unique admin password of at least 16 characters:

   ```powershell
   Copy-Item .env.example .env
   ```

   Edit `.env` and replace the `ADMIN_PASSWORD` example. Never publish `.env`.

3. Start the storefront and API:

   ```powershell
   npm run dev
   ```

   Open the storefront at `http://localhost:5173` and product control at `http://localhost:5173/admin`.

## Manage products

Use the **Owner login** link in the storefront header or open `/admin`, then sign in with `ADMIN_PASSWORD`. Add or edit product details and photos, save products as drafts, publish/unpublish them, move products up or down to control their storefront order, or delete them from the product row or edit form. Only published products appear in the public catalog; the Featured sort follows the saved admin order. Product data is stored in `data/shop.sqlite`; uploaded images are stored in `data/uploads`.

Admin sessions expire after eight hours and use an HttpOnly, SameSite cookie. Production must use HTTPS. Back up the SQLite database and uploads directory together.

## Customer accounts and checkout

Customers use **Customer sign in** or `/account` to create an account, sign in, and view orders. Registration requires a working SMTP configuration so the customer can verify their email. Customer passwords are hashed; customer sessions are separate from the owner session. Password reset links expire after one hour; verification links expire after 24 hours.

The cart collects a shipping address and creates orders using prices read from the published server-side catalog. Stripe Checkout and PayPal are supported, and each provider is enabled only when its required credentials are configured. Stripe also requires a webhook endpoint at `/api/webhooks/stripe`; configure the checkout completed, async payment succeeded, and checkout expired events. PayPal uses sandbox mode by default. Set `PAYPAL_ENV=live` only with live merchant credentials after testing.

Set the SMTP, public shop URL, and provider variables documented in `.env.example`. Restart the server after changing `.env`. Never expose provider secrets in frontend variables or commit `.env`. Checkout remains unavailable for providers missing credentials, and accounts cannot be registered until email delivery is configured.

The application records payment and order status; it does not calculate destination-specific taxes or duties, provide shipping-rate quotes, or send fulfillment updates. Confirm shipping destinations, applicable taxes, policies, legal business details, and customer-support/returns channels before accepting live orders.

## Production hosting

Build and start on a Node.js host with a persistent writable disk:

```powershell
npm run build
npm start
```

Set `NODE_ENV=production`, `ADMIN_PASSWORD`, and the host-provided `PORT`. Keep `data/` on persistent storage; a static-only host cannot run this backend. Back up the database and uploaded images and use HTTPS.

The policy pages are drafts based on details supplied so far and are not legal advice or a compliance guarantee. A verified legal business name, customer-support email, mailing address, return-shipping allocation, and destination-specific legal review are still required.

## Optional analytics

Google Analytics and advertising tags remain inactive unless an ID is configured and the visitor opts in to that category in cookie settings. Configure `VITE_GOOGLE_ANALYTICS_ID` or `VITE_GOOGLE_ADS_ID` in `.env`, then restart Vite.
