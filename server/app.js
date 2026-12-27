import express from "express";
import cors from "cors";
import { securityHeaders, allowedOrigin, rateLimit } from "./middleware/security.js";
import path from "path";
import { fileURLToPath } from "url";
import { getDb, getDbDriver } from "./db/index.js";
import { getUploadsStats } from "./utils/uploadsDir.js";
import { authMiddleware } from "./middleware/auth.js";
import authRoutes from "./routes/auth.js";
import adminRoutes from "./routes/admin.js";
import apiRoutes from "./routes/api.js";
import publicRoutes from "./routes/public.js";
import productionRoutes from "./routes/production.js";
import elemanRoutes from "./routes/eleman.js";
import { startBusinessDayScheduler } from "./utils/businessDayScheduler.js";
import { notifyRequest } from "./utils/telegram.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.disable("x-powered-by");
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS || 0));

getDb();
startBusinessDayScheduler();

app.use(securityHeaders);
app.use(cors({ origin: allowedOrigin }));
app.use("/api/auth", rateLimit({ max: 50, windowMs: 15 * 60_000 }));
app.use("/api/public", rateLimit({ max: 600, windowMs: 60_000 }));
app.use(express.json({ limit: "5mb" }));
app.use((req, res, next) => {
  const sendJson = res.json.bind(res);
  res.json = (body) => {
    res.locals.telegramBody = body;
    return sendJson(body);
  };
  res.on("finish", () => {
    try {
      notifyRequest(req, res);
    } catch {
      /* bildiriş satışın özünü dayandırmasın */
    }
  });
  next();
});

app.get("/api/health", (_req, res) => {
  const uploads = getUploadsStats();
  res.json({
    ok: true,
    service: "ugurpos-api",
    mode: "fullstack",
    db: getDbDriver(),
    uploadsPersistent: uploads.persistent,
  });
});

app.use("/api/public", publicRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/admin", authMiddleware, adminRoutes);
app.use("/api/production", authMiddleware, productionRoutes);
app.use("/api/eleman", authMiddleware, elemanRoutes);
app.use("/api", authMiddleware, apiRoutes);

app.use("/api", (err, _req, res, _next) => {
  console.error("[API]", err);
  const status = [400, 413].includes(err.status) ? err.status : 500;
  res.status(status).json({ error: "Request could not be processed" });
});

export default app;
