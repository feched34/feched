import "dotenv/config";
import express, { type Request, Response, NextFunction } from "express";
import { registerRoutes } from "./routes";
import { setupVite, serveStatic, log } from "./vite";
import { isAllowedOrigin, securityHeaders } from "./security";

const app = express();
app.disable('x-powered-by');
// Render terminates TLS at one reverse proxy. Keep rate limits per client IP.
const trustedProxies = parseInt(process.env.TRUST_PROXY || (process.env.RENDER ? '1' : '0'));
if (trustedProxies > 0) app.set('trust proxy', trustedProxies);

app.use(securityHeaders());

// CORS middleware for production
app.use((req, res, next) => {
  const origin = req.headers.origin;

  res.vary('Origin');
  if (origin && isAllowedOrigin(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Access-Control-Allow-Credentials', 'true');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }

  if (req.method === 'OPTIONS') {
    res.sendStatus(200);
  } else {
    next();
  }
});

// Playlist kuyruÄŸu (200 ÅŸarkÄ±) varsayÄ±lan 100 KB sÄ±nÄ±rÄ±nÄ± aÅŸabilir.
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: false }));


app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;

      if (logLine.length > 80) {
        logLine = logLine.slice(0, 79) + "â€¦";
      }

      log(logLine);
    }
  });

  next();
});

(async () => {
  const server = await registerRoutes(app);

  app.use('/api', (_req, res) => {
    res.status(404).json({ message: 'API endpoint not found' });
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = err.status || err.statusCode || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
    console.error('Request failed:', err.message);
    res.status(status).json({ message: status >= 500 ? 'Internal Server Error' : err.message });
  });

  // Render'da port 10000 kullan, development'ta 5050
  const port = parseInt(process.env.PORT || '5050');
  server.listen(port, "0.0.0.0", () => {
    const address = server.address();
    log(`serving on port ${typeof address === 'object' && address ? address.port : port}`);
  });
})();
