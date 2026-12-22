// Index page + favicon test: the hosted web edition serves a branded root page and
// a favicon on BOTH postures (anonymous-first and sign-in-required), the page's
// auth line is driven by MCP_REQUIRE_AUTH, and the OAuth interstitial declares the
// icon. Regression half: /healthz, POST /mcp's 401 challenge and the OAuth routes
// are unchanged by the new routes.
// Run: node test/index-favicon.test.mjs

import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { startDeviceStartStub } from "./helpers/device-start-stub.mjs";

const ANON_PORT = 8840;
const AUTH_PORT = 8841;
const ANON_BASE = `http://localhost:${ANON_PORT}`;
const AUTH_BASE = `http://localhost:${AUTH_PORT}`;

let failures = 0;
// Hostnames of the absolute https links in a page (parsed, not substring-matched).
function hrefHosts(html) {
  const hosts = [];
  for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
    try {
      const u = new URL(href);
      if (u.protocol === "https:") hosts.push(u.hostname);
    } catch {
      /* relative link */
    }
  }
  return hosts;
}

function check(label, cond) {
  console.log(`${cond ? "ok  " : "FAIL"} ${label}`);
  if (!cond) failures++;
}

async function waitForHealth(base) {
  for (let i = 0; i < 40; i++) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) return true;
    } catch {}
    await sleep(100);
  }
  return false;
}

// The interstitial starts a sign-in; a loopback stub answers it.
const stubApi = await startDeviceStartStub();
const API_ENV = { CLOUDGRID_API_URL: stubApi.url, CLOUDGRID_PUBLIC_API_URL: stubApi.url, NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1" };

const anon = spawn("node", ["src/web.js"], {
  env: { ...process.env, ...API_ENV, PORT: String(ANON_PORT), MCP_PUBLIC_URL: ANON_BASE },
  stdio: ["ignore", "ignore", "inherit"],
});

const auth = spawn("node", ["src/web.js"], {
  env: { ...process.env, ...API_ENV, PORT: String(AUTH_PORT), MCP_PUBLIC_URL: AUTH_BASE, MCP_REQUIRE_AUTH: "1" },
  stdio: ["ignore", "ignore", "inherit"],
});

try {
  check("anon host healthy", await waitForHealth(ANON_BASE));
  check("auth host healthy", await waitForHealth(AUTH_BASE));

  // ── The index page, both postures ────────────────────────────────────────────
  for (const [name, base] of [["anon", ANON_BASE], ["auth", AUTH_BASE]]) {
    const r = await fetch(`${base}/`);
    const html = await r.text();
    check(`${name} GET / → 200`, r.status === 200);
    check(`${name} GET / → text/html`, (r.headers.get("content-type") || "").includes("text/html"));
    check(`${name} / has a title`, /<title>[^<]+<\/title>/.test(html));
    check(`${name} / declares a PNG icon`, /<link rel="icon" type="image\/png" href="\/favicon\.png">/.test(html));
    check(`${name} / shows the MCP URL to paste`, html.includes(`${base}/mcp`));
    check(`${name} / links the docs`, hrefHosts(html).some((h) => h === "docs.cloudgrid.io"));
    check(`${name} / carries og:title`, /<meta property="og:title"/.test(html));
    check(`${name} / carries og:description`, /<meta property="og:description"/.test(html));
    check(`${name} / carries an absolute og:url`, html.includes(`<meta property="og:url" content="${base}/">`));
    check(`${name} / carries an absolute og:image`, html.includes(`content="${base}/favicon.png"`));
    check(`${name} / carries a twitter card`, /<meta name="twitter:card"/.test(html));
    // §23 voice: no exclamation marks in the copy. The doctype and any HTML
    // comments are markup, not copy, so they are stripped before the check —
    // everything that remains (body text plus the meta values an unfurl shows)
    // is read by a human.
    const copy = html.replace(/^<!doctype[^>]*>/i, "").replace(/<!--[\s\S]*?-->/g, "");
    check(`${name} / has no exclamation marks`, !copy.includes("!"));
    // Self-contained: no third-party origins (no analytics, no CDN fonts).
    check(`${name} / makes no external requests`, !/(src|href)="https?:\/\/(?!docs\.cloudgrid\.io)/.test(html));
  }

  // ── One posture on every host (#5783) ───────────────────────────────────────
  const anonHtml = await (await fetch(`${ANON_BASE}/`)).text();
  const authHtml = await (await fetch(`${AUTH_BASE}/`)).text();
  for (const [name, html] of [["anon", anonHtml], ["auth", authHtml]]) {
    check(`${name} / says browsing works without an account`, html.includes("works without an account"));
    check(`${name} / says the AI tool asks for sign-in`, html.includes("Your AI tool asks you to sign in to CloudGrid"));
    check(`${name} / does not name a sign-in tool`, !html.includes("grid_login"));
  }

  // ── The favicon, both postures ───────────────────────────────────────────────
  const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  for (const [name, base] of [["anon", ANON_BASE], ["auth", AUTH_BASE]]) {
    const png = await fetch(`${base}/favicon.png`);
    const pngBuf = Buffer.from(await png.arrayBuffer());
    check(`${name} /favicon.png → 200`, png.status === 200);
    check(`${name} /favicon.png → image/png`, (png.headers.get("content-type") || "").includes("image/png"));
    check(`${name} /favicon.png is real PNG bytes`, pngBuf.subarray(0, 4).equals(PNG_MAGIC));
    check(`${name} /favicon.png is non-empty`, pngBuf.length > 0);

    // Browsers request the legacy path unprompted when a document declares no
    // icon; it must answer with the same bytes rather than 404.
    const ico = await fetch(`${base}/favicon.ico`);
    const icoBuf = Buffer.from(await ico.arrayBuffer());
    check(`${name} /favicon.ico → 200`, ico.status === 200);
    check(`${name} /favicon.ico serves the same bytes`, icoBuf.equals(pngBuf));
  }

  // ── The OAuth interstitial declares the icon (auth host only) ────────────────
  // Register a client, then drive /oauth/authorize the way a real client does.
  const reg = await fetch(`${AUTH_BASE}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ redirect_uris: ["http://localhost:9/cb"] }),
  });
  const client = await reg.json();
  const q = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: "http://localhost:9/cb",
    response_type: "code",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    state: "xyz",
  });
  const inter = await fetch(`${AUTH_BASE}/oauth/authorize?${q}`);
  const interHtml = await inter.text();
  check("interstitial renders", inter.status === 200 && interHtml.includes("Connect an app to Cloudgrid"));
  check(
    "interstitial declares the PNG icon",
    /<link rel="icon" type="image\/png" href="\/favicon\.png">/.test(interHtml),
  );

  // ── Regression: the new routes changed nothing else ──────────────────────────
  for (const [name, base] of [["anon", ANON_BASE], ["auth", AUTH_BASE]]) {
    const h = await fetch(`${base}/healthz`);
    const body = await h.json();
    check(`${name} /healthz still 200 {ok,edition}`, h.status === 200 && body.ok === true && body.edition === "web");
  }

  // The 401 challenge on the auth host is what triggers a client's OAuth connect.
  const mcp401 = await fetch(`${AUTH_BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  });
  check("auth POST /mcp still 401", mcp401.status === 401);
  check("auth POST /mcp still challenges", (mcp401.headers.get("www-authenticate") || "").startsWith("Bearer"));

  // Every host serves OAuth discovery now (#5783).
  const disc = await fetch(`${ANON_BASE}/.well-known/oauth-authorization-server`);
  check("anon OAuth discovery 200", disc.status === 200);

  // Unknown paths still 404 — the index route must not become a catch-all.
  const missing = await fetch(`${ANON_BASE}/not-a-real-path`);
  check("unknown path still 404", missing.status === 404);
} finally {
  anon.kill();
  auth.kill();
  await stubApi.close();
}

console.log(failures === 0 ? "\nAll index/favicon checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
