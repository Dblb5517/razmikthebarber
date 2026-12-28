import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, LogIn, LogOut } from "lucide-react";

function customerRequest(path, options = {}, csrfToken = "") {
  const headers = new Headers(options.headers || {});
  if (options.body) headers.set("Content-Type", "application/json");
  if (options.method && options.method !== "GET" && csrfToken) headers.set("X-Customer-CSRF", csrfToken);
  return fetch(path, { ...options, headers, credentials: "same-origin" }).then(async (response) => {
    if (response.status === 204) return null;
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "The request could not be completed.");
    return result;
  });
}

function money(amount) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(amount);
}

export default function CustomerPage() {
  const csrfToken = useRef("");
  const processedRedirect = useRef(false);
  const processedVerification = useRef(false);
  const [auth, setAuth] = useState(null);
  const [orders, setOrders] = useState([]);
  const [screen, setScreen] = useState("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const resetToken = new URLSearchParams(window.location.search).get("reset");

  useEffect(() => {
    let active = true;
    customerRequest("/api/customer/session")
      .then((result) => {
        if (!active) return;
        csrfToken.current = result.csrfToken;
        setAuth(result);
      })
      .catch((requestError) => {
        console.error("Could not check customer sign-in.", requestError);
        if (active) setError(requestError.message);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("verify");
    if (!token || processedVerification.current) return;
    processedVerification.current = true;
    setBusy(true);
    customerRequest("/api/customer/verify-email", {
      method: "POST",
      body: JSON.stringify({ token }),
    })
      .then((result) => {
        setMessage(result.message);
        setScreen("login");
        window.history.replaceState({}, "", "/account");
      })
      .catch((requestError) => setError(requestError.message))
      .finally(() => setBusy(false));
  }, []);

  useEffect(() => {
    if (!auth?.authenticated) return;
    let active = true;
    customerRequest("/api/customer/orders")
      .then((result) => { if (active) setOrders(result); })
      .catch((requestError) => { if (active) setError(requestError.message); });
    return () => { active = false; };
  }, [auth?.authenticated]);

  useEffect(() => {
    if (!auth?.authenticated || processedRedirect.current) return;
    const query = new URLSearchParams(window.location.search);
    const stripeSession = query.get("stripe_session");
    const paypalOrder = query.get("token");
    const cancelledOrder = query.get("checkout") === "cancelled" ? query.get("order_id") : "";
    if (!stripeSession && !(paypalOrder && query.get("paypal") === "success") && !cancelledOrder) return;
    processedRedirect.current = true;
    setBusy(true);
    const path = cancelledOrder
      ? "/api/customer/checkout/cancel"
      : stripeSession
      ? "/api/customer/checkout/stripe/confirm"
      : "/api/customer/checkout/paypal/capture";
    const payload = stripeSession ? { sessionId: stripeSession } : { orderId: cancelledOrder || paypalOrder };
    customerRequest(path, { method: "POST", body: JSON.stringify(payload) }, csrfToken.current)
      .then(async (result) => {
        setMessage(cancelledOrder ? "Checkout canceled. Your order was not charged." : result.status === "paid" ? "Payment confirmed. Your order is recorded." : "Payment update received.");
        const refreshedOrders = await customerRequest("/api/customer/orders");
        setOrders(refreshedOrders);
        window.history.replaceState({}, "", "/account");
      })
      .catch((requestError) => setError(requestError.message))
      .finally(() => setBusy(false));
  }, [auth?.authenticated]);

  async function submit(event) {
    event.preventDefault();
    setError("");
    setMessage("");
    setBusy(true);
    try {
      if (screen === "register") {
        const result = await customerRequest("/api/customer/register", {
          method: "POST",
          body: JSON.stringify({ email, password }),
        });
        setMessage(result.message);
        setPassword("");
        setScreen("check-email");
      } else if (screen === "forgot") {
        const result = await customerRequest("/api/customer/forgot-password", {
          method: "POST",
          body: JSON.stringify({ email }),
        });
        setMessage(result.message);
        setPassword("");
      } else if (screen === "verify") {
        const result = await customerRequest("/api/customer/resend-verification", {
          method: "POST",
          body: JSON.stringify({ email }),
        });
        setMessage(result.message);
      } else if (screen === "reset") {
        const token = new URLSearchParams(window.location.search).get("reset") || "";
        const result = await customerRequest("/api/customer/reset-password", {
          method: "POST",
          body: JSON.stringify({ token, password }),
        });
        setMessage(result.message);
        setPassword("");
        setAuth({ authenticated: false, email: "", verified: false });
        window.history.replaceState({}, "", "/account");
        setScreen("login");
      } else {
        const result = await customerRequest("/api/customer/login", {
          method: "POST",
          body: JSON.stringify({ email, password }),
        });
        csrfToken.current = result.csrfToken;
        setPassword("");
        setAuth({ authenticated: true, email: result.email, verified: true, csrfToken: result.csrfToken });
        setMessage("You are signed in.");
        if (new URLSearchParams(window.location.search).get("return") === "checkout") {
          window.location.assign("/?checkout=1");
        }
      }
    } catch (requestError) {
      setError(requestError.message);
      if (screen === "login" && requestError.message === "Verify your email before signing in.") setScreen("verify");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setError("");
    try {
      await customerRequest("/api/customer/logout", { method: "POST" }, csrfToken.current);
      csrfToken.current = "";
      setAuth({ authenticated: false, email: "", verified: false });
      setOrders([]);
      setMessage("You are signed out.");
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  if (auth?.authenticated && !resetToken) {
    return <main className="customer-page">
      <header className="admin-header">
        <a className="brand" href="/"><span className="brand-mark">RD</span><span>RAZMIK <b>DANIELYAN</b></span></a>
        <div className="admin-header-actions"><span className="customer-email">{auth.email}</span><button className="admin-secondary-button" onClick={signOut}><LogOut size={14} /> Sign out</button></div>
      </header>
      <section className="customer-content">
        <div className="customer-heading">
          <div className="eyebrow"><span className="eyebrow-line" /> CUSTOMER ACCOUNT</div>
          <h1>Your orders.</h1>
          <p>Signed in as {auth.email}</p>
          <a className="customer-back-link" href="/"><ArrowLeft size={14} /> Back to the shop</a>
        </div>
        {message && <div className="admin-success" role="status">{message}</div>}
        {error && <div className="admin-error" role="alert">{error}</div>}
        {busy && <p className="customer-loading" role="status">Updating your account…</p>}
        <div className="customer-order-list">
          {orders.length ? orders.map((order) => <article className="customer-order" key={order.id}>
            <div className="customer-order-heading"><div><span>ORDER</span><b>{order.id.slice(0, 8).toUpperCase()}</b></div><span className={`customer-order-status ${order.status}`}>{order.status.replace("_", " ")}</span></div>
            <ul>{order.items.map((item, index) => <li key={`${item.name}-${index}`}><span>{item.quantity} × {item.name}</span><b>{money(item.unitPrice * item.quantity)}</b></li>)}</ul>
            <div className="customer-order-total"><span>Total</span><b>{money(order.amount)}</b></div>
            <p className="customer-order-date">{new Date(order.createdAt).toLocaleString()}</p>
          </article>) : <div className="customer-empty-orders"><h2>No orders yet.</h2><p>When you place an order, its status and details will appear here.</p><a className="publish-button" href="/">Browse products <ArrowRight size={15} /></a></div>}
        </div>
      </section>
    </main>;
  }

  const activeScreen = resetToken ? "reset" : screen;
  const isForm = ["login", "register", "forgot", "reset", "verify"].includes(activeScreen);
  const heading = {
    login: "Welcome back.",
    register: "Create your account.",
    forgot: "Reset your password.",
    reset: "Choose a new password.",
    verify: "Verify your email.",
    "check-email": "Check your inbox.",
  }[activeScreen] || "Customer sign in";

  return <main className="customer-page customer-auth-page">
    <header className="admin-header">
      <a className="brand" href="/"><span className="brand-mark">RD</span><span>RAZMIK <b>DANIELYAN</b></span></a>
      <a className="admin-store-link" href="/">Return to shop <ArrowRight size={14} /></a>
    </header>
    <section className="customer-auth-card">
      <div className="eyebrow"><span className="eyebrow-line" /> CUSTOMER ACCOUNT</div>
      <h1>{heading}</h1>
      <p className="customer-auth-intro">Sign in to review your orders or create an account to shop.</p>
      {message && <div className="admin-success" role="status">{message}</div>}
      {error && <div className="admin-error" role="alert">{error}</div>}
      {auth === null && !error && <p className="customer-loading" role="status">Checking your account…</p>}
      {activeScreen === "check-email" && <div className="customer-check-email"><Check size={20} /><p>Follow the verification link in your email. You must verify your email before signing in.</p></div>}
      {isForm && <form onSubmit={submit}>
        {activeScreen !== "reset" && <label className="form-label">Email address<input type="email" name="email" autoComplete="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} /></label>}
        {!["forgot", "verify"].includes(activeScreen) && <label className="form-label">{activeScreen === "reset" ? "New password" : "Password"}<input type="password" name="password" autoComplete={activeScreen === "login" ? "current-password" : "new-password"} required minLength={12} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} /></label>}
        {activeScreen === "register" && <p className="customer-password-hint">Use at least 12 characters. We’ll email a verification link before your first sign-in.</p>}
        <button className="publish-button" type="submit" disabled={busy}>{busy ? "Please wait…" : activeScreen === "login" ? "Sign in" : activeScreen === "register" ? "Create account" : activeScreen === "forgot" ? "Send reset link" : activeScreen === "verify" ? "Send verification link" : "Update password"} <LogIn size={15} /></button>
      </form>}
      <nav className="customer-auth-links" aria-label="Account options">
        {activeScreen === "login" && <><button type="button" onClick={() => { setError(""); setMessage(""); setScreen("register"); }}>Create an account</button><button type="button" onClick={() => { setError(""); setMessage(""); setScreen("forgot"); }}>Forgot password?</button></>}
        {(activeScreen === "register" || activeScreen === "forgot" || activeScreen === "verify" || activeScreen === "check-email") && <button type="button" onClick={() => { setError(""); setMessage(""); setScreen("login"); }}>Back to sign in</button>}
        {activeScreen === "reset" && <button type="button" onClick={() => { window.history.replaceState({}, "", "/account"); setError(""); setMessage(""); setScreen("login"); }}>Back to sign in</button>}
      </nav>
      <div className="customer-auth-footer"><Check size={14} /> Email verification required for account security.</div>
    </section>
  </main>;
}
