import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import express from "express";
import { createCustomerRouter, handleStripeWebhook } from "./customer.js";

const root = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(root, "..");
const databasePath = resolve(process.env.DATABASE_PATH || join(projectRoot, "data", "shop.sqlite"));
const uploadDirectory = resolve(process.env.UPLOAD_DIRECTORY || join(projectRoot, "data", "uploads"));
const distDirectory = join(projectRoot, "dist");
const adminPassword = process.env.ADMIN_PASSWORD || "";
const adminConfigured = Buffer.byteLength(adminPassword) >= 16;
const sessionLifetime = 8 * 60 * 60 * 1000;
const cookieName = "rd_shop_admin";
const categories = new Set(["Clippers & trimmers", "Shave & skin", "Care & styling", "Accessories"]);
const sessions = new Map();
const loginAttempts = new Map();

class ValidationError extends Error {}

mkdirSync(dirname(databasePath), { recursive: true });
mkdirSync(uploadDirectory, { recursive: true });

const database = new DatabaseSync(databasePath);
database.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    price REAL NOT NULL,
    description TEXT NOT NULL,
    image TEXT NOT NULL,
    images TEXT NOT NULL,
    published INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

const productColumns = database.prepare("PRAGMA table_info(products)").all();
if (!productColumns.some((column) => column.name === "position")) {
  database.exec("ALTER TABLE products ADD COLUMN position INTEGER NOT NULL DEFAULT 0");
  const existingIds = database.prepare("SELECT id FROM products ORDER BY updated_at DESC, id ASC").all();
  const setInitialPosition = database.prepare("UPDATE products SET position = ? WHERE id = ?");
  database.exec("BEGIN IMMEDIATE");
  try {
    existingIds.forEach((product, position) => setInitialPosition.run(position, product.id));
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

const selectAllProducts = database.prepare("SELECT * FROM products ORDER BY position ASC, updated_at DESC, id ASC");
const selectPublicProducts = database.prepare("SELECT * FROM products WHERE published = 1 ORDER BY position ASC, updated_at DESC, id ASC");
const selectProduct = database.prepare("SELECT * FROM products WHERE id = ?");
const selectNextPosition = database.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS position FROM products");
const selectProductOrder = database.prepare("SELECT id FROM products ORDER BY position ASC, updated_at DESC, id ASC");
const insertProduct = database.prepare(`
  INSERT INTO products (id, name, category, price, description, image, images, published, position, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const updateProduct = database.prepare(`
  UPDATE products SET name = ?, category = ?, price = ?, description = ?, image = ?, images = ?, updated_at = ?
  WHERE id = ?
`);
const updatePublished = database.prepare("UPDATE products SET published = ?, updated_at = ? WHERE id = ?");
const setProductPosition = database.prepare("UPDATE products SET position = ? WHERE id = ?");
const deleteProduct = database.prepare("DELETE FROM products WHERE id = ?");

function productFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    price: row.price,
    description: row.description,
    image: row.image,
    images: JSON.parse(row.images),
    published: Boolean(row.published),
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function hash(value) {
  return createHash("sha256").update(value).digest();
}

function constantTimeEqual(left, right) {
  return timingSafeEqual(hash(String(left)), hash(String(right)));
}

function readCookie(request, name) {
  const cookie = (request.headers.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return cookie ? cookie.slice(name.length + 1) : "";
}

function getSession(request) {
  const token = readCookie(request, cookieName);
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  return { token, ...session };
}

function requireAdmin(request, response, next) {
  const session = getSession(request);
  if (!session) return response.status(401).json({ error: "Sign in to manage products." });
  request.adminSession = session;
  response.set("Cache-Control", "no-store");
  next();
}

function requireCsrf(request, response, next) {
  const suppliedToken = request.get("x-admin-csrf") || "";
  if (!constantTimeEqual(suppliedToken, request.adminSession.csrfToken)) {
    return response.status(403).json({ error: "Your admin session expired. Sign in again." });
  }
  next();
}

function validateProduct(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ValidationError("Enter product details.");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const category = input.category;
  const price = Number(input.price);
  const images = Array.isArray(input.images) ? input.images : (input.image ? [input.image] : []);

  if (!name || name.length > 70) throw new ValidationError("Product name must be 1 to 70 characters.");
  if (!categories.has(category)) throw new ValidationError("Choose a valid product category.");
  if (!Number.isFinite(price) || price <= 0 || price > 1000000 || Number(price.toFixed(2)) !== price) {
    throw new ValidationError("Enter a price greater than $0 with up to two decimal places.");
  }
  if (!description || description.length > 220) throw new ValidationError("Description must be 1 to 220 characters.");
  if (images.length < 1 || images.length > 5) throw new ValidationError("Add between 1 and 5 product photos.");
  for (const image of images) {
    if (typeof image !== "string") throw new ValidationError("A product photo is invalid.");
    if (/^\/uploads\/[0-9a-f-]{36}\.webp$/i.test(image)) continue;
    const match = image.match(/^data:image\/webp;base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!match) throw new ValidationError("Product photos must be valid WebP images.");
    const bytes = Buffer.from(match[1], "base64");
    if (bytes.length > 4 * 1024 * 1024 || bytes.toString("base64") !== match[1]) {
      throw new ValidationError("Each product photo must be a valid WebP image under 4MB.");
    }
    if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP") {
      throw new ValidationError("A product photo is not a valid WebP image.");
    }
  }
  return { name, category, price, description, images };
}

async function persistImages(images) {
  const storedImages = [];
  const createdFiles = [];
  try {
    for (const image of images) {
      if (image.startsWith("/uploads/")) {
        storedImages.push(image);
        continue;
      }
      const contents = Buffer.from(image.slice("data:image/webp;base64,".length), "base64");
      const filename = `${randomUUID()}.webp`;
      writeFileSync(join(uploadDirectory, filename), contents, { flag: "wx" });
      createdFiles.push(join(uploadDirectory, filename));
      storedImages.push(`/uploads/${filename}`);
    }
    return { storedImages, createdFiles };
  } catch (error) {
    removeProductImages(createdFiles.map((filename) => `/uploads/${filename.slice(uploadDirectory.length + 1)}`));
    throw error;
  }
}

function removeProductImages(images) {
  for (const image of images) {
    const filename = typeof image === "string" && image.match(/^\/uploads\/([0-9a-f-]{36}\.webp)$/i)?.[1];
    if (!filename) continue;
    const path = join(uploadDirectory, filename);
    if (!existsSync(path)) continue;
    try {
      unlinkSync(path);
    } catch (error) {
      if (error.code !== "ENOENT") console.error(`Could not remove uploaded product image ${filename}.`, error);
    }
  }
}

function attemptsFor(ip) {
  const attempts = loginAttempts.get(ip);
  if (!attempts || attempts.resetAt <= Date.now()) return { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
  return attempts;
}

const app = express();
app.disable("x-powered-by");
if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);
app.use((request, response, next) => {
  response.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });
  next();
});
app.use(express.json({
  limit: "28mb",
  strict: true,
  verify(request, response, buffer) {
    if (request.originalUrl.startsWith("/api/webhooks/stripe")) request.rawBody = Buffer.from(buffer);
  },
}));
app.use("/uploads", express.static(uploadDirectory, { fallthrough: false, immutable: true, maxAge: "1y" }));

app.post("/api/webhooks/stripe", handleStripeWebhook(database));
app.use("/api", createCustomerRouter({ database }));

app.get("/api/health", (request, response) => {
  response.set("Cache-Control", "no-store");
  response.json({ status: "ok" });
});

app.get("/api/products", (request, response) => {
  response.set("Cache-Control", "no-store");
  response.json(selectPublicProducts.all().map(productFromRow));
});

app.get("/api/admin/session", (request, response) => {
  response.set("Cache-Control", "no-store");
  const session = getSession(request);
  response.json({
    configured: adminConfigured,
    authenticated: Boolean(session),
    csrfToken: session?.csrfToken || "",
  });
});

app.post("/api/admin/login", (request, response) => {
  response.set("Cache-Control", "no-store");
  if (!adminConfigured) {
    return response.status(503).json({ error: "Set ADMIN_PASSWORD in .env to a password at least 16 characters long, then restart the server." });
  }

  const ip = request.ip;
  const attempts = attemptsFor(ip);
  if (attempts.count >= 5) {
    loginAttempts.set(ip, attempts);
    return response.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes." });
  }

  if (typeof request.body?.password !== "string" || !constantTimeEqual(request.body.password, adminPassword)) {
    attempts.count += 1;
    loginAttempts.set(ip, attempts);
    return response.status(401).json({ error: "Password is incorrect." });
  }

  loginAttempts.delete(ip);
  const token = randomBytes(32).toString("hex");
  const csrfToken = randomBytes(32).toString("hex");
  sessions.set(token, { csrfToken, expiresAt: Date.now() + sessionLifetime });
  response.cookie(cookieName, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    maxAge: sessionLifetime,
    path: "/",
  });
  response.json({ authenticated: true, csrfToken });
});

app.post("/api/admin/logout", requireAdmin, requireCsrf, (request, response) => {
  sessions.delete(request.adminSession.token);
  response.clearCookie(cookieName, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
  });
  response.status(204).end();
});

app.get("/api/admin/products", requireAdmin, (request, response) => {
  response.json(selectAllProducts.all().map(productFromRow));
});

app.post("/api/admin/products", requireAdmin, requireCsrf, async (request, response) => {
  const input = validateProduct(request.body);
  const { storedImages, createdFiles } = await persistImages(input.images);
  try {
    const now = new Date().toISOString();
    const id = randomUUID();
    const position = selectNextPosition.get().position;
    insertProduct.run(id, input.name, input.category, input.price, input.description, storedImages[0], JSON.stringify(storedImages), 0, position, now, now);
    response.status(201).json(productFromRow(selectProduct.get(id)));
  } catch (error) {
    removeProductImages(createdFiles.map((filename) => `/uploads/${filename.slice(uploadDirectory.length + 1)}`));
    throw error;
  }
});

app.put("/api/admin/products/:id", requireAdmin, requireCsrf, async (request, response) => {
  const existing = selectProduct.get(request.params.id);
  if (!existing) return response.status(404).json({ error: "Product not found." });
  const input = validateProduct(request.body);
  const { storedImages, createdFiles } = await persistImages(input.images);
  let savedProduct;
  try {
    updateProduct.run(input.name, input.category, input.price, input.description, storedImages[0], JSON.stringify(storedImages), new Date().toISOString(), request.params.id);
    savedProduct = productFromRow(selectProduct.get(request.params.id));
  } catch (error) {
    removeProductImages(createdFiles.map((filename) => `/uploads/${filename.slice(uploadDirectory.length + 1)}`));
    throw error;
  }
  const keep = new Set(storedImages);
  removeProductImages(JSON.parse(existing.images).filter((image) => !keep.has(image)));
  response.json(savedProduct);
});

app.patch("/api/admin/products/:id", requireAdmin, requireCsrf, (request, response) => {
  if (typeof request.body?.published !== "boolean") {
    return response.status(400).json({ error: "Provide a published true/false value." });
  }
  const result = updatePublished.run(Number(request.body.published), new Date().toISOString(), request.params.id);
  if (!result.changes) return response.status(404).json({ error: "Product not found." });
  response.json(productFromRow(selectProduct.get(request.params.id)));
});

app.patch("/api/admin/products/:id/position", requireAdmin, requireCsrf, (request, response) => {
  const direction = request.body?.direction;
  if (direction !== "up" && direction !== "down") {
    return response.status(400).json({ error: "Choose whether to move the product up or down." });
  }

  const order = selectProductOrder.all();
  const currentIndex = order.findIndex((product) => product.id === request.params.id);
  if (currentIndex === -1) return response.status(404).json({ error: "Product not found." });
  const nextIndex = currentIndex + (direction === "up" ? -1 : 1);
  if (nextIndex < 0 || nextIndex >= order.length) return response.status(204).end();

  [order[currentIndex], order[nextIndex]] = [order[nextIndex], order[currentIndex]];
  database.exec("BEGIN IMMEDIATE");
  try {
    order.forEach((product, position) => setProductPosition.run(position, product.id));
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
  response.status(204).end();
});

app.delete("/api/admin/products/:id", requireAdmin, requireCsrf, (request, response) => {
  const existing = selectProduct.get(request.params.id);
  if (!existing) return response.status(404).json({ error: "Product not found." });
  deleteProduct.run(request.params.id);
  removeProductImages(JSON.parse(existing.images));
  response.status(204).end();
});

app.use((error, request, response, next) => {
  if (response.headersSent) return next(error);
  if (error instanceof ValidationError) return response.status(400).json({ error: error.message });
  if (error instanceof SyntaxError && "body" in error) {
    return response.status(400).json({ error: "Request body must be valid JSON." });
  }
  if (error?.status === 404) return response.status(404).json({ error: "Resource not found." });
  if (error?.type === "entity.too.large") {
    return response.status(413).json({ error: "Request is too large. Reduce the photo size and try again." });
  }
  console.error("Unhandled server error:", error);
  response.status(500).json({ error: "The server could not complete the request." });
});

app.use("/api", (request, response) => response.status(404).json({ error: "API route not found." }));

if (existsSync(distDirectory)) {
  app.use(express.static(distDirectory, { index: false }));
  app.get(/.*/, (request, response) => response.sendFile(join(distDirectory, "index.html")));
}

const port = Number(process.env.PORT || 3001);
app.listen(port, "0.0.0.0", () => {
  console.log(`Shop API listening on port ${port}${adminConfigured ? "" : " (admin locked: configure ADMIN_PASSWORD)"}`);
});
