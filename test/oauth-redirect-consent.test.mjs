// OAuth redirect URI rules and the authorize consent step.
//
// Registration accepts only `https:` redirect URIs, or `http:` on a loopback
// address, and refuses everything else with RFC 7591 `invalid_redirect_uri`.
// /oauth/authorize re-checks the rule (so a client_id signed before the rule
// existed cannot be used with a URI that breaks it), and its consent page names
// the tool (from the redirect, never the client_name) before sign-in starts. Every
// OAuth HTML response refuses framing, and interpolated values are escaped.
//
// Boots the connected edition as a child process, the same harness the other
// OAuth tests use. The upstream is a loopback stub that only starts a sign-in.

import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { TEST_SIGNING_SEED } from "./helpers/mcp-tokens.mjs";
import { startDeviceStartStub } from "./helpers/device-start-stub.mjs";

const SECRET = "test-oauth-hmac-secret-redirect-consent-00000";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const CURSOR_CALLBACK = "cursor://anysphere.cursor-retrieval/oauth/user-cloudgrid/callback";

const b64url = (b) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function listen(server, p = 0) {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(p, "127.0.0.1", resolve); });
  return server.address().port;
}

const stubApi = await startDeviceStartStub();
after(() => stubApi.close());

async function startWeb() {
  const reservation = createServer();
  const port = await listen(reservation);
  await new Promise((r) => reservation.close(r));
  const baseUrl = `http://127.0.0.1:${port}`;
  let stderr = "";
  const child = spawn(process.execPath, ["src/web.js"], {
    env: {
      PORT: String(port),
      MCP_PUBLIC_URL: baseUrl,
      MCP_REQUIRE_AUTH: "1",
      MCP_OAUTH_HMAC_SECRET: SECRET,
      MCP_TOKEN_SIGNING_KEYS: TEST_SIGNING_SEED,
      CLOUDGRID_API_URL: stubApi.url,
      CLOUDGRID_PUBLIC_API_URL: stubApi.url,
      MCP_TRUSTED_SERVER_SECRET: "",
      NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1",
      HTTPS_PROXY: "", HTTP_PROXY: "", https_proxy: "", http_proxy: "",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (c) => { stderr += c; });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`web exited: ${stderr}`);
    try { if ((await fetch(`${baseUrl}/healthz`)).ok) break; } catch { /* starting */ }
    await sleep(50);
  }
  return { child, baseUrl };
}

const web = await startWeb();
after(() => { web.child.kill("SIGTERM"); });

async function register(body) {
  const res = await fetch(`${web.baseUrl}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token_endpoint_auth_method: "none", ...body }),
  });
  return { status: res.status, body: await res.json() };
}

function authorizeUrl(client_id, redirect_uri) {
  const challenge = b64url(createHash("sha256").update(b64url(randomBytes(32))).digest());
  return (
    `${web.baseUrl}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}` +
    `&redirect_uri=${encodeURIComponent(redirect_uri)}&code_challenge=${challenge}` +
    `&code_challenge_method=S256&state=st-1`
  );
}

async function authorize(client_id, redirect_uri) {
  const res = await fetch(authorizeUrl(client_id, redirect_uri), { redirect: "manual" });
  return { res, text: await res.text() };
}

// Mint a client_id directly under the test secret, bypassing registration —
// stands in for one signed before the redirect rules existed.
function legacyClientId(uris) {
  const payload = b64url(Buffer.from(JSON.stringify([...uris].sort()), "utf8"));
  const input = `cg1.${payload}`;
  return `${input}.${b64url(createHmac("sha256", SECRET).update(input).digest())}`;
}

const REFUSED = [
  ["javascript: scheme", "javascript:alert(1)"],
  ["data: scheme", "data:text/html,hello"],
  ["custom scheme", "myapp://oauth/callback"],
  ["http to a non-loopback host", "http://example.com/callback"],
  ["https with a fragment", "https://claude.ai/api/mcp/auth_callback#frag"],
  ["credentials in the URI", "https://claude.ai@example.com/callback"],
  ["relative URI", "/callback"],
  ["file: scheme", "file:///tmp/callback"],
  ["unlisted desktop scheme", "windsurf://codeium.windsurf/oauth/callback"],
  ["cursor: without a host (opaque)", "cursor:callback"],
  ["cursor: with an empty host", "cursor:///oauth/callback"],
  ["cursor: with a fragment", `${CURSOR_CALLBACK}#frag`],
  ["cursor: with credentials", "cursor://user:pw@anysphere.cursor-retrieval/oauth/cb"],
  ["scheme that only starts with cursor", "cursorx://anysphere.cursor-retrieval/oauth/cb"],
];

for (const [label, uri] of REFUSED) {
  test(`register refuses a redirect URI: ${label}`, async () => {
    const { status, body } = await register({ redirect_uris: [uri] });
    assert.equal(status, 400);
    assert.equal(body.error, "invalid_redirect_uri");
    assert.ok(body.error_description, "names the reason");
    assert.equal(body.client_id, undefined, "no client_id is issued");
  });
}

test("register refuses the whole set when one URI breaks the rules", async () => {
  const { status, body } = await register({ redirect_uris: [CLAUDE_CALLBACK, "javascript:alert(1)"] });
  assert.equal(status, 400);
  assert.equal(body.error, "invalid_redirect_uri");
});

const ACCEPTED = [
  ["Claude callback (claude.ai)", CLAUDE_CALLBACK],
  ["Claude callback (claude.com)", "https://claude.com/api/mcp/auth_callback"],
  ["loopback 127.0.0.1", "http://127.0.0.1:43210/callback"],
  ["loopback [::1]", "http://[::1]:43210/callback"],
  ["loopback localhost", "http://localhost:9/cb"],
  ["Cursor desktop scheme (RFC 8252 §7.1)", CURSOR_CALLBACK],
];

for (const [label, uri] of ACCEPTED) {
  test(`register accepts a redirect URI: ${label}, and authorize renders`, async () => {
    const { status, body } = await register({ redirect_uris: [uri] });
    assert.equal(status, 201);
    assert.ok(body.client_id);
    const { res, text } = await authorize(body.client_id, uri);
    assert.equal(res.status, 200);
    assert.match(text, /<h1>Connect .+ to Cloudgrid<\/h1>/);
  });
}

test("authorize refuses a pre-existing client_id whose redirect URI breaks the rules", async () => {
  for (const uri of ["javascript:alert(1)", "myapp://cb", "http://example.com/cb", "data:text/html,x", "cursor:///cb", "windsurf://h/cb"]) {
    const { res, text } = await authorize(legacyClientId([uri]), uri);
    assert.equal(res.status, 400, `${uri} must be refused`);
    assert.equal(res.headers.get("location"), null, "never redirected to");
    assert.doesNotMatch(text, /authorize\/poll/, "no sign-in session is started");
  }
});

test("authorize still accepts a pre-existing client_id with an allowed URI", async () => {
  for (const uri of [CLAUDE_CALLBACK, CURSOR_CALLBACK]) {
    const { res } = await authorize(legacyClientId([uri]), uri);
    assert.equal(res.status, 200, uri);
  }
});

test("authorize requires PKCE S256 for a desktop scheme redirect", async () => {
  const { body } = await register({ redirect_uris: [CURSOR_CALLBACK], client_name: "Cursor" });
  const base = authorizeUrl(body.client_id, CURSOR_CALLBACK);
  for (const url of [base.replace("S256", "plain"), base.replace(/&code_challenge=[^&]+/, "")]) {
    const res = await fetch(url, { redirect: "manual" });
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("location"), null);
    assert.match(await res.text(), /PKCE \(S256\)/);
  }
});

test("for a desktop scheme redirect the consent step names the app, not a host", async () => {
  // The registered name is self-asserted; the page names the app that handles the scheme.
  const { body } = await register({ redirect_uris: [CURSOR_CALLBACK], client_name: "Something else" });
  const { res, text } = await authorize(body.client_id, CURSOR_CALLBACK);
  assert.equal(res.status, 200);
  assert.match(text, /<h1>Connect Cursor to Cloudgrid<\/h1>/);
  assert.match(text, /<p class="body">Sign in to Cloudgrid first\. Then you'll go back to Cursor\.<\/p>/);
  assert.doesNotMatch(text, /Something else/);
  assert.doesNotMatch(text, /anysphere\.cursor-retrieval/);
  // The page's own redirect check accepts the scheme it was given.
  assert.match(text, /const SCHEMES = \["https:","http:","cursor:"\];/);
});

// mcp#544: the signed-out page, in the copy approved on 2026-12-22.
test("signed out, the consent step names the tool from the redirect, not the client's own name", async () => {
  const { body } = await register({ redirect_uris: [CLAUDE_CALLBACK], client_name: "Something else" });
  assert.equal(body.client_name, "Something else");
  const { res, text } = await authorize(body.client_id, CLAUDE_CALLBACK);
  assert.equal(res.status, 200);
  assert.match(text, /<title>Connect Claude to Cloudgrid<\/title>/);
  assert.match(text, /<h1>Connect Claude to Cloudgrid<\/h1>/);
  assert.match(text, /<p class="body">Sign in to Cloudgrid first\. Then you'll go back to Claude\.<\/p>/);
  assert.match(text, /<a class="btn" id="go" href="[^"]+" target="_blank" rel="noopener noreferrer">Continue to sign in<\/a>/);
  assert.match(text, /<p class="foot">Didn't start this\? Close this page\.<\/p>/);
  assert.doesNotMatch(text, /Something else/);
  assert.doesNotMatch(text, /authorize\/deny|authorize\/approve/, "no Allow or Deny before sign-in");
  // The Cloudgrid wordmark and the design-system tokens, light and dark.
  assert.match(text, /<svg class="wordmark"[^>]*aria-label="Cloudgrid"/);
  assert.match(text, /--accent: #5a47f0;/);
  assert.match(text, /@media \(prefers-color-scheme:dark\)/);
  // Polling starts only on the user's click.
  assert.match(text, /addEventListener\("click"/);
  assert.doesNotMatch(text, /\n\s*tick\(\);\s*\n<\/script>/, "no poll on page load");
});

test("signed out, an unknown host is an app, whatever the client calls itself", async () => {
  const cb = "https://example.com/oauth/callback";
  const { body } = await register({ redirect_uris: [cb], client_name: "Claude" });
  const { text } = await authorize(body.client_id, cb);
  assert.match(text, /<h1>Connect an app to Cloudgrid<\/h1>/);
  assert.match(text, /Sign in to Cloudgrid first\. Then you'll go back to the app\./);
  assert.doesNotMatch(text, /Claude/);
});

test("without a registered name a known host still names the tool", async () => {
  const { body } = await register({ redirect_uris: [CLAUDE_CALLBACK] });
  const { text } = await authorize(body.client_id, CLAUDE_CALLBACK);
  assert.match(text, /<h1>Connect Claude to Cloudgrid<\/h1>/);
});

test("the consent page and OAuth error pages refuse framing", async () => {
  const { body } = await register({ redirect_uris: [CLAUDE_CALLBACK] });
  const ok = await authorize(body.client_id, CLAUDE_CALLBACK);
  const bad = await authorize("not-a-client", CLAUDE_CALLBACK);
  for (const { res } of [ok, bad]) {
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.match(res.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
  }
  assert.equal(bad.res.status, 400);
});

test("a hostile client_name never reaches the consent page", async () => {
  const hostile = `</strong><script>alert(1)</script><img src=x onerror=alert(2)>"'&`;
  const { body } = await register({ redirect_uris: [CLAUDE_CALLBACK], client_name: hostile });
  const { text } = await authorize(body.client_id, CLAUDE_CALLBACK);
  assert.ok(!text.includes("<script>alert(1)"), "no raw script tag");
  assert.ok(!text.includes("<img src=x"), "no raw img tag");
  assert.ok(!text.includes("alert(1)"), "not even escaped: the self-declared name is not shown");
  // Exactly one script element: the page's own.
  assert.equal((text.match(/<script/g) || []).length, 1);
});

test("a client_name is bounded and stripped of control characters", async () => {
  const { body } = await register({ redirect_uris: [CLAUDE_CALLBACK], client_name: `A\u0000B\nC${"x".repeat(500)}` });
  assert.ok(body.client_name.length <= 80);
  assert.ok(body.client_name.startsWith("A B C"));
});

// cloudgrid#7445 / cloudgrid-console#1256 B1 — the sign-in link names the AI
// tool, read from the redirect the client registered (never the self-asserted
// client_name), so the Console's signed-in page can say "Go back to Claude".
// Only a known host or desktop scheme adds `tool`; the API narrows it again.
function signInLink(text) {
  const m = text.match(/id="go" href="([^"]+)"/);
  return m ? new URL(m[1].replace(/&amp;/g, "&")) : null;
}

test("the sign-in link names the tool for a claude.ai redirect", async () => {
  const { body } = await register({ redirect_uris: [CLAUDE_CALLBACK], client_name: "ChatGPT" });
  const { text } = await authorize(body.client_id, CLAUDE_CALLBACK);
  const link = signInLink(text);
  assert.ok(link, "the page has a sign-in link");
  assert.equal(link.searchParams.get("tool"), "claude");
  assert.equal(link.searchParams.get("source"), "mcp");
  assert.equal(link.searchParams.get("arrival"), "ai_tool");
});

test("the sign-in link names the tool for a chatgpt.com redirect", async () => {
  const cb = "https://chatgpt.com/connector_platform_oauth_redirect";
  const { body } = await register({ redirect_uris: [cb] });
  const { text } = await authorize(body.client_id, cb);
  assert.equal(signInLink(text)?.searchParams.get("tool"), "chatgpt");
});

test("the sign-in link names Cursor for its desktop scheme", async () => {
  const { body } = await register({ redirect_uris: [CURSOR_CALLBACK] });
  const { text } = await authorize(body.client_id, CURSOR_CALLBACK);
  assert.equal(signInLink(text)?.searchParams.get("tool"), "cursor");
});

test("an unknown redirect host adds no tool, whatever the client calls itself", async () => {
  const cb = "https://example.com/oauth/callback";
  const { body } = await register({ redirect_uris: [cb], client_name: "Claude" });
  const { text } = await authorize(body.client_id, cb);
  const link = signInLink(text);
  assert.ok(link);
  assert.equal(link.searchParams.has("tool"), false);
});

test("a look-alike host adds no tool", async () => {
  const cb = "https://claude.ai.example.com/callback";
  const { body } = await register({ redirect_uris: [cb] });
  const { text } = await authorize(body.client_id, cb);
  assert.equal(signInLink(text)?.searchParams.has("tool"), false);
});
