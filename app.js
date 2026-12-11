// Import Deps
require("dotenv").config({ quiet: true });
const express = require("express");
const session = require("express-session");
const passport = require("passport");
const consolidate = require("consolidate");
const getUnixTimestamp = require("./helpers/getUnixTimestamp");
const bodyParser = require("body-parser");
const port = process.env.PORT || process.argv[3] || process.argv[2] || 8082;

const {
  SALLA_OAUTH_CLIENT_ID,
  SALLA_OAUTH_CLIENT_SECRET,
  SALLA_OAUTH_CLIENT_REDIRECT_URI,
  SALLA_WEBHOOK_SECRET,
  SALLA_DATABASE_ORM,
} = process.env;

// Import Salla APIs
const SallaAPIFactory = require("@salla.sa/passport-strategy");
const SallaDatabase = require("./database")(SALLA_DATABASE_ORM || "Sequelize");
const SallaWebhook = require("@salla.sa/webhooks-actions");

SallaWebhook.setSecret(SALLA_WEBHOOK_SECRET);

// Add Listeners
SallaWebhook.on("app.installed", (eventBody, userArgs) => {
  // handle app.installed event
});
SallaWebhook.on("app.store.authorize", (eventBody, userArgs) => {
  // handle app.store.authorize event
});
SallaWebhook.on("all", (eventBody, userArgs) => {
  // handle all events even those that are not authorized
});

// Initialize Salla API
const SallaAPI = new SallaAPIFactory({
  clientID: SALLA_OAUTH_CLIENT_ID,
  clientSecret: SALLA_OAUTH_CLIENT_SECRET,
  callbackURL: SALLA_OAUTH_CLIENT_REDIRECT_URI,
});

// Listener on auth success
SallaAPI.onAuth(async (accessToken, refreshToken, expires_in, data) => {
  try {
    await SallaDatabase.connect();

    const user_id = await SallaDatabase.saveUser({
      username: data.name,
      email: data.email,
      email_verified_at: getUnixTimestamp(),
      verified_at: getUnixTimestamp(),
      password: "",
      remember_token: "",
    });

    await SallaDatabase.saveOauth({
      merchant: data.merchant.id,
      access_token: accessToken,
      expires_in: expires_in,
      refresh_token: refreshToken,
      user_id,
    });
  } catch (err) {
    console.log("Error saving user/oauth: ", err);
  }
});

// Passport session setup.
passport.serializeUser(function (user, done) {
  done(null, user);
});

passport.deserializeUser(function (obj, done) {
  done(null, obj);
});

// Use the Salla Strategy within Passport.
passport.use(SallaAPI.getPassportStrategy());

var app = express();

// configure Express
app.set("views", __dirname + "/views");
app.set("view engine", "html");

// set the session secret
app.use(
  session({ secret: process.env.SESSION_SECRET || "keyboard cat", resave: true, saveUninitialized: true })
);

// Initialize Passport! Also use passport.session() middleware
app.use(passport.initialize());
app.use(passport.session());

// serve static files from public folder
app.use(express.static(__dirname + "/public"));

// set the render engine to nunjucks
app.engine("html", consolidate.nunjucks);
app.use(bodyParser.urlencoded({ extended: false }));

// parse application/json
app.use(bodyParser.json());

app.use((req, res, next) => SallaAPI.setExpressVerify(req, res, next));

// POST /webhook
app.post("/webhook", function (req, res) {
  try {
    SallaWebhook.checkActions(req.body, req.headers.authorization, {
      SallaDatabase,
    });
  } catch (err) {
    console.log("Webhook error: ", err);
  }
  // IMPORTANT: Salla needs a response, otherwise webhook validation fails
  res.sendStatus(200);
});

// GET /oauth/redirect
app.get(["/oauth/redirect", "/login"], passport.authenticate("salla"));

// GET /oauth/callback
app.get(
  "/oauth/callback",
  passport.authenticate("salla", { failureRedirect: "/login" }),
  function (req, res) {
    res.redirect("/");
  }
);

// GET /
app.get("/", async function (req, res) {
  let userDetails = {
    user: req.user,
    isLogin: req.user,
  };

  if (req.user) {
    try {
      const userFromDB = await SallaDatabase.retrieveUser(
        { email: req.user.email },
        true
      );

      const accessToken = userFromDB?.oauthId?.access_token;

      if (accessToken) {
        const userFromAPI = await SallaAPI.getResourceOwner(accessToken);
        // Merge user details with additional information from the API
        userDetails = { ...userDetails, ...userFromAPI };
      } else {
        console.log("No access token found for user:", req.user.email);
      }
    } catch (err) {
      console.log("Error loading user details: ", err);
    }
  }

  res.render("index.html", userDetails);
});

// GET /account
app.get("/account", ensureAuthenticated, function (req, res) {
  res.render("account.html", {
    user: req.user,
    isLogin: req.user,
  });
});

// GET /refreshToken
app.get("/refreshToken", ensureAuthenticated, function (req, res) {
  SallaAPI.requestNewAccessToken(SallaAPI.getRefreshToken())
    .then((token) => {
      res.render("token.html", {
        token,
        isLogin: req.user,
      });
    })
    .catch((err) => res.send(err));
});

// GET /orders
app.get("/orders", ensureAuthenticated, async function (req, res) {
  res.render("orders.html", {
    orders: await SallaAPI.getAllOrders(),
    isLogin: req.user,
  });
});

// GET /customers
app.get("/customers", ensureAuthenticated, async function (req, res) {
  res.render("customers.html", {
    customers: await SallaAPI.getAllCustomers(),
    isLogin: req.user,
  });
});

// ---------- Pairly ----------
async function getMerchantContext(req) {
  const user = await SallaDatabase.retrieveUser({ email: req.user.email }, true);
  const oauth = user?.oauthId;
  if (!oauth?.access_token) return null;
  return { merchant: oauth.merchant, token: oauth.access_token };
}

function validateBundle(body) {
  const main = String(body.main_product_id || "");
  const related = (Array.isArray(body.related_products) ? body.related_products : []).map(String);

  if (!main) return "Main product is required.";
  if (related.length < 2 || related.length > 4) return "Select 2 to 4 related products.";
  if (new Set(related).size !== related.length) return "Duplicate products are not allowed.";
  if (related.includes(main)) return "Main product cannot be in related products.";
  return null;
}

const refreshLocks = new Map();

async function refreshSallaToken(merchant) {
  if (refreshLocks.has(merchant)) return refreshLocks.get(merchant);

  const job = (async () => {
    const oauth = await SallaDatabase.getOauthByMerchant(merchant);
    if (!oauth || !oauth.refresh_token) return null;

    const r = await fetch("https://accounts.salla.sa/oauth2/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: oauth.refresh_token,
        client_id: SALLA_OAUTH_CLIENT_ID,
        client_secret: SALLA_OAUTH_CLIENT_SECRET,
      }),
    });
    const json = await r.json();
    if (!r.ok || !json.access_token) {
      console.log("Token refresh failed:", json);
      return null;
    }

    await SallaDatabase.updateOauthByMerchant(merchant, {
      access_token: json.access_token,
      refresh_token: json.refresh_token || oauth.refresh_token,
      expires_in: json.expires_in,
    });
    console.log("Token refreshed for merchant:", merchant);
    return json.access_token;
  })().finally(() => refreshLocks.delete(merchant));

  refreshLocks.set(merchant, job);
  return job;
}

// GET request to Salla API, refreshes the token automatically on 401
async function sallaGet(merchant, url) {
  const token = await SallaDatabase.getTokenByMerchant(merchant);
  const call = (t) =>
    fetch(url, { headers: { Authorization: `Bearer ${t}`, Accept: "application/json" } });

  let r = await call(token);
  if (r.status === 401) {
    const fresh = await refreshSallaToken(merchant);
    if (fresh) r = await call(fresh);
  }
  return r;
}

// GET /api/products?page=1&keyword=eyeliner  (store products from Salla)
app.get("/api/products", ensureAuthenticated, async (req, res) => {
  try {
    const ctx = await getMerchantContext(req);
    if (!ctx) return res.status(401).json({ error: "No access token" });

    const params = new URLSearchParams({ page: req.query.page || 1 });
    if (req.query.keyword) params.set("keyword", req.query.keyword);

    const r = await sallaGet(ctx.merchant, `https://api.salla.dev/admin/v2/products?${params}`);

    const json = await r.json();
    if (!r.ok) return res.status(r.status).json(json);

    res.json({
      products: (json.data || []).map((p) => ({
        id: String(p.id),
        name: p.name,
        price: p.price?.amount ?? p.price,
        image: p.main_image || p.image || null,
      })),
      pagination: json.pagination || null,
    });
  } catch (err) {
    console.log("Products error: ", err);
    res.status(500).json({ error: "Failed to load products" });
  }
});

// GET /api/bundles
app.get("/api/bundles", ensureAuthenticated, async (req, res) => {
  const ctx = await getMerchantContext(req);
  if (!ctx) return res.status(401).json({ error: "No access token" });
  res.json({ bundles: await SallaDatabase.getBundles(ctx.merchant) });
});

// POST /api/bundles  (create)
app.post("/api/bundles", ensureAuthenticated, async (req, res) => {
  const ctx = await getMerchantContext(req);
  if (!ctx) return res.status(401).json({ error: "No access token" });

  const error = validateBundle(req.body);
  if (error) return res.status(400).json({ error });

  const existing = await SallaDatabase.getBundleByProduct(ctx.merchant, req.body.main_product_id);
  if (existing) return res.status(409).json({ error: "A bundle already exists for this product." });

  const bundle = await SallaDatabase.saveBundle({
    merchant: ctx.merchant,
    main_product_id: String(req.body.main_product_id),
    related_products: req.body.related_products.map(String),
    is_active: req.body.is_active !== false,
  });
  res.status(201).json({ bundle });
});

// PUT /api/bundles/:id  (edit, order and enable/disable)
app.put("/api/bundles/:id", ensureAuthenticated, async (req, res) => {
  const ctx = await getMerchantContext(req);
  if (!ctx) return res.status(401).json({ error: "No access token" });

  const error = validateBundle(req.body);
  if (error) return res.status(400).json({ error });

  const bundle = await SallaDatabase.saveBundle({
    id: req.params.id,
    merchant: ctx.merchant,
    main_product_id: String(req.body.main_product_id),
    related_products: req.body.related_products.map(String),
    is_active: req.body.is_active !== false,
  });
  if (!bundle) return res.status(404).json({ error: "Bundle not found" });
  res.json({ bundle });
});

// PATCH /api/bundles/:id/toggle  (enable / disable)
app.patch("/api/bundles/:id/toggle", ensureAuthenticated, async (req, res) => {
  const ctx = await getMerchantContext(req);
  if (!ctx) return res.status(401).json({ error: "No access token" });
  const bundle = await SallaDatabase.toggleBundle(req.params.id, ctx.merchant);
  if (!bundle) return res.status(404).json({ error: "Bundle not found" });
  res.json({ bundle });
});

// DELETE /api/bundles/:id
app.delete("/api/bundles/:id", ensureAuthenticated, async (req, res) => {
  const ctx = await getMerchantContext(req);
  if (!ctx) return res.status(401).json({ error: "No access token" });
  await SallaDatabase.deleteBundle(req.params.id, ctx.merchant);
  res.json({ ok: true });
});

// PUBLIC: storefront widget endpoint (with 60s cache)
const storefrontCache = new Map();

  async function fetchStoreProduct(merchant, id) {
  const r = await sallaGet(merchant, `https://api.salla.dev/admin/v2/products/${id}`);

  if (!r.ok) return null;
  const p = (await r.json()).data;
  if (!p) return null;
  return {
    id: String(p.id),
    name: p.name,
    price: p.price?.amount ?? p.price,
    currency: p.price?.currency || "",
    image: p.main_image || p.images?.[0]?.url || null,
    url: p.urls?.customer || p.url || null,
  };
}

app.get("/api/storefront/:merchant/:productId", async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  const { merchant, productId } = req.params;
  const key = merchant + ":" + productId;

  try {
    const cached = storefrontCache.get(key);
    if (cached && Date.now() - cached.time < 60000) {
      return res.json({ products: cached.products });
    }

    const bundle = await SallaDatabase.getBundleByProduct(merchant, productId);
    if (!bundle) return res.json({ products: [] });

    const token = await SallaDatabase.getTokenByMerchant(merchant);
    if (!token) return res.json({ products: [] });

    const results = await Promise.all(
      bundle.related_products.map((id) => fetchStoreProduct(merchant, id))
    );
    const products = results.filter(Boolean); // keeps the saved order

    storefrontCache.set(key, { time: Date.now(), products });
    res.json({ products });
  } catch (err) {
    console.log("Storefront error: ", err);
    res.json({ products: [] });
  }
});

// GET /api/products/:id  (single product details)
app.get("/api/products/:id", ensureAuthenticated, async (req, res) => {
  try {
    const ctx = await getMerchantContext(req);
    if (!ctx) return res.status(401).json({ error: "No access token" });

    const r = await sallaGet(ctx.merchant, `https://api.salla.dev/admin/v2/products/${req.params.id}`);

    const json = await r.json();
    if (!r.ok) return res.status(r.status).json(json);

    const p = json.data;
    res.json({
      product: {
        id: String(p.id),
        name: p.name,
        price: p.price?.amount ?? p.price,
        image: p.main_image || p.image || null,
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to load product" });
  }
});

// Pairly dashboard pages
app.get("/bundles", ensureAuthenticated, async (req, res) => {
  try {
    const ctx = await getMerchantContext(req);
    if (ctx) {
      console.log("MERCHANT_ID:", ctx.merchant);
      const list = await SallaDatabase.getBundles(ctx.merchant);
      list.forEach((b) =>
        console.log("PRODUCT_ID:", b.main_product_id, "related:", b.related_products)
      );
    }
  } catch (e) {
    console.log("ID log error:", e);
  }
  res.render("bundles.html", { isLogin: req.user });
});

app.get("/bundles/new", ensureAuthenticated, (req, res) => {
  res.render("bundle-form.html", { isLogin: req.user, bundleId: "" });
});

app.get("/bundles/:id/edit", ensureAuthenticated, (req, res) => {
  res.render("bundle-form.html", { isLogin: req.user, bundleId: req.params.id });
});

// GET /logout
app.get("/logout", function (req, res, next) {
  SallaAPI.logout();
  req.logout(function (err) {
    if (err) {
      return next(err);
    }
    res.redirect("/");
  });
});

app.listen(port, () => {
  console.log(`🚀 Server is running on http://localhost:${port}`);
});

// Simple route middleware to ensure user is authenticated.
function ensureAuthenticated(req, res, next) {
  if (req.isAuthenticated()) {
    return next();
  }
  res.redirect("/login");
}