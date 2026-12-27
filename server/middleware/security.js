export function rateLimit({ max, windowMs }) {
  const buckets = new Map();
  let lastSweep = 0;
  return (req, res, next) => {
    const now = Date.now();
    if (now - lastSweep > windowMs) {
      for (const [key, value] of buckets) if (value.until <= now) buckets.delete(key);
      lastSweep = now;
    }
    const key = req.ip || req.socket.remoteAddress || "unknown";
    let bucket = buckets.get(key);
    if (!bucket || bucket.until <= now) {
      bucket = { count: 0, until: now + windowMs };
      if (buckets.size >= 20000) return res.status(429).json({ error: "Too many requests" });
      buckets.set(key, bucket);
    }
    if (++bucket.count > max) {
      res.setHeader("Retry-After", Math.ceil((bucket.until - now) / 1000));
      return res.status(429).json({ error: "Çox sayda sorğu. Bir az sonra yenidən yoxlayın." });
    }
    next();
  };
}

export function securityHeaders(req, res, next) {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(self)",
  });
  if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
  if (req.secure) res.set("Strict-Transport-Security", "max-age=31536000");
  next();
}

export function allowedOrigin(origin, callback) {
  const origins = (process.env.CORS_ALLOWED_ORIGINS || "").split(",").map(v => v.trim()).filter(Boolean);
  // Same-origin traffic does not need CORS; only opt-in cross-origin clients get headers.
  callback(null, !origin || origins.includes(origin));
}
