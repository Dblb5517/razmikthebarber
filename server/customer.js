import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import nodemailer from "nodemailer";
import Stripe from "stripe";

const sessionLifetime = 30 * 24 * 60 * 60 * 1000;
const cookieName = "rd_shop_customer";
const customerSessions = new Map();
const requestAttempts = new Map();
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASSWORD && process.env.SMTP_FROM);
const mailTransport = smtpConfigured ? nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT || 587),
  secure: process.env.SMTP_SECURE === "true",
  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
}) : null;
const stripeConfigured = Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET);
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const paypalConfigured = Boolean(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET);

class CustomerInputError extends Error {}

function digest(value) {
  return createHash("sha256").update(value).digest();
}

function safeEqual(left, right) {
  return timingSafeEqual(digest(String(left)), digest(String(right)));
}

function makePasswordHash(password, salt = randomBytes(16).toString("hex")) {
  return { salt, hash: scryptSync(password, salt, 64).toString("hex") };
}

function validPassword(password) {
  if (typeof password !== "string" || password.length < 12 || password.length > 128) {
    throw new CustomerInputError("Password must be between 12 and 128 characters.");
  }
}

function readCookie(request) {
  const cookie = (request.headers.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`));
  return cookie ? cookie.slice(cookieName.length + 1) : "";
}

function getCustomerSession(request) {
  const token = readCookie(request);
  const session = customerSessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    customerSessions.delete(token);
    return null;
  }
  return { token, ...session };
}

function requireCustomer(request, response, next) {
  const session = getCustomerSession(request);
  if (!session) return response.status(401).json({ error: "Sign in to continue." });
  request.customerSession = session;
  response.set("Cache-Control", "no-store");
  next();
}

function requireCustomerCsrf(request, response, next) {
  if (!safeEqual(request.get("x-customer-csrf") || "", request.customerSession.csrfToken)) {
    return response.status(403).json({ error: "Your customer session expired. Sign in again." });
  }
  next();
}

function rateLimit(request, response, key, maximum, windowMs) {
  const now = Date.now();
  let attempt = requestAttempts.get(key);
  if (!attempt || attempt.resetAt <= now) attempt = { count: 0, resetAt: now + windowMs };
  if (attempt.count >= maximum) {
    response.status(429).json({ error: "Too many requests. Please try again later." });
    return false;
  }
  attempt.count += 1;
  requestAttempts.set(key, attempt);
  if (requestAttempts.size > 5000) {
    for (const [attemptKey, value] of requestAttempts) {
      if (value.resetAt <= now) requestAttempts.delete(attemptKey);
    }
  }
  return true;
}

function normalizedEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (email.length > 254 || !emailPattern.test(email)) throw new CustomerInputError("Enter a valid email address.");
  return email;
}

function createToken() {
  return randomBytes(32).toString("hex");
}

function publicUrl(request) {
  if (process.env.CUSTOMER_PUBLIC_URL) return process.env.CUSTOMER_PUBLIC_URL.replace(/\/+$/, "");
  if (process.env.NODE_ENV === "production") throw new Error("CUSTOMER_PUBLIC_URL must be configured in production.");
  return `${request.protocol}://${request.get("host")}`;
}

async function sendCustomerEmail(to, subject, text) {
  if (!mailTransport) throw new Error("Email delivery is not configured.");
  await mailTransport.sendMail({ from: process.env.SMTP_FROM, to, subject, text });
}

function validateShipping(input) {
  const fields = ["name", "address1", "city", "postalCode", "country"];
  const shipping = {};
  for (const field of fields) {
    const value = typeof input?.[field] === "string" ? input[field].trim() : "";
    if (!value || value.length > (field === "address1" ? 180 : 100)) throw new CustomerInputError("Enter a complete shipping address before checkout.");
    shipping[field] = value;
  }
  for (const field of ["address2", "region"]) {
    const value = typeof input?.[field] === "string" ? input[field].trim() : "";
    if (value.length > 100) throw new CustomerInputError("One of the shipping address fields is too long.");
    shipping[field] = value;
  }
  if (!/^[A-Za-z]{2}$/.test(shipping.country)) throw new CustomerInputError("Choose a two-letter country code.");
  shipping.country = shipping.country.toUpperCase();
  return shipping;
}

function buildRouter({ db }) {
  const findCustomerByEmail = (email) => db.get("SELECT * FROM customers WHERE email = ?", [email]);
  const findCustomerById = (id) => db.get("SELECT * FROM customers WHERE id = ?", [id]);
  const saveVerification = (tokenHash, expiresAt, id) => db.run("UPDATE customers SET verification_token_hash = ?, verification_expires_at = ? WHERE id = ?", [tokenHash, expiresAt, id]);
  const saveReset = (tokenHash, expiresAt, id) => db.run("UPDATE customers SET reset_token_hash = ?, reset_expires_at = ? WHERE id = ?", [tokenHash, expiresAt, id]);
  const findCustomerByVerification = (tokenHash, now) => db.get("SELECT * FROM customers WHERE verification_token_hash = ? AND verification_expires_at > ?", [tokenHash, now]);
  const findCustomerByReset = (tokenHash, now) => db.get("SELECT * FROM customers WHERE reset_token_hash = ? AND reset_expires_at > ?", [tokenHash, now]);
  const updateOrderProvider = (providerOrderId, updatedAt, id) => db.run("UPDATE orders SET provider_order_id = ?, updated_at = ? WHERE id = ?", [providerOrderId, updatedAt, id]);
  const updateOrderStatus = (status, updatedAt, id) => db.run("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?", [status, updatedAt, id]);
  const orderForCustomer = (id, customerId) => db.get("SELECT * FROM orders WHERE id = ? AND customer_id = ?", [id, customerId]);
  const router = Router();

  router.get("/customer/session", async (request, response) => {
    response.set("Cache-Control", "no-store");
    const session = getCustomerSession(request);
    const customer = session ? await findCustomerById(session.customerId) : null;
    response.json({
      authenticated: Boolean(session && customer),
      email: customer?.email || "",
      verified: Boolean(customer?.email_verified),
      csrfToken: session?.csrfToken || "",
    });
  });

  router.post("/customer/register", async (request, response) => {
    if (!rateLimit(request, response, `register:${request.ip}`, 5, 60 * 60 * 1000)) return;
    if (!smtpConfigured) return response.status(503).json({ error: "Email verification is not configured yet. The shop owner must configure SMTP before customer accounts can be created." });
    const email = normalizedEmail(request.body?.email);
    const password = request.body?.password;
    validPassword(password);
    if (await findCustomerByEmail(email)) return response.status(409).json({ error: "An account already exists for this email. Sign in or reset its password." });

    const id = randomUUID();
    const verificationToken = createToken();
    const credentials = makePasswordHash(password);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await db.run(
      "INSERT INTO customers (id, email, password_hash, password_salt, email_verified, verification_token_hash, verification_expires_at, created_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)",
      [id, email, credentials.hash, credentials.salt, digest(verificationToken).toString("hex"), expiresAt, new Date().toISOString()],
    );
    try {
      const verifyUrl = new URL("/account", publicUrl(request));
      verifyUrl.searchParams.set("verify", verificationToken);
      await sendCustomerEmail(email, "Verify your shop account", `Verify your email within 24 hours by opening this link:\n\n${verifyUrl.toString()}\n\nIf you did not request this account, you can ignore this email.`);
    } catch (error) {
      await db.run("DELETE FROM customers WHERE id = ?", [id]);
      throw error;
    }
    response.status(202).json({ message: "Check your email for a verification link. The link expires in 24 hours." });
  });

  router.post("/customer/verify-email", async (request, response) => {
    const token = typeof request.body?.token === "string" ? request.body.token : "";
    if (!/^[a-f0-9]{64}$/.test(token)) return response.status(400).json({ error: "This verification link is invalid or expired." });
    const customer = await findCustomerByVerification(digest(token).toString("hex"), new Date().toISOString());
    if (!customer) return response.status(400).json({ error: "This verification link is invalid or expired." });
    await db.run("UPDATE customers SET email_verified = 1, verification_token_hash = NULL, verification_expires_at = NULL WHERE id = ?", [customer.id]);
    response.json({ message: "Email verified. You can now sign in." });
  });

  router.post("/customer/resend-verification", async (request, response) => {
    if (!rateLimit(request, response, `resend-verification:${request.ip}`, 5, 60 * 60 * 1000)) return;
    if (!smtpConfigured) return response.status(503).json({ error: "Email delivery is not configured yet." });
    const email = normalizedEmail(request.body?.email);
    const customer = await findCustomerByEmail(email);
    if (customer && !customer.email_verified) {
      const token = createToken();
      await saveVerification(digest(token).toString("hex"), new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), customer.id);
      const verifyUrl = new URL("/account", publicUrl(request));
      verifyUrl.searchParams.set("verify", token);
      await sendCustomerEmail(email, "Verify your shop account", `Verify your email within 24 hours by opening this link:\n\n${verifyUrl.toString()}\n\nIf you did not request this account, you can ignore this email.`);
    }
    response.status(202).json({ message: "If that email has an unverified account, a new verification link has been sent." });
  });

  router.post("/customer/login", async (request, response) => {
    if (!rateLimit(request, response, `login:${request.ip}`, 10, 15 * 60 * 1000)) return;
    const email = normalizedEmail(request.body?.email);
    const password = request.body?.password;
    const customer = await findCustomerByEmail(email);
    const suppliedHash = typeof password === "string" && password.length <= 128
      ? makePasswordHash(password, customer?.password_salt || "invalid-account-salt").hash
      : "";
    if (!customer || !safeEqual(suppliedHash, customer.password_hash)) {
      return response.status(401).json({ error: "Email or password is incorrect." });
    }
    if (!customer.email_verified) return response.status(403).json({ error: "Verify your email before signing in." });

    const token = randomBytes(32).toString("hex");
    const csrfToken = randomBytes(32).toString("hex");
    customerSessions.set(token, { customerId: customer.id, csrfToken, expiresAt: Date.now() + sessionLifetime });
    response.cookie(cookieName, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: sessionLifetime,
      path: "/",
    });
    response.set("Cache-Control", "no-store");
    response.json({ authenticated: true, email: customer.email, csrfToken });
  });

  router.post("/customer/logout", requireCustomer, requireCustomerCsrf, (request, response) => {
    customerSessions.delete(request.customerSession.token);
    response.clearCookie(cookieName, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
    });
    response.status(204).end();
  });

  router.post("/customer/forgot-password", async (request, response) => {
    if (!rateLimit(request, response, `recovery:${request.ip}`, 5, 60 * 60 * 1000)) return;
    if (!smtpConfigured) return response.status(503).json({ error: "Password recovery email is not configured yet." });
    const email = normalizedEmail(request.body?.email);
    const customer = await findCustomerByEmail(email);
    if (customer) {
      const token = createToken();
      await saveReset(digest(token).toString("hex"), new Date(Date.now() + 60 * 60 * 1000).toISOString(), customer.id);
      const resetUrl = new URL("/account", publicUrl(request));
      resetUrl.searchParams.set("reset", token);
      await sendCustomerEmail(email, "Reset your shop account password", `Reset your password within one hour by opening this link:\n\n${resetUrl.toString()}\n\nIf you did not request a password reset, you can ignore this email.`);
    }
    response.status(202).json({ message: "If an account matches that email, a password reset link has been sent." });
  });

  router.post("/customer/reset-password", async (request, response) => {
    const token = typeof request.body?.token === "string" ? request.body.token : "";
    if (!/^[a-f0-9]{64}$/.test(token)) return response.status(400).json({ error: "This password reset link is invalid or expired." });
    const password = request.body?.password;
    validPassword(password);
    const customer = await findCustomerByReset(digest(token).toString("hex"), new Date().toISOString());
    if (!customer) return response.status(400).json({ error: "This password reset link is invalid or expired." });
    const credentials = makePasswordHash(password);
    await db.run("UPDATE customers SET password_hash = ?, password_salt = ?, reset_token_hash = NULL, reset_expires_at = NULL WHERE id = ?", [credentials.hash, credentials.salt, customer.id]);
    for (const [sessionToken, session] of customerSessions) {
      if (session.customerId === customer.id) customerSessions.delete(sessionToken);
    }
    response.json({ message: "Password updated. You can now sign in." });
  });

  router.get("/payments/config", (request, response) => {
    response.set("Cache-Control", "no-store");
    response.json({ stripe: stripeConfigured, paypal: paypalConfigured });
  });

  router.get("/customer/orders", requireCustomer, async (request, response) => {
    const orders = await db.all("SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC", [request.customerSession.customerId]);
    const results = [];
    for (const order of orders) {
      const items = await db.all("SELECT * FROM order_items WHERE order_id = ?", [order.id]);
      results.push({
        id: order.id,
        provider: order.provider,
        status: order.status,
        amount: order.amount_cents / 100,
        shippingAddress: JSON.parse(order.shipping_address),
        createdAt: order.created_at,
        items: items.map((item) => ({
          name: item.name,
          unitPrice: item.unit_price_cents / 100,
          quantity: item.quantity,
        })),
      });
    }
    response.json(results);
  });

  router.post("/customer/checkout/cancel", requireCustomer, requireCustomerCsrf, async (request, response) => {
    const orderId = typeof request.body?.orderId === "string" ? request.body.orderId : "";
    const order = orderId ? await orderForCustomer(orderId, request.customerSession.customerId) : null;
    if (!order) return response.status(404).json({ error: "The order was not found for this account." });
    if (order.status === "pending_payment") await updateOrderStatus("cancelled", new Date().toISOString(), order.id);
    response.json({ status: order.status === "pending_payment" ? "cancelled" : order.status });
  });

  async function prepareOrder(request, provider) {
    const input = request.body?.items;
    if (!Array.isArray(input) || input.length < 1 || input.length > 20) throw new CustomerInputError("Your bag must contain between 1 and 20 different items.");
    const shipping = validateShipping(request.body.shipping);
    const quantities = new Map();
    for (const item of input) {
      if (typeof item?.productId !== "string" || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 10) {
        throw new CustomerInputError("A bag item or quantity is invalid.");
      }
      quantities.set(item.productId, (quantities.get(item.productId) || 0) + item.quantity);
    }
    if ([...quantities.values()].some((quantity) => quantity > 10)) throw new CustomerInputError("You can order up to 10 of each product.");
    const products = [];
    for (const [id, quantity] of quantities) {
      const product = await db.get("SELECT id, name, price FROM products WHERE id = ? AND published = 1", [id]);
      if (!product) throw new CustomerInputError("A product in your bag is no longer available. Refresh the shop and try again.");
      products.push({ ...product, quantity, unitPriceCents: Math.round(Number(product.price) * 100) });
    }
    const amountCents = products.reduce((sum, product) => sum + product.unitPriceCents * product.quantity, 0);
    if (!Number.isSafeInteger(amountCents) || amountCents < 1) throw new CustomerInputError("The order total is invalid.");

    const id = randomUUID();
    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.run(
        "INSERT INTO orders (id, customer_id, provider, status, amount_cents, shipping_address, created_at, updated_at) VALUES (?, ?, ?, 'pending_payment', ?, ?, ?, ?)",
        [id, request.customerSession.customerId, provider, amountCents, JSON.stringify(shipping), now, now],
      );
      for (const product of products) {
        await tx.run(
          "INSERT INTO order_items (id, order_id, product_id, name, unit_price_cents, quantity) VALUES (?, ?, ?, ?, ?, ?)",
          [randomUUID(), id, product.id, product.name, product.unitPriceCents, product.quantity],
        );
      }
    });
    return { id, amountCents, shipping, products };
  }

  router.post("/customer/checkout/stripe", requireCustomer, requireCustomerCsrf, async (request, response) => {
    if (!stripeConfigured) return response.status(503).json({ error: "Stripe checkout is not configured. The shop owner must configure Stripe and its webhook first." });
    const customer = await findCustomerById(request.customerSession.customerId);
    if (!customer?.email_verified) return response.status(403).json({ error: "Verify your email before checkout." });
    const order = await prepareOrder(request, "stripe");
    try {
      const checkout = await stripe.checkout.sessions.create({
        mode: "payment",
        customer_email: customer.email,
        client_reference_id: order.id,
        metadata: { orderId: order.id, customerId: customer.id },
        line_items: order.products.map((product) => ({
          quantity: product.quantity,
          price_data: {
            currency: "usd",
            unit_amount: product.unitPriceCents,
            product_data: { name: product.name },
          },
        })),
        billing_address_collection: "required",
        success_url: `${publicUrl(request)}/account?stripe_session={CHECKOUT_SESSION_ID}`,
        cancel_url: `${publicUrl(request)}/account?checkout=cancelled&order_id=${encodeURIComponent(order.id)}`,
      });
      if (!checkout.url) throw new Error("Stripe did not return a checkout link.");
      await updateOrderProvider(checkout.id, new Date().toISOString(), order.id);
      response.json({ url: checkout.url });
    } catch (error) {
      await updateOrderStatus("failed", new Date().toISOString(), order.id);
      throw error;
    }
  });

  router.post("/customer/checkout/stripe/confirm", requireCustomer, requireCustomerCsrf, async (request, response) => {
    if (!stripeConfigured) return response.status(503).json({ error: "Stripe checkout is not configured." });
    const sessionId = typeof request.body?.sessionId === "string" ? request.body.sessionId : "";
    if (!sessionId) return response.status(400).json({ error: "The payment session is missing." });
    const checkout = await stripe.checkout.sessions.retrieve(sessionId);
    const order = checkout.metadata?.orderId ? await orderForCustomer(checkout.metadata.orderId, request.customerSession.customerId) : null;
    if (!order || order.provider_order_id !== checkout.id || checkout.payment_status !== "paid") {
      return response.status(400).json({ error: "Payment has not been confirmed for this account." });
    }
    await updateOrderStatus("paid", new Date().toISOString(), order.id);
    response.json({ status: "paid" });
  });

  router.post("/customer/checkout/paypal", requireCustomer, requireCustomerCsrf, async (request, response) => {
    if (!paypalConfigured) return response.status(503).json({ error: "PayPal checkout is not configured. The shop owner must configure PayPal merchant credentials first." });
    const customer = await findCustomerById(request.customerSession.customerId);
    if (!customer?.email_verified) return response.status(403).json({ error: "Verify your email before checkout." });
    const order = await prepareOrder(request, "paypal");
    try {
      const accessToken = await getPayPalAccessToken();
      const payload = await paypalRequest("/v2/checkout/orders", accessToken, {
        intent: "CAPTURE",
        purchase_units: [{
          reference_id: order.id,
          custom_id: order.id,
          amount: { currency_code: "USD", value: (order.amountCents / 100).toFixed(2) },
          items: order.products.map((product) => ({
            name: product.name.slice(0, 127),
            quantity: String(product.quantity),
            unit_amount: { currency_code: "USD", value: (product.unitPriceCents / 100).toFixed(2) },
          })),
          shipping: {
            name: { full_name: order.shipping.name },
            address: {
              address_line_1: order.shipping.address1,
              ...(order.shipping.address2 ? { address_line_2: order.shipping.address2 } : {}),
              admin_area_2: order.shipping.city,
              ...(order.shipping.region ? { admin_area_1: order.shipping.region } : {}),
              postal_code: order.shipping.postalCode,
              country_code: order.shipping.country,
            },
          },
        }],
        application_context: {
          return_url: `${publicUrl(request)}/account?paypal=success`,
          cancel_url: `${publicUrl(request)}/account?paypal=cancel&checkout=cancelled&order_id=${encodeURIComponent(order.id)}`,
          shipping_preference: "SET_PROVIDED_ADDRESS",
          user_action: "PAY_NOW",
        },
      });
      const approvalUrl = payload.links?.find((link) => link.rel === "payer-action" || link.rel === "approve")?.href;
      if (!approvalUrl) throw new Error("PayPal did not return an approval link.");
      await updateOrderProvider(payload.id, new Date().toISOString(), order.id);
      response.json({ url: approvalUrl });
    } catch (error) {
      await updateOrderStatus("failed", new Date().toISOString(), order.id);
      throw error;
    }
  });

  router.post("/customer/checkout/paypal/capture", requireCustomer, requireCustomerCsrf, async (request, response) => {
    if (!paypalConfigured) return response.status(503).json({ error: "PayPal checkout is not configured." });
    const paypalOrderId = typeof request.body?.orderId === "string" ? request.body.orderId : "";
    const order = await db.get("SELECT * FROM orders WHERE provider_order_id = ? AND customer_id = ? AND provider = 'paypal'", [paypalOrderId, request.customerSession.customerId]);
    if (!order) return response.status(404).json({ error: "The PayPal order was not found for this account." });
    if (order.status === "paid") return response.json({ status: "paid" });
    const accessToken = await getPayPalAccessToken();
    const capture = await paypalRequest(`/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, accessToken, {});
    const purchaseUnit = capture.purchase_units?.[0];
    const completedCapture = purchaseUnit?.payments?.captures?.find((payment) => payment.status === "COMPLETED");
    const capturedAmount = Number(completedCapture?.amount?.value);
    if (capture.status !== "COMPLETED"
      || purchaseUnit?.custom_id !== order.id
      || completedCapture?.amount?.currency_code !== "USD"
      || !Number.isFinite(capturedAmount)
      || Math.round(capturedAmount * 100) !== order.amount_cents) {
      return response.status(400).json({ error: "PayPal has not confirmed this order as paid." });
    }
    await updateOrderStatus("paid", new Date().toISOString(), order.id);
    response.json({ status: "paid" });
  });

  return router;
}

async function getPayPalAccessToken() {
  const baseUrl = process.env.PAYPAL_ENV === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
  const credentials = Buffer.from(`${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_CLIENT_SECRET}`).toString("base64");
  const response = await fetch(`${baseUrl}/v1/oauth2/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${credentials}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  const result = await response.json();
  if (!response.ok || !result.access_token) throw new Error("PayPal could not authenticate the shop account.");
  return result.access_token;
}

async function paypalRequest(path, accessToken, body) {
  const baseUrl = process.env.PAYPAL_ENV === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.message || "PayPal could not complete the payment request.");
    error.status = response.status >= 500 ? 502 : response.status;
    throw error;
  }
  return result;
}

export function createCustomerRouter(options) {
  const router = buildRouter(options);
  router.use((error, request, response, next) => {
    if (response.headersSent) return next(error);
    if (error instanceof CustomerInputError) return response.status(400).json({ error: error.message });
    console.error("Customer or checkout request failed:", error);
    response.status(500).json({ error: "The request could not be completed. Please try again later." });
  });
  return router;
}

export function handleStripeWebhook(db) {
  return async (request, response) => {
    if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) return response.status(503).send("Stripe webhook is not configured.");
    let event;
    try {
      event = stripe.webhooks.constructEvent(request.rawBody, request.get("stripe-signature"), process.env.STRIPE_WEBHOOK_SECRET);
    } catch (error) {
      console.error("Stripe webhook signature verification failed:", error.message);
      return response.status(400).send("Invalid webhook signature.");
    }
    try {
      if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
        const checkout = event.data.object;
        if (checkout.payment_status === "paid" && checkout.metadata?.orderId) {
          await db.run(
            "UPDATE orders SET status = 'paid', updated_at = ? WHERE id = ? AND provider = 'stripe' AND provider_order_id = ?",
            [new Date().toISOString(), checkout.metadata.orderId, checkout.id],
          );
        }
      } else if (event.type === "checkout.session.expired") {
        const checkout = event.data.object;
        if (checkout.metadata?.orderId) {
          await db.run(
            "UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND provider = 'stripe' AND status = 'pending_payment' AND provider_order_id = ?",
            [new Date().toISOString(), checkout.metadata.orderId, checkout.id],
          );
        }
      }
      response.json({ received: true });
    } catch (error) {
      console.error("Stripe webhook database update failed:", error);
      response.status(500).send("Webhook processing failed.");
    }
  };
}
