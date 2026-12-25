const MIME = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function withType(res, pathname) {
  const m = pathname.match(/(\.[a-z0-9]+)$/i);
  const type = m && MIME[m[1].toLowerCase()];
  if (!type || res.status !== 200) return res;
  const out = new Response(res.body, res);
  out.headers.set("Content-Type", type);
  return out;
}

const STATIC_HEADERS = {
  "/agent-manifest.json": { "Access-Control-Allow-Origin": "*" },
  "/seller_compliance_desk.network.json": { "Access-Control-Allow-Origin": "*" },
  "/links.json": { "Access-Control-Allow-Origin": "*" },
  "/agent-mcp.json": { "Access-Control-Allow-Origin": "*" },
  "/.well-known/nsdeploy.json": { "Access-Control-Allow-Origin": "*" },
  "/.well-known/nsdeploy-agent.json": { "Access-Control-Allow-Origin": "*" },
  "/runtime/sandbox-worker.js": { "Content-Security-Policy": "default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'" },
};

// Seller Compliance Desk: static assets plus a same-origin MCP proxy.
// The browser runtime sends Accept and MCP-Protocol-Version headers, which the upstream
// MCP servers' CORS preflight does not allow. The proxy forwards JSON-RPC on this origin,
// adds this site's internal-demo API key on the server, caches tool results, and
// rate-limits each client IP.

const UPSTREAM = {
  "sales-tax-nexus": { url: "https://sales-tax-nexus-api.simulatornfl.workers.dev/mcp", binding: "NEXUS", secret: "NEXUS_API_KEY", tools: ["list_states", "list_rules", "evaluate_nexus"] },
  "packaging-epr": { url: "https://packaging-epr-api.simulatornfl.workers.dev/mcp", binding: "EPR", secret: "EPR_API_KEY", tools: ["list_states", "list_programs", "check_applicability", "list_deadlines"] },
  "privacy-law": { url: "https://privacy-law-api.simulatornfl.workers.dev/mcp", binding: "PRIVACY", secret: "PRIVACY_API_KEY", tools: ["list_states", "list_laws", "check_applicability", "list_deadlines"] },
};

const ALLOWED_METHODS = new Set(["initialize", "notifications/initialized", "ping", "tools/list", "tools/call"]);
const CACHE_TTL_SECONDS = 6 * 3600;
const RATE_LIMIT_PER_MINUTE = 60;
const MAX_BODY_BYTES = 20000;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Mcp-Method, Mcp-Name, Last-Event-ID",
  "Access-Control-Expose-Headers": "MCP-Protocol-Version, X-Proxy-Cache",
  "Access-Control-Max-Age": "86400",
};

function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff", ...CORS, ...extra } });
}

function rpcError(id, code, message, status = 200, extra = {}) {
  return json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, status, extra);
}

function stable(value) {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + stable(value[k])).join(",") + "}";
  return JSON.stringify(value);
}

async function sha256Hex(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function rateLimited(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (env.IP_RATE_LIMIT) {
    try {
      const id = env.IP_RATE_LIMIT.idFromName(ip);
      const res = await env.IP_RATE_LIMIT.get(id).fetch("https://rate-limit/check");
      const data = await res.json();
      lastLimitDebug = "do count=" + data.count;
      return Boolean(data.limited);
    } catch (e) {
      lastLimitDebug = "do error: " + (e && e.message);
    }
  }
  if (env.RATE_LIMITER) {
    try {
      const { success } = await env.RATE_LIMITER.limit({ key: ip });
      if (!success) return true;
    } catch (e) {}
  }
  return false;
}

let lastLimitDebug = "";

export class IpRateLimit {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch() {
    const now = Date.now();
    let rec = (await this.ctx.storage.get("window")) || { start: now, count: 0 };
    if (now - rec.start >= 60000) rec = { start: now, count: 0 };
    rec.count += 1;
    await this.ctx.storage.put("window", rec);
    return Response.json({ limited: rec.count > RATE_LIMIT_PER_MINUTE, count: rec.count });
  }
}

async function handleProxy(request, env, ctx, name, reqId) {
  const up = UPSTREAM[name];
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "POST") return rpcError(null, -32000, "Method not allowed. Use POST.", 405);
  if (await rateLimited(request, env)) return rpcError(null, -32000, "Too many requests from this connection. Try again in a minute.", 429, { "Retry-After": "60" });
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return rpcError(null, -32600, "Request too large.", 413);
  let msg;
  try { msg = JSON.parse(text); } catch { return rpcError(null, -32700, "Parse error.", 400); }
  if (!msg || Array.isArray(msg) || typeof msg !== "object") return rpcError(null, -32600, "Batch requests are not supported.", 400);
  if (!ALLOWED_METHODS.has(msg.method)) return rpcError(msg.id, -32601, "Method not supported by this proxy.", 200);

  const key = env[up.secret];
  if (!key) return rpcError(msg.id, -32000, "The desk's data connection is not configured.", 503);

  let cacheKey = null;
  const cache = caches.default;
  if (msg.method === "tools/call") {
    const tool = msg.params && msg.params.name;
    if (!up.tools.includes(tool)) return rpcError(msg.id, -32602, "Unknown tool for this dataset.");
    const hash = await sha256Hex(name + "|" + tool + "|" + stable((msg.params && msg.params.arguments) || {}));
    cacheKey = new Request("https://mcp-cache.seller-compliance-desk.internal/" + hash);
    const cached = await cache.match(cacheKey);
    if (cached) {
      const body = await cached.text();
      return new Response(body, { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "X-Proxy-Cache": "HIT", ...CORS } });
    }
  }

  const headers = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
    "Authorization": "Bearer " + key,
  };
  const pv = request.headers.get("MCP-Protocol-Version");
  if (pv) headers["MCP-Protocol-Version"] = pv;
  const forward = { jsonrpc: "2.0", method: msg.method, params: msg.params || {} };
  if (msg.id !== undefined) forward.id = msg.id;
  let resp;
  try {
    resp = await env[up.binding].fetch(up.url, { method: "POST", headers, body: JSON.stringify(forward), redirect: "manual" });
  } catch (e) {
    return rpcError(msg.id, -32000, "The data service could not be reached.", 502);
  }
  const body = await resp.text();
  if (msg.method === "notifications/initialized" && (resp.status === 202 || body === "")) {
    return new Response(null, { status: 202, headers: CORS });
  }
  const outHeaders = { "Content-Type": resp.headers.get("Content-Type") || "application/json; charset=utf-8", ...CORS };
  const mpv = resp.headers.get("MCP-Protocol-Version");
  if (mpv) outHeaders["MCP-Protocol-Version"] = mpv;

  if (cacheKey && resp.status === 200) {
    let parsed = null;
    try {
      const t = body.trim();
      if (t.startsWith("{")) parsed = JSON.parse(t);
      else {
        const lines = t.split(/\r?\n/).filter((l) => l.startsWith("data:"));
        if (lines.length) parsed = JSON.parse(lines[lines.length - 1].slice(5).trim());
      }
    } catch { parsed = null; }
    if (parsed && parsed.result && !parsed.result.isError && !parsed.error) {
      // Store the result with the caller's id removed; it is rewritten on a hit below.
      const stored = JSON.stringify({ ...parsed, id: null });
      ctx.waitUntil(cache.put(cacheKey, new Response(stored, { headers: { "Cache-Control": "max-age=" + CACHE_TTL_SECONDS } })));
    }
  }
  if (cacheKey) outHeaders["X-Proxy-Cache"] = "MISS";
  return new Response(body, { status: resp.status, headers: outHeaders });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/mcp\/([a-z-]+)\/?$/);
    if (m && UPSTREAM[m[1]]) {
      const reqId = await request.clone().json().then((b) => (b && !Array.isArray(b) ? b.id ?? null : null)).catch(() => null);
      const res = await handleProxy(request, env, ctx, m[1], reqId);
      if (res.headers.get("X-Proxy-Cache") === "HIT") {
        // Put back the caller's request id.
        const id = reqId;
        const data = await res.json();
        data.id = id;
        return json(data, 200, { "X-Proxy-Cache": "HIT" });
      }
      return res;
    }
    if (url.pathname.startsWith("/mcp/")) return json({ error: "Unknown MCP route." }, 404);
    if (url.pathname === "/proxy-health") {
      return json({ ok: true, routes: Object.keys(UPSTREAM).map((k) => "/mcp/" + k), configured: Object.fromEntries(Object.entries(UPSTREAM).map(([k, v]) => [k, Boolean(env[v.secret])])) });
    }
    if (url.pathname === "/" || url.pathname === "") {
      const indexUrl = new URL("/index.html", url.origin);
      const idx = await env.ASSETS.fetch(new Request(indexUrl, request));
      return withType(idx, "/index.html");
    }
    const res = withType(await env.ASSETS.fetch(request), url.pathname);
    const extra = STATIC_HEADERS[url.pathname];
    if (!extra) return res;
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(extra)) out.headers.set(k, v);
    return out;
  },
};
