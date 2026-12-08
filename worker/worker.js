// Cloudflare Worker: rate-limited, PAT-holding front door to the GitHub Action.
//
// Endpoints:
//   GET  /health              → { ok: true }
//   GET  /latest              → proxy of the gh-pages snapshot (api/latest.json)
//   POST /dispatch            → queue a benchmark; returns 202 and a poll hint
//
// Deploy:
//   wrangler kv:namespace create RATE      # paste id into wrangler.toml
//   wrangler secret put GH_PAT             # fine-grained PAT: Actions=write only
//   wrangler deploy

const MAX_SERVERS = 50;
const MAX_PROBES = 20;
const MAX_TIMEOUT = 5.0;
const RATE_WINDOW_MS = 5 * 60 * 1000; // 1 dispatch / 5 min / IP

async function rateLimitKey(ip) {
  // KV never contains a plain client IP; the digest expires after 10 minutes.
  const bytes = new TextEncoder().encode(ip);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `rl:${hex}`;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

function json(status, body, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "content-type": "application/json", ...extra },
  });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

    if (url.pathname === "/" || url.pathname === "/health") {
      return json(200, { ok: true, service: "chronos-bench-api", version: 1 });
    }

    if (url.pathname === "/latest" && req.method === "GET") {
      const target = `https://${env.GH_OWNER}.github.io/${env.GH_REPO}/api/latest.json`;
      const r = await fetch(target, { cf: { cacheTtl: 0 } });
      return new Response(r.body, {
        status: r.status,
        headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store" },
      });
    }

    if (url.pathname === "/dispatch" && req.method === "POST") {
      let body;
      try {
        body = await req.json();
      } catch {
        return json(400, { error: "invalid JSON body" });
      }

      // Validate hosts.
      const servers = String(body.servers || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (servers.length > MAX_SERVERS) {
        return json(400, { error: `at most ${MAX_SERVERS} servers` });
      }
      const hostRe = /^[A-Za-z0-9._:\-]+$/;
      for (const h of servers) {
        if (h.length > 253 || !hostRe.test(h)) {
          return json(400, { error: `invalid hostname: ${h}` });
        }
      }

      const probes = Number.parseInt(body.probes ?? 3, 10);
      const timeout = Number.parseFloat(body.timeout ?? 1.5);
      const limit = Number.parseInt(body.limit ?? 50, 10);
      if (!(probes >= 1 && probes <= MAX_PROBES)) {
        return json(400, { error: "probes out of range" });
      }
      if (!(timeout >= 0.1 && timeout <= MAX_TIMEOUT)) {
        return json(400, { error: "timeout out of range" });
      }
      if (!(limit >= 1 && limit <= MAX_SERVERS)) {
        return json(400, { error: "limit out of range" });
      }

      // Per-IP rate limit via KV.
      const ip = req.headers.get("cf-connecting-ip") || "unknown";
      const key = await rateLimitKey(ip);
      const last = await env.RATE.get(key);
      if (last && Date.now() - Number(last) < RATE_WINDOW_MS) {
        const retry = Math.ceil(
          (RATE_WINDOW_MS - (Date.now() - Number(last))) / 1000,
        );
        return json(429, { error: "rate limited", retry_after_s: retry }, {
          "retry-after": String(retry),
        });
      }
      await env.RATE.put(key, String(Date.now()), { expirationTtl: 600 });

      // Dispatch the Action.
      const resp = await fetch(
        `https://api.github.com/repos/${env.GH_OWNER}/${env.GH_REPO}/dispatches`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${env.GH_PAT}`,
            accept: "application/vnd.github+json",
            "content-type": "application/json",
            "user-agent": "chronos-bench-api/1.0",
          },
          body: JSON.stringify({
            event_type: "ntp-bench",
            client_payload: {
              servers: servers.join(","),
              probes: String(probes),
              timeout: String(timeout),
              limit: String(limit),
            },
          }),
        },
      );
      if (!resp.ok) {
        const detail = (await resp.text()).slice(0, 300);
        return json(502, {
          error: "dispatch failed",
          upstream_status: resp.status,
          detail,
        });
      }
      return json(202, {
        queued: true,
        poll: "/latest",
        note: "Result appears at /latest once the run completes (~30–60 s).",
      });
    }

    return json(404, { error: "not found" });
  },
};
