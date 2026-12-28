import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  ExternalLink,
  LogIn,
  LogOut,
  Pencil,
  Menu,
  Minus,
  Plus,
  Scissors,
  ShoppingBag,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";

const categories = ["Everything", "Clippers & trimmers", "Shave & skin", "Care & styling", "Accessories"];
const googleAnalyticsId = import.meta.env.VITE_GOOGLE_ANALYTICS_ID;
const googleAdsId = import.meta.env.VITE_GOOGLE_ADS_ID;
const policyTitles = {
  privacy: "Privacy policy",
  terms: "Terms and conditions",
  cookies: "Cookie policy",
  refunds: "Refund policy",
};

function readStorage(key, fallback) {
  try {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : fallback;
  } catch (error) {
    console.error(`Could not read ${key} from local storage.`, error);
    return fallback;
  }
}

function readCart() {
  const saved = readStorage("clipper-club-cart", []);
  if (!Array.isArray(saved)) return [];
  return saved.filter((item) => item && typeof item === "object" && Number.isInteger(item.quantity) && item.quantity > 0);
}

function money(amount) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(amount);
}

function useAccessibleDialog(dialogRef, onClose) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;

    const previousFocus = document.activeElement;
    const selector = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    const getFocusable = () => Array.from(dialog.querySelectorAll(selector)).filter((element) => element.getClientRects().length);
    const focusable = getFocusable();
    (focusable[0] || dialog).focus();

    function handleKeyDown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;

      const currentFocusable = getFocusable();
      if (!currentFocusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = currentFocusable[0];
      const last = currentFocusable[currentFocusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [dialogRef]);
}

function App() {
  const [products, setProducts] = useState([]);
  const [productsLoading, setProductsLoading] = useState(true);
  const [productsError, setProductsError] = useState("");
  const [cart, setCart] = useState(readCart);
  const [activeCategory, setActiveCategory] = useState("Everything");
  const [sortOrder, setSortOrder] = useState("featured");
  const [isCartOpen, setIsCartOpen] = useState(() => new URLSearchParams(window.location.search).get("checkout") === "1");
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [cookieConsent, setCookieConsent] = useState(() => readStorage("clipper-club-cookie-consent", null));
  const [showCookieSettings, setShowCookieSettings] = useState(false);
  const [activePolicy, setActivePolicy] = useState(() => policyTitles[window.location.hash.slice(1)] ? window.location.hash.slice(1) : null);
  const hasGlobalPrivacyControl = navigator.globalPrivacyControl === true;

  useEffect(() => {
    function handleHashChange() {
      const policy = policyTitles[window.location.hash.slice(1)] ? window.location.hash.slice(1) : null;
      setActivePolicy(policy);
      if (policy) window.scrollTo(0, 0);
    }
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/products")
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "The product catalog could not be loaded.");
        if (!Array.isArray(data)) throw new Error("The product catalog response is invalid.");
        return data;
      })
      .then((catalog) => {
        if (!active) return;
        setProducts(catalog);
        const publishedById = new Map(catalog.map((product) => [product.id, product]));
        setCart((current) => current
          .filter((item) => publishedById.has(item.id))
          .map((item) => ({ ...publishedById.get(item.id), quantity: item.quantity })));
      })
      .catch((error) => {
        console.error("Could not load the product catalog.", error);
        if (active) {
          setProductsError(error.message);
          setCart([]);
        }
      })
      .finally(() => {
        if (active) setProductsLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("clipper-club-cart", JSON.stringify(cart));
    } catch (error) {
      console.error("Could not save your bag to local storage.", error);
      setNotice("Browser storage is full. Your bag may not be saved.");
    }
  }, [cart]);

  useEffect(() => {
    if (!notice) return undefined;
    const timeout = window.setTimeout(() => setNotice(""), 2600);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  useEffect(() => {
    const configuredIds = [googleAnalyticsId, googleAdsId].filter(Boolean);
    if (!configuredIds.length) return;

    const analyticsEnabled = cookieConsent?.analytics && googleAnalyticsId;
    const advertisingEnabled = !hasGlobalPrivacyControl && cookieConsent?.advertising && googleAdsId;
    if (!analyticsEnabled && !advertisingEnabled) {
      if (typeof window.gtag === "function") {
        window.gtag("consent", "update", {
          ad_storage: "denied",
          ad_user_data: "denied",
          ad_personalization: "denied",
          analytics_storage: "denied",
        });
      }
      return;
    }

    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };
    window.gtag("consent", "default", {
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
      analytics_storage: "denied",
    });
    window.gtag("consent", "update", {
      ad_storage: advertisingEnabled ? "granted" : "denied",
      ad_user_data: advertisingEnabled ? "granted" : "denied",
      ad_personalization: advertisingEnabled ? "granted" : "denied",
      analytics_storage: analyticsEnabled ? "granted" : "denied",
    });
    window.gtag("js", new Date());
    if (analyticsEnabled) window.gtag("config", googleAnalyticsId);
    if (advertisingEnabled) window.gtag("config", googleAdsId);

    if (!document.getElementById("google-tag-script")) {
      const script = document.createElement("script");
      script.id = "google-tag-script";
      script.async = true;
      script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(analyticsEnabled ? googleAnalyticsId : googleAdsId)}`;
      document.head.appendChild(script);
    }
  }, [cookieConsent]);

  const visibleProducts = useMemo(() => {
    const matching = activeCategory === "Everything" ? [...products] : products.filter((item) => item.category === activeCategory);
    if (sortOrder === "price-low") return matching.sort((a, b) => a.price - b.price);
    if (sortOrder === "price-high") return matching.sort((a, b) => b.price - a.price);
    return matching;
  }, [products, activeCategory, sortOrder]);

  const cartCount = cart.reduce((total, item) => total + item.quantity, 0);
  const subtotal = cart.reduce((total, item) => total + item.price * item.quantity, 0);

  function addToCart(product) {
    const cartProduct = { ...product, images: undefined };
    setCart((current) => {
      const found = current.find((item) => item.id === product.id);
      return found
        ? current.map((item) => (item.id === product.id ? { ...item, quantity: item.quantity + 1 } : item))
        : [...current, { ...cartProduct, quantity: 1 }];
    });
    setNotice(`${product.name} added to your bag`);
  }

  function updateQuantity(id, amount) {
    setCart((current) => current
      .map((item) => (item.id === id ? { ...item, quantity: item.quantity + amount } : item))
      .filter((item) => item.quantity > 0));
  }

  function saveCookieConsent(preferences) {
    const saved = { ...preferences, advertising: hasGlobalPrivacyControl ? false : preferences.advertising, savedAt: new Date().toISOString() };
    try {
      localStorage.setItem("clipper-club-cookie-consent", JSON.stringify(saved));
      setCookieConsent(saved);
      setShowCookieSettings(false);
    } catch (error) {
      console.error("Could not save cookie preferences.", error);
      setNotice("Cookie preferences could not be saved. Check your browser storage settings.");
    }
  }

  const shop = (
    <>
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <header className="site-header">
        <a className="brand" href="#" aria-label="Razmik Danielyan home">
          <span className="brand-mark">RD</span>
          <span>RAZMIK <b>DANIELYAN</b></span>
        </a>
        <nav className="desktop-nav" aria-label="Main navigation">
          <a className="nav-active" href="#shop">The shop</a>
          <a href="#story">Our story</a>
          <a href="#shipping">Shipping information</a>
        </nav>
        <div className="header-actions">
          <a className="customer-login-link" href="/account"><LogIn size={15} /> Customer sign in</a>
          <a className="owner-login-link" href="/admin"><LogIn size={15} /> Owner login</a>
          <button className="bag-button" onClick={() => setIsCartOpen(true)} aria-label={`Open bag, ${cartCount} items`}>
            <ShoppingBag size={19} strokeWidth={1.7} /><span>Bag</span><span className="bag-count">{cartCount}</span>
          </button>
          <button className="mobile-menu" aria-label={isMenuOpen ? "Close menu" : "Open menu"} aria-expanded={isMenuOpen} onClick={() => setIsMenuOpen((open) => !open)}>{isMenuOpen ? <X size={21} /> : <Menu size={21} />}</button>
        </div>
        {isMenuOpen && <nav className="mobile-nav" aria-label="Mobile navigation">{[["The shop", "#shop"], ["Our story", "#story"], ["Shipping information", "#shipping"], ["Customer sign in", "/account"], ["Owner login", "/admin"]].map(([label, href]) => <a key={href} href={href} onClick={() => setIsMenuOpen(false)}>{label}<ArrowRight size={14} /></a>)}</nav>}
      </header>

      <main id="main-content">
        <section className="hero">
          <div className="hero-copy">
            <div className="eyebrow"><span className="eyebrow-line" /> RAZMIK DANIELYAN · BARBER</div>
            <h1>Sharp work.<br />Starts <em>here.</em></h1>
            <p>Browse grooming tools, shaving essentials, and care products.</p>
            <a className="hero-cta" href="#shop">Browse products <ArrowRight size={17} /></a>
            <div className="hero-note"><span className="hero-note-mark">RD</span><span>RAZMIK DANIELYAN<br /><b>Barber</b></span></div>
          </div>
          <div className="hero-art">
            <img src="https://images.unsplash.com/photo-1503951914875-452162b0f3f1?auto=format&fit=crop&w=1400&q=90" alt="Stock photograph of a barbershop interior" />
            <div className="hero-image-shade" />
            <div className="hero-stamp"><span>RAZMIK DANIELYAN</span><b>BARBER</b><span>GROOMING PRODUCTS</span></div>
            <div className="hero-side-caption">GROOMING PRODUCTS <span>↗</span></div>
          </div>
          <div className="hero-index">01 <span /> 04</div>
          <a className="scroll-cue" href="#shop"><ArrowDown size={14} /> SCROLL TO THE GOOD STUFF</a>
        </section>

        <div className="brand-ticker" aria-label="Grooming tools, shaving, and care products">
          <div className="ticker-track" aria-hidden="true">{Array.from({ length: 4 }, (_, index) => <span key={index}>GROOMING TOOLS <i>✳</i> SHAVING <i>✳</i> CARE PRODUCTS <i>✳</i></span>)}</div>
        </div>

        <section className="trust-strip" id="shipping" aria-label="Shipping information">
          <div><Check size={17} /><span>Worldwide shipping stated by seller, subject to restrictions</span></div>
          <span className="trust-divider" />
          <div><Check size={17} /><span>Shipping included in listed item prices</span></div>
          <span className="trust-divider" />
          <div><Check size={17} /><span>Delivery times vary by item and holiday demand</span></div>
        </section>

        <section className="shop-section" id="shop">
          <div className="section-heading">
            <div>
              <div className="eyebrow"><span className="eyebrow-line" /> RAZMIK DANIELYAN — THE BARBER</div>
              <h2>Tools of the <em>trade.</em></h2>
              <p>Browse available grooming and care products.</p>
              <div className="shop-notice" role="note">{productsError || "Products are managed in Shop admin. Sign in to check out; payment options appear when configured."}</div>
            </div>
            <div className="product-tools">
              <label className="sort-select"><SlidersHorizontal size={15} /><select value={sortOrder} onChange={(event) => setSortOrder(event.target.value)} aria-label="Sort products">
                <option value="featured">Featured</option><option value="price-low">Price: low to high</option><option value="price-high">Price: high to low</option>
              </select><ChevronDown size={14} /></label>
            </div>
          </div>
          <div className="category-row" role="group" aria-label="Filter products by category">
            {categories.map((category) => <button key={category} className={activeCategory === category ? "category-chip active" : "category-chip"} onClick={() => setActiveCategory(category)} aria-pressed={activeCategory === category}>{category}</button>)}
            <span className="item-count">{visibleProducts.length} PIECES</span>
          </div>
          {productsLoading ? <div className="empty-products" role="status">Loading products…</div> : visibleProducts.length ? <div className="product-grid">
            {visibleProducts.map((product, index) => <article className="product-card" key={product.id}>
              <div className={`product-image product-image-${index % 4}`}>
                <button className="product-open" onClick={() => setSelectedProduct(product)} aria-label={`View ${product.name} details and photos`}>
                  <img src={product.images?.[0] || product.image} alt={`Product photo for ${product.name}`} />
                  <span className="view-product">VIEW DETAILS <ArrowRight size={13} /></span>
                </button>
                <button className="quick-add" onClick={() => addToCart(product)} aria-label={`Add ${product.name} to bag`}><Plus size={19} /></button>
              </div>
              <div className="product-meta"><span>{product.category}</span></div>
              <div className="product-title-row"><button className="product-name-button" onClick={() => setSelectedProduct(product)}>{product.name}</button><span>{money(product.price)}</span></div>
              {product.description && <p className="product-description">{product.description}</p>}
            </article>)}
          </div> : <div className="empty-products"><Scissors size={24} /><p>{productsError ? "Products could not be loaded." : "Nothing on this shelf just yet."}</p><span>Visit again soon for new products.</span></div>}
          <div className="shop-footer"><span>Product information is provided by the seller.</span><a href="#story">About the seller <ArrowRight size={14} /></a></div>
        </section>

        <section className="story-section" id="story">
          <div className="story-image"><img src="https://images.unsplash.com/photo-1585747860715-2ba37e788b70?auto=format&fit=crop&w=1100&q=85" alt="Stock photo of a barber shop interior" /><span className="story-caption">RAZMIK DANIELYAN — THE BARBER</span></div>
          <div className="story-copy"><div className="eyebrow"><span className="eyebrow-line" /> ABOUT THE SELLER</div><h2>Razmik<br />Danielyan.</h2><p>Razmik Danielyan — The Barber sells grooming tools and care products. Product descriptions and prices are provided by the seller; review the item details before placing an order.</p><p>Shipping is included in listed item prices. Delivery times vary by item and may be affected by holiday demand.</p><a href="#shop" className="story-link">Browse products <ArrowRight size={15} /></a></div>
        </section>
      </main>

      <footer className="site-footer">
        <a className="brand footer-brand" href="#shop" aria-label="Razmik Danielyan home"><span className="brand-mark">RD</span><span>RAZMIK <b>DANIELYAN</b></span></a>
        <nav className="legal-links" aria-label="Legal information">
          <a href="#privacy">Privacy policy</a><a href="#terms">Terms and conditions</a><a href="#cookies">Cookie policy</a><a href="#refunds">Refund policy</a>
          <a href="/account">Customer sign in</a><a href="/admin">Owner login</a>
          <button type="button" onClick={() => setShowCookieSettings(true)}>Cookie settings</button>
        </nav>
        <span>© 2026 RAZMIK DANIELYAN</span>
      </footer>

      {notice && <div className="toast" role="status"><Check size={16} /> {notice}</div>}
      {isCartOpen && <CartDrawer cart={cart} subtotal={subtotal} onClose={() => setIsCartOpen(false)} onChangeQuantity={updateQuantity} onRemove={(id) => setCart((current) => current.filter((item) => item.id !== id))} />}
      {selectedProduct && <ProductDetailModal key={selectedProduct.id} product={selectedProduct} onClose={() => setSelectedProduct(null)} onAdd={() => { addToCart(selectedProduct); setSelectedProduct(null); }} />}
    </>
  );

  return <>
    {activePolicy ? <PolicyPage policy={activePolicy} onCookieSettings={() => setShowCookieSettings(true)} /> : shop}
    {!cookieConsent && <CookieBanner onChoose={saveCookieConsent} onCustomize={() => setShowCookieSettings(true)} />}
    {showCookieSettings && <CookiePreferences initial={cookieConsent} hasGlobalPrivacyControl={hasGlobalPrivacyControl} onClose={() => setShowCookieSettings(false)} onSave={saveCookieConsent} />}
  </>;
}

export function AdminPage() {
  const csrfToken = useRef("");
  const [authState, setAuthState] = useState("checking");
  const [adminConfigured, setAdminConfigured] = useState(true);
  const [password, setPassword] = useState("");
  const [products, setProducts] = useState([]);
  const [editingProduct, setEditingProduct] = useState(null);
  const [addingProduct, setAddingProduct] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function adminRequest(path, options = {}) {
    const { csrf = true, ...fetchOptions } = options;
    const headers = new Headers(fetchOptions.headers || {});
    if (fetchOptions.body) headers.set("Content-Type", "application/json");
    if (csrf && fetchOptions.method && fetchOptions.method !== "GET") headers.set("X-Admin-CSRF", csrfToken.current);
    const response = await fetch(path, { ...fetchOptions, headers, credentials: "same-origin" });
    if (response.status === 204) return null;
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "The request could not be completed.");
    return result;
  }

  async function refreshProducts() {
    const savedProducts = await adminRequest("/api/admin/products");
    setProducts(savedProducts);
  }

  useEffect(() => {
    let active = true;
    fetch("/api/admin/session")
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not check admin sign-in.");
        return result;
      })
      .then(async (result) => {
        if (!active) return;
        setAdminConfigured(result.configured);
        csrfToken.current = result.csrfToken;
        if (result.authenticated) {
          setAuthState("signed-in");
          await refreshProducts();
        } else {
          setAuthState("signed-out");
        }
      })
      .catch((requestError) => {
        console.error("Could not check admin sign-in.", requestError);
        if (active) {
          setError(requestError.message);
          setAuthState("signed-out");
        }
      });
    return () => { active = false; };
  }, []);

  async function signIn(event) {
    event.preventDefault();
    setError("");
    try {
      const result = await adminRequest("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({ password }),
        csrf: false,
      });
      csrfToken.current = result.csrfToken;
      setPassword("");
      setAuthState("signed-in");
      await refreshProducts();
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function saveProduct(product) {
    setError("");
    const isEditing = Boolean(product.id);
    const path = isEditing ? `/api/admin/products/${encodeURIComponent(product.id)}` : "/api/admin/products";
    await adminRequest(path, {
      method: isEditing ? "PUT" : "POST",
      body: JSON.stringify(product),
    });
    await refreshProducts();
    setAddingProduct(false);
    setEditingProduct(null);
    setNotice(isEditing ? "Product changes saved." : "Product saved as a draft.");
  }

  async function setPublished(product) {
    setBusyId(product.id);
    setError("");
    try {
      await adminRequest(`/api/admin/products/${encodeURIComponent(product.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ published: !product.published }),
      });
      await refreshProducts();
      setNotice(product.published ? "Product unpublished." : "Product published.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyId("");
    }
  }

  async function moveProduct(product, direction) {
    setBusyId(product.id);
    setError("");
    try {
      await adminRequest(`/api/admin/products/${encodeURIComponent(product.id)}/position`, {
        method: "PATCH",
        body: JSON.stringify({ direction }),
      });
      await refreshProducts();
      setNotice(`Moved "${product.name}" ${direction}.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyId("");
    }
  }

  async function deleteProduct(product) {
    await adminRequest(`/api/admin/products/${encodeURIComponent(product.id)}`, { method: "DELETE" });
    await refreshProducts();
    setEditingProduct(null);
    setAddingProduct(false);
    setNotice("Product deleted.");
  }

  async function removeProduct(product) {
    if (!window.confirm(`Delete "${product.name}" permanently?`)) return;
    setBusyId(product.id);
    setError("");
    try {
      await deleteProduct(product);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyId("");
    }
  }

  async function signOut() {
    setError("");
    try {
      await adminRequest("/api/admin/logout", { method: "POST" });
      csrfToken.current = "";
      setProducts([]);
      setAuthState("signed-out");
      setNotice("Signed out.");
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  return <main className="admin-page">
    <header className="admin-header">
      <a className="brand" href="/" aria-label="Razmik Danielyan storefront"><span className="brand-mark">RD</span><span>RAZMIK <b>DANIELYAN</b></span></a>
      <div className="admin-header-actions">
        <a href="/" className="admin-store-link"><ExternalLink size={15} /> View storefront</a>
        {authState === "signed-in" && <button className="admin-secondary-button" type="button" onClick={signOut}><LogOut size={15} /> Sign out</button>}
      </div>
    </header>

    {authState !== "signed-in" ? <section className="admin-login">
      <div className="eyebrow"><span className="eyebrow-line" /> SHOP CONTROL</div>
      <h1>Sign in to manage your shop.</h1>
      <p>Only the shop admin can create, edit, publish, or remove products.</p>
      {!adminConfigured && <div className="admin-warning" role="note">Admin access is not configured. Add a password of at least 16 characters as <code>ADMIN_PASSWORD</code> in your local <code>.env</code> file, then restart the server.</div>}
      {error && <p className="admin-error" role="alert">{error}</p>}
      {authState === "checking" ? <p role="status">Checking admin session…</p> : <form onSubmit={signIn}>
        <label className="form-label">Admin password<input autoComplete="current-password" required type="password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        <button className="publish-button" type="submit" disabled={!adminConfigured}>Sign in</button>
      </form>}
    </section> : <section className="admin-content">
      <div className="admin-title-row">
        <div><div className="eyebrow"><span className="eyebrow-line" /> SHOP CONTROL</div><h1>Products</h1><p>Save items as drafts, then publish them to the storefront when ready.</p></div>
        <button className="publish-button admin-add-button" type="button" onClick={() => setAddingProduct(true)}><Plus size={16} /> Add product</button>
      </div>
      {error && <p className="admin-error" role="alert">{error}</p>}
      {notice && <p className="admin-success" role="status">{notice}</p>}
      {products.length ? <div className="admin-product-list">
        {products.map((product, index) => <article className="admin-product-row" key={product.id}>
          <img src={product.image} alt="" />
          <div className="admin-product-info"><h2>{product.name}</h2><span>{product.category} · {money(product.price)}</span></div>
          <span className={product.published ? "product-status published" : "product-status"}>{product.published ? "Published" : "Draft"}</span>
          <div className="admin-product-actions">
            <button className="admin-move-button" type="button" disabled={busyId === product.id || index === 0} aria-label={`Move ${product.name} up`} title="Move up" onClick={() => moveProduct(product, "up")}><ArrowUp size={14} /></button>
            <button className="admin-move-button" type="button" disabled={busyId === product.id || index === products.length - 1} aria-label={`Move ${product.name} down`} title="Move down" onClick={() => moveProduct(product, "down")}><ArrowDown size={14} /></button>
            <button className="admin-secondary-button" type="button" disabled={busyId === product.id} onClick={() => setEditingProduct(product)}><Pencil size={14} /> Edit</button>
            <button className="admin-secondary-button" type="button" disabled={busyId === product.id} onClick={() => setPublished(product)}>{product.published ? <EyeOff size={14} /> : <Eye size={14} />}{product.published ? "Unpublish" : "Publish"}</button>
            <button className="admin-danger-button" type="button" disabled={busyId === product.id} onClick={() => removeProduct(product)}><Trash2 size={14} /> Delete</button>
          </div>
        </article>)}
      </div> : <div className="admin-empty"><Scissors size={25} /><h2>No products yet</h2><p>Add your first item. It stays a draft until you choose Publish.</p><button className="admin-secondary-button" type="button" onClick={() => setAddingProduct(true)}><Plus size={15} /> Add a product</button></div>}
    </section>}

    {(addingProduct || editingProduct) && <AddProductModal
      product={editingProduct || undefined}
      onClose={() => { setAddingProduct(false); setEditingProduct(null); }}
      onSave={saveProduct}
      onDelete={deleteProduct}
    />}
  </main>;
}

function PolicyPage({ policy, onCookieSettings }) {
  const title = policyTitles[policy];

  return <main className="policy-page">
    <a className="skip-link" href="#policy-main">Skip to policy</a>
    <header className="policy-header">
      <a className="brand" href="#shop" aria-label="Return to the Razmik Danielyan shop"><span className="brand-mark">RD</span><span>RAZMIK <b>DANIELYAN</b></span></a>
      <a className="policy-back" href="#shop"><ArrowLeft size={15} /> Return to the shop</a>
    </header>
    <article className="policy-content" id="policy-main" tabIndex="-1">
      <div className="eyebrow"><span className="eyebrow-line" /> RAZMIK DANIELYAN — THE BARBER</div>
      <h1>{title}</h1>
      <p className="policy-updated">Draft for review · Updated December 25, 2026</p>
      <div className="policy-warning" role="note">
        <b>Important: this is a draft, not a legal compliance guarantee.</b>
        <p>The seller has not provided a customer-support email or mailing address, and worldwide sales rules have not been reviewed for each destination. Complete the missing details and have these policies reviewed for every market before accepting orders.</p>
      </div>

      {policy === "privacy" && <>
        <h2>Who operates this shop</h2>
        <p>The seller identifies themself as “Razmik Danielyan — The Barber,” based in California, United States. A verified legal business name, mailing address, and privacy contact have not been supplied. Add these details before publishing this policy.</p>
        <h2>Information handled by this site</h2>
        <p>Customers may create an account with an email address and password. The shop stores the email address, a salted password hash (not the password itself), verification and password-reset token hashes, and account creation time. Verification and password-reset emails are sent through the shop's configured email provider. Customer sessions use an HttpOnly cookie; temporary sign-in rate limits use request IP addresses in server memory.</p>
        <p>When an order is placed, the shop stores its items, prices, payment provider and status, order time, and the shipping name and address supplied at checkout. The shop does not store card details. If enabled, Stripe or PayPal processes payment information under its own terms and privacy notice. Order records are retained in the shop database; the seller must define and publish a retention and deletion schedule and provide a usable privacy contact.</p>
        <p>The shopping bag and cookie choices are saved in local storage on the customer's device. The admin area requires a password and stores a short-lived sign-in session in an HttpOnly cookie.</p>
        <p>The page loads fonts from Google Fonts and photographs from Unsplash. Visiting those resources may disclose your IP address and technical request information to those providers. Their own privacy terms apply.</p>
        <h2>Analytics, advertising, and cookies</h2>
        <p>Google Analytics or Google advertising tags are not active by default. They load only if the relevant site configuration is supplied and you opt in to that category in cookie settings. Advertising tags remain off when your browser sends a Global Privacy Control signal. You can change your choice using the “Cookie settings” link in the footer. The site currently does not use a server-side consent or customer-data platform.</p>
        <h2>Retention and your choices</h2>
        <p>Bag and cookie-choice data remain in this browser until removed or browser storage is cleared. Customer accounts and order records remain in the shop database until deleted under a retention process that the seller must define. Product records and uploaded images remain until edited or deleted by the administrator. There is no self-service account deletion feature; to request access, correction, or deletion, a usable privacy contact must be published, but it has not yet been provided.</p>
        <p>Depending on where you live, privacy laws may give you additional rights. This draft does not determine which laws apply or replace any rights that cannot be waived.</p>
        <p>This draft is not a complete California privacy notice or a determination of obligations under the CCPA/CPRA. Applicability, required disclosures, privacy-request handling, and any opt-out duties must be assessed before analytics or advertising are activated.</p>
        <h2>Children and changes</h2>
        <p>This shop is intended for adults making purchases. The seller should add an age-appropriate privacy process if the site is directed to children. Any material changes to data use should be reflected here before they take effect.</p>
      </>}

      {policy === "terms" && <>
        <h2>Seller and these terms</h2>
        <p>The seller identifies themself as “Razmik Danielyan — The Barber,” based in California, United States. The seller’s registered legal name, mailing address, and customer-support contact have not been provided. “Razmik Danielyan — The Barber” should not be treated as a verified registered business name.</p>
        <h2>Products and prices</h2>
        <p>Products are displayed only after the shop administrator publishes them. The seller is responsible for ensuring product names, descriptions, photos, and prices are accurate before publishing. Prices are displayed in US dollars. The seller states that shipping is included in listed item prices and worldwide shipping is offered, subject to carrier availability, destination restrictions, and applicable law. Delivery times vary by item and may be affected by holiday demand.</p>
        <p>This storefront does not currently calculate destination-specific sales taxes, import duties, or other regulatory charges. Worldwide orders should not be accepted until applicable charges and destination restrictions are configured and disclosed before purchase.</p>
        <h2>Orders and payment</h2>
        <p>Checkout is available only when the shop owner has configured a payment provider. Depending on setup and region, payment may be processed by Stripe or PayPal; available methods are shown during checkout. Order records and payment status are stored by this shop, while payment credentials are handled by the provider. The seller should not accept live orders until customer support, tax, shipping, privacy, and refund processes are in place.</p>
        <h2>Delivery, returns, and mandatory rights</h2>
        <p>Delivery estimates vary by item and seasonal demand. The seller’s stated return period is 14 days after receipt; personalized items are stated as non-returnable. These terms do not remove any mandatory consumer rights. Where local law gives you a longer period, requires a refund, or does not permit an exclusion, that law applies instead.</p>
        <h2>Contact and governing law</h2>
        <p>A customer-support email and postal address have not been supplied. Do not rely on this page as a functioning way to contact the seller. California law may apply to some disputes, subject to mandatory consumer protections and rules in the buyer’s location. Worldwide sales require destination-specific legal review; this draft does not choose or override those rules.</p>
      </>}

      {policy === "cookies" && <>
        <h2>What this site stores</h2>
        <p>The shop uses browser local storage to remember your bag and cookie preferences. Customer account sessions use an HttpOnly cookie; customer account and order information is stored by the shop server. Bag and cookie preferences can be removed by clearing this site’s browser storage.</p>
        <p>Google Analytics and advertising tags are not active by default. If configured, optional analytics or advertising tags load only after you opt in to that category. Use the cookie settings control to accept, reject, or change optional preferences.</p>
        <h2>Third-party resources</h2>
        <p>Google Fonts and Unsplash images are loaded from their providers. These providers may use their own cookies or similar technologies; their practices are governed by their own notices and are not controlled by this shop.</p>
        <h2>Managing storage</h2>
        <p>You can change optional preferences using “Cookie settings” in the shop footer and clear local storage or cookies through your browser. Blocking all storage may prevent the bag from working.</p>
      </>}

      {policy === "refunds" && <>
        <h2>Return period</h2>
        <p>The seller’s stated policy is to request a return within 14 days after the item is received. Personalized items are stated as non-returnable only where applicable law permits that exclusion. Nothing here limits a mandatory right to cancel, return, repair, replace, or receive a refund under the law where you live.</p>
        <h2>How to request a return</h2>
        <p>A customer-support email and mailing address have not been supplied, so this site does not currently provide a working return-request channel. The seller must publish contact details and return instructions before accepting orders. Do not send an item to an address that has not been confirmed by the seller.</p>
        <h2>Refunds and return shipping</h2>
        <p>Approved refunds are issued to the original payment method, as stated by the seller. The seller has not specified who pays return shipping or how opened, damaged, or incorrect items are handled. These terms must be completed before the store accepts orders; applicable statutory rights still apply.</p>
        <h2>Shipping and delivery</h2>
        <p>The seller states that shipping is included in listed item prices and worldwide shipping is offered, subject to carrier availability, destination restrictions, and applicable law. Delivery times vary by item and holiday demand. Customs duties, local taxes, and lost or delayed parcel procedures have not been specified and require review before international sales.</p>
      </>}
    </article>
    <footer className="policy-footer"><a href="#privacy">Privacy</a><a href="#terms">Terms</a><a href="#cookies">Cookies</a><a href="#refunds">Refunds</a><button type="button" onClick={onCookieSettings}>Cookie settings</button><a href="#shop">Return to the shop</a></footer>
  </main>;
}

function CookieBanner({ onChoose, onCustomize }) {
  return <section className="cookie-banner" aria-label="Cookie choices">
    <div><b>Privacy choices</b><p>Optional analytics and advertising tags stay off unless you choose to allow them. Functional browser storage supports your bag and preferences. Read the <a href="#cookies">cookie policy</a>.</p></div>
    <div className="cookie-actions">
      <button type="button" onClick={() => onChoose({ analytics: false, advertising: false })}>Reject optional</button>
      <button type="button" onClick={onCustomize}>Customize</button>
      <button type="button" className="cookie-primary" onClick={() => onChoose({ analytics: true, advertising: true })}>Accept optional</button>
    </div>
  </section>;
}

function CookiePreferences({ initial, hasGlobalPrivacyControl, onClose, onSave }) {
  const dialogRef = useRef(null);
  const [analytics, setAnalytics] = useState(initial?.analytics === true);
  const [advertising, setAdvertising] = useState(initial?.advertising === true);
  useAccessibleDialog(dialogRef, onClose);

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialogRef} className="cookie-modal" role="dialog" aria-modal="true" aria-labelledby="cookie-settings-title" tabIndex="-1">
      <div className="modal-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> PRIVACY CHOICES</div><h2 id="cookie-settings-title">Cookie settings</h2></div><button className="icon-button" onClick={onClose} aria-label="Close cookie settings"><X size={20} /></button></div>
      <p className="modal-intro">Functional browser storage supports the shop’s basic features. Optional tags stay off unless enabled here and configured by the seller.</p>
      <label className="consent-option"><span><b>Analytics</b><small>Allow Google Analytics when configured.</small></span><input type="checkbox" checked={analytics} onChange={(event) => setAnalytics(event.target.checked)} /></label>
      <label className="consent-option"><span><b>Advertising</b><small>{hasGlobalPrivacyControl ? "Your browser privacy signal keeps advertising tags off." : "Allow Google advertising tags when configured."}</small></span><input type="checkbox" checked={hasGlobalPrivacyControl ? false : advertising} disabled={hasGlobalPrivacyControl} onChange={(event) => setAdvertising(event.target.checked)} /></label>
      <button className="publish-button" type="button" onClick={() => onSave({ analytics, advertising })}>Save my choices</button>
      <button className="continue-shopping" type="button" onClick={() => onSave({ analytics: false, advertising: false })}>Reject optional tags</button>
    </section>
  </div>;
}

function AddProductModal({ product, onClose, onSave, onDelete }) {
  const fileInput = useRef(null);
  const [images, setImages] = useState(() => product?.images?.length ? product.images : product?.image ? [product.image] : []);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(() => ({
    name: product?.name || "",
    category: product?.category || categories[1],
    price: product?.price ?? "",
    description: product?.description || "",
  }));

  async function handleImages(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    if (images.length + files.length > 5) {
      setError("You can add up to 5 photos per item.");
      return;
    }
    try {
      const newImages = await Promise.all(files.map(prepareProductImage));
      setImages((current) => [...current, ...newImages]);
      setError("");
    } catch (imageError) {
      setError(imageError.message);
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (!images.length) {
      setError("Add at least one product photo before publishing.");
      return;
    }
    const price = Number(form.price);
    if (!Number.isFinite(price) || price <= 0) {
      setError("Enter a price greater than $0.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave({ ...(product ? { id: product.id } : {}), ...form, price, image: images[0], images });
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  }

  async function deleteCurrentProduct() {
    if (!product || !window.confirm(`Delete "${product.name}" permanently?`)) return;
    setSaving(true);
    setError("");
    try {
      await onDelete(product);
    } catch (deleteError) {
      setError(deleteError.message);
    } finally {
      setSaving(false);
    }
  }

  const dialogRef = useRef(null);
  useAccessibleDialog(dialogRef, onClose);

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialogRef} className="add-modal" role="dialog" aria-modal="true" aria-labelledby="add-title" tabIndex="-1">
      <div className="modal-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> SHOP CONTROL</div><h2 id="add-title">{product ? "Edit" : "Add a"} <em>product.</em></h2></div><button className="icon-button" onClick={onClose} aria-label="Close product form"><X size={20} /></button></div>
      <p className="modal-intro">Product changes are saved to the shop server. New products remain drafts until you publish them.</p>
      <form onSubmit={submit}>
        <input ref={fileInput} type="file" accept="image/*" multiple className="visually-hidden" aria-label="Choose product photos" tabIndex="-1" onChange={handleImages} />
        <div className="photo-upload-row">
          {images.map((image, index) => <div className="photo-preview" key={`${image.slice(0, 40)}-${index}`}><img src={image} alt={`Product photo ${index + 1}`} /><button type="button" aria-label={`Remove product photo ${index + 1}`} onClick={() => setImages((current) => current.filter((_, photoIndex) => photoIndex !== index))}><X size={13} /></button>{index === 0 && <span>MAIN</span>}</div>)}
          {images.length < 5 && <button type="button" className="image-upload" onClick={() => fileInput.current?.click()}><span className="upload-icon"><Plus size={20} /></span><b>{images.length ? "Add more photos" : "Choose product photos"}</b><span>{images.length}/5 · first photo is the cover</span></button>}
        </div>
        <label className="form-label">Product name<input required maxLength={70} value={form.name} placeholder="Enter product name" onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
        <div className="form-row">
          <label className="form-label">Price <span className="input-prefix"><span>$</span><input required type="number" min="0.01" step="0.01" value={form.price} placeholder="0.00" onChange={(event) => setForm({ ...form, price: event.target.value })} /></span></label>
          <label className="form-label">Category<select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>{categories.slice(1).map((category) => <option key={category}>{category}</option>)}</select></label>
        </div>
        <label className="form-label">A little about it<textarea required maxLength={220} rows="3" value={form.description} placeholder="What makes this one worth having?" onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="publish-button" type="submit" disabled={saving}>{saving ? "Saving…" : product ? "Save changes" : "Save as draft"} <ArrowRight size={17} /></button>
        {product && <button className="admin-danger-button product-delete-button" type="button" disabled={saving} onClick={deleteCurrentProduct}><Trash2 size={14} /> Delete product</button>}
      </form>
      <p className="local-note">Up to 5 photos. Saving does not publish the product to the storefront.</p>
    </section>
  </div>;
}

async function prepareProductImage(file) {
  if (!file.type.startsWith("image/")) throw new Error("Choose image files to continue.");
  if (file.size > 8 * 1024 * 1024) throw new Error("Each photo must be under 8MB.");
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Your browser couldn't prepare this photo.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.8));
    if (!blob || blob.type !== "image/webp") throw new Error("Your browser couldn't prepare this photo as WebP. Try a different browser or image.");
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("We couldn't read that photo."));
      reader.onerror = () => reject(new Error("We couldn't read that photo."));
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Your browser")) throw error;
    throw new Error("We couldn't open that photo. Try a different image file.");
  }
}

function ProductDetailModal({ product, onClose, onAdd }) {
  const photos = product.images?.length ? product.images : [product.image];
  const [activePhoto, setActivePhoto] = useState(0);
  const dialogRef = useRef(null);
  useAccessibleDialog(dialogRef, onClose);

  function movePhoto(direction) {
    setActivePhoto((current) => (current + direction + photos.length) % photos.length);
  }

  return <div className="modal-backdrop product-detail-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialogRef} className="product-detail-modal" role="dialog" aria-modal="true" aria-labelledby="product-detail-title" tabIndex="-1">
      <button className="icon-button product-detail-close" onClick={onClose} aria-label="Close product details"><X size={20} /></button>
      <div className="detail-gallery">
        <div className="detail-main-photo">
          <img src={photos[activePhoto]} alt={`Product photo for ${product.name}, image ${activePhoto + 1}`} />
          {photos.length > 1 && <><button className="gallery-arrow gallery-previous" aria-label="Previous photo" onClick={() => movePhoto(-1)}><ArrowLeft size={17} /></button><button className="gallery-arrow gallery-next" aria-label="Next photo" onClick={() => movePhoto(1)}><ArrowRight size={17} /></button><span className="gallery-count">{String(activePhoto + 1).padStart(2, "0")} / {String(photos.length).padStart(2, "0")}</span></>}
        </div>
        {photos.length > 1 && <div className="detail-thumbnails" aria-label="Product photos">{photos.map((photo, index) => <button key={`${photo.slice(0, 40)}-${index}`} className={index === activePhoto ? "detail-thumbnail active" : "detail-thumbnail"} onClick={() => setActivePhoto(index)} aria-label={`Show photo ${index + 1}`} aria-pressed={index === activePhoto}><img src={photo} alt="" /></button>)}</div>}
      </div>
      <div className="detail-copy">
        <div className="eyebrow"><span className="eyebrow-line" /> {product.category.toUpperCase()}</div>
        <h2 id="product-detail-title">{product.name}</h2>
        {product.description && <p>{product.description}</p>}
        <div className="detail-price">{money(product.price)}</div>
        <button className="publish-button" onClick={onAdd}>Add to bag <Plus size={16} /></button>
        <div className="detail-shipping"><Check size={15} /> Shipping included in listed item price</div>
      </div>
    </section>
  </div>;
}

function CartDrawer({ cart, subtotal, onClose, onChangeQuantity, onRemove }) {
  const dialogRef = useRef(null);
  const csrfToken = useRef("");
  const [customerSession, setCustomerSession] = useState(null);
  const [paymentOptions, setPaymentOptions] = useState(null);
  const [shipping, setShipping] = useState({ name: "", address1: "", address2: "", city: "", region: "", postalCode: "", country: "" });
  const [checkoutError, setCheckoutError] = useState("");
  const [checkoutBusy, setCheckoutBusy] = useState("");
  useAccessibleDialog(dialogRef, onClose);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/customer/session").then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not check customer sign-in.");
        return result;
      }),
      fetch("/api/payments/config").then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not check checkout availability.");
        return result;
      }),
    ]).then(([session, options]) => {
      if (!active) return;
      csrfToken.current = session.csrfToken;
      setCustomerSession(session);
      setPaymentOptions(options);
    }).catch((error) => {
      console.error("Could not prepare checkout.", error);
      if (active) setCheckoutError(error.message);
    });
    return () => { active = false; };
  }, []);

  async function startCheckout(provider) {
    setCheckoutBusy(provider);
    setCheckoutError("");
    try {
      const response = await fetch(`/api/customer/checkout/${provider}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Customer-CSRF": csrfToken.current },
        body: JSON.stringify({
          items: cart.map((item) => ({ productId: item.id, quantity: item.quantity })),
          shipping,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Checkout could not be started.");
      window.location.assign(result.url);
    } catch (error) {
      console.error(`${provider} checkout could not be started.`, error);
      setCheckoutError(error.message);
      setCheckoutBusy("");
    }
  }

  return <div className="drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <aside ref={dialogRef} className="cart-drawer" role="dialog" aria-modal="true" aria-labelledby="cart-title" tabIndex="-1">
      <div className="cart-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> THE GOOD STUFF</div><h2 id="cart-title">Your bag <span>({cart.reduce((sum, item) => sum + item.quantity, 0)})</span></h2></div><button className="icon-button" onClick={onClose} aria-label="Close bag"><X size={20} /></button></div>
      {cart.length ? <>
        <div className="cart-items">{cart.map((item) => <div className="cart-item" key={item.id}>
          <img src={item.image} alt={item.name} />
          <div className="cart-item-info"><span>{item.category}</span><h3>{item.name}</h3><b>{money(item.price)}</b><div className="quantity-control"><button aria-label={`Remove one ${item.name}`} onClick={() => onChangeQuantity(item.id, -1)}><Minus size={13} /></button><span>{item.quantity}</span><button aria-label={`Add one ${item.name}`} onClick={() => onChangeQuantity(item.id, 1)}><Plus size={13} /></button><button className="remove-item" aria-label={`Remove ${item.name}`} onClick={() => onRemove(item.id)}><Trash2 size={14} /></button></div></div>
        </div>)}</div>
        <div className="cart-bottom">
          <div className="subtotal-row"><span>Item subtotal</span><b>{money(subtotal)}</b></div><p className="tax-note">Shipping is included in listed item prices. This storefront does not calculate destination taxes or duties.</p>
          {customerSession?.authenticated && customerSession.verified && paymentOptions && (paymentOptions.stripe || paymentOptions.paypal) ? <>
            <div className="checkout-address">
              <b>Shipping address</b>
              <label className="form-label">Full name<input autoComplete="name" required value={shipping.name} onChange={(event) => setShipping((value) => ({ ...value, name: event.target.value }))} /></label>
              <label className="form-label">Address<input autoComplete="address-line1" required value={shipping.address1} onChange={(event) => setShipping((value) => ({ ...value, address1: event.target.value }))} /></label>
              <label className="form-label">Apartment, suite, etc. (optional)<input autoComplete="address-line2" value={shipping.address2} onChange={(event) => setShipping((value) => ({ ...value, address2: event.target.value }))} /></label>
              <div className="form-row">
                <label className="form-label">City<input autoComplete="address-level2" required value={shipping.city} onChange={(event) => setShipping((value) => ({ ...value, city: event.target.value }))} /></label>
                <label className="form-label">State / region<input autoComplete="address-level1" value={shipping.region} onChange={(event) => setShipping((value) => ({ ...value, region: event.target.value }))} /></label>
              </div>
              <div className="form-row">
                <label className="form-label">Postal code<input autoComplete="postal-code" required value={shipping.postalCode} onChange={(event) => setShipping((value) => ({ ...value, postalCode: event.target.value }))} /></label>
                <label className="form-label">Country code<input autoComplete="country" required minLength={2} maxLength={2} placeholder="US" value={shipping.country} onChange={(event) => setShipping((value) => ({ ...value, country: event.target.value.toUpperCase() }))} /><small className="country-code-help">Two-letter code, such as US, GB, or AM.</small></label>
              </div>
            </div>
            {checkoutError && <div className="admin-error" role="alert">{checkoutError}</div>}
            {paymentOptions.stripe && <button className="publish-button checkout-provider-button" disabled={Boolean(checkoutBusy)} onClick={() => startCheckout("stripe")}>{checkoutBusy === "stripe" ? "Connecting to Stripe…" : "Pay securely with card"} <ArrowRight size={15} /></button>}
            {paymentOptions.paypal && <button className="checkout-paypal-button" disabled={Boolean(checkoutBusy)} onClick={() => startCheckout("paypal")}>{checkoutBusy === "paypal" ? "Connecting to PayPal…" : "Continue with PayPal"} <ArrowRight size={15} /></button>}
          </> : customerSession?.authenticated && !customerSession.verified ? <div className="checkout-disabled" role="status"><b>Verify your email to check out</b><span>Visit your customer account and follow the verification link we emailed you.</span><a href="/account">Open customer account <ArrowRight size={13} /></a></div>
            : customerSession?.authenticated && paymentOptions ? <div className="checkout-disabled" role="status"><b>Checkout is being set up</b><span>Online payment is not configured yet. The shop owner must connect Stripe or PayPal.</span></div>
              : customerSession && !customerSession.authenticated ? <div className="checkout-disabled" role="status"><b>Sign in to check out</b><span>Create a customer account or sign in before placing an order.</span><a href="/account?return=checkout">Customer sign in <ArrowRight size={13} /></a></div>
                : <div className="checkout-disabled" role="status"><b>Checking checkout availability</b><span>{checkoutError || "Loading your account and payment options…"}</span></div>}
          <button className="continue-shopping" onClick={onClose}><ArrowLeft size={15} /> Close bag and return to shop</button>
        </div>
      </> : <div className="empty-cart"><span className="empty-bag-icon"><ShoppingBag size={24} /></span><h3>A little room for the good stuff.</h3><p>Your bag's empty for now. Let's find something you'll love.</p><button className="publish-button" onClick={onClose}>Explore the shop <ArrowRight size={16} /></button></div>}
    </aside>
  </div>;
}

export default App;
