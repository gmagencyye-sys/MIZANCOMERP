import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const DIST_DIR = resolve(__dirname, "..", "dist");
const INDEX_PATH = join(DIST_DIR, "index.html");

const PORT = (() => {
  const defaultAppPort = process.env["DEFAULT_APP_PORT"]?.trim();
  const nginxPort = process.env["NGINX_PORT"]?.trim();
  const envPort = process.env["PORT"]?.trim();
  const raw =
    defaultAppPort ||
    (nginxPort && envPort && nginxPort === envPort ? "3000" : envPort) ||
    "3000";
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid listening port resolved: ${raw}`);
  }
  return parsed;
})();

const HOST = process.env["HOST"]?.trim() || "0.0.0.0";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

if (!existsSync(INDEX_PATH)) {
  const { execFileSync } = await import("node:child_process");
  const webAppDir = resolve(__dirname, "..");
  if (!existsSync(join(webAppDir, "node_modules", ".bin", "vite"))) {
    execFileSync("npm", ["--prefix", webAppDir, "ci", "--include=dev"], { stdio: "inherit" });
  }
  execFileSync("npm", ["--prefix", webAppDir, "run", "build"], { stdio: "inherit" });
}

function sendFile(res, filePath, cacheControl, isHead) {
  const ext = extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const body = readFileSync(filePath);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(body.length),
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  res.end(isHead ? undefined : body);
}

const server = createServer((req, res) => {
  const method = (req.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "Method Not Allowed" }));
    return;
  }

  const rawUrl = req.url || "/";
  const reqPath = rawUrl.split("?")[0] || "/";

  if (reqPath === "/healthz" || reqPath === "/_health") {
    const body = Buffer.from(JSON.stringify({ ok: true, service: "mizan-web-app" }));
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(body.length),
      "Cache-Control": "no-store",
    });
    res.end(method === "HEAD" ? undefined : body);
    return;
  }

  let decodedPath = "/";
  try {
    decodedPath = decodeURIComponent(reqPath);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }

  const normalizedRel = decodedPath.replace(/^\/+/, "");
  const candidate = resolve(DIST_DIR, normalizedRel || "index.html");

  if (candidate !== DIST_DIR && !candidate.startsWith(DIST_DIR + sep)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  if (existsSync(candidate) && statSync(candidate).isFile()) {
    const isImmutableAsset = normalizedRel.startsWith("assets/");
    const cacheHeader = isImmutableAsset
      ? "public, max-age=31536000, immutable"
      : "no-cache, no-store, must-revalidate";
    sendFile(res, candidate, cacheHeader, method === "HEAD");
    return;
  }

  // Do not fall back to index.html for missing asset files or /api/* routes
  if (normalizedRel.startsWith("assets/") || normalizedRel.startsWith("api/") || extname(normalizedRel)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  sendFile(res, INDEX_PATH, "no-cache, no-store, must-revalidate", method === "HEAD");
});

server.listen(PORT, HOST, () => {
  console.log(`MIZAN Web static server listening on http://${HOST}:${PORT}`);
});

const shutdown = () => {
  server.closeAllConnections?.();
  server.close(() => process.exit(0));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
