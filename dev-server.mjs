import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import worker from "./src/worker.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const KV_FILE = path.join(__dirname, ".local-kv.json");
const PORT = Number(process.env.PORT || 8787);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function createLocalKV() {
  let store = {};
  try {
    if (fs.existsSync(KV_FILE)) store = JSON.parse(fs.readFileSync(KV_FILE, "utf8"));
  } catch {
    store = {};
  }
  const flush = () => fs.writeFileSync(KV_FILE, JSON.stringify(store, null, 2));
  return {
    async get(key) { return Object.hasOwn(store, key) ? store[key] : null; },
    async put(key, val) { store[key] = String(val); flush(); },
    async delete(key) { delete store[key]; flush(); },
  };
}

const ASSETS = {
  async fetch(request) {
    const reqPath = decodeURIComponent(new URL(request.url).pathname);
    const safeRel = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, "");
    let filePath = path.join(PUBLIC_DIR, safeRel === path.sep ? "index.html" : safeRel);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(PUBLIC_DIR, "index.html");
    }
    const ext = path.extname(filePath).toLowerCase();
    return new Response(fs.readFileSync(filePath), {
      status: 200,
      headers: {
        "content-type": MIME[ext] || "application/octet-stream",
        "cache-control": ext === ".jpg" || ext === ".png" ? "public, max-age=60" : "no-store",
      },
    });
  },
};

const env = { LEAKCHECK_KV: createLocalKV(), ASSETS, AI: undefined };

const server = http.createServer(async (req, res) => {
  try {
    const fullUrl = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const webReq = new Request(fullUrl.toString(), {
      method: req.method,
      headers: req.headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : (chunks.length ? Buffer.concat(chunks) : undefined),
    });
    const webRes = await worker.fetch(webReq, env);
    res.statusCode = webRes.status;
    webRes.headers.forEach((v, k) => res.setHeader(k, v));
    res.end(Buffer.from(await webRes.arrayBuffer()));
  } catch (err) {
    res.statusCode = 500;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: err?.message || "Server error" }));
  }
});

server.listen(PORT, "127.0.0.1", () => console.log(`LeakCheck local preview running at http://127.0.0.1:${PORT}`));