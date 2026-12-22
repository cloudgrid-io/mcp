// Sign-in completes only in the browser that started it (cloudgrid-io/cloudgrid#5785),
// a browser already signed in to CloudGrid approves with one click, and the
// consent page never shows a client's self-declared name (mcp#544). Deny sends
// the browser back with access_denied, under the same checks as Allow.
//
// The stub API completes a device sign-in with a known session, the session a
// browser that finished the sign-in would now hold as `cloudgrid_session`.

import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { toolNameForRedirect } from "../src/oauth.js";
import { TEST_SIGNING_SEED } from "./helpers/mcp-tokens.mjs";

const b64url = (b) => Buffer.from(b).toString("base64url");
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

function platformJwt(sub) {
  const now = Math.floor(Date.now() / 1000);
  return `${b64url(JSON.stringify({ alg: "HS256" }))}.${b64url(JSON.stringify({ sub, email: `${sub}@example.com`, iat: now, exp: now + 86400 }))}.${b64url(randomBytes(16))}`;
}

let nextSignIn = platformJwt("victim");
let statusCalls = 0;
const valid = new Set();
const noEmail = new Set(); // sessions the API answers for without an email
const api = createServer((req, res) => {
  const json = (s, b) => { res.writeHead(s, { "Content-Type": "application/json" }); res.end(JSON.stringify(b)); };
  if (req.url.startsWith("/auth/status")) {
    statusCalls++;
    valid.add(nextSignIn);
    return json(200, { status: "authenticated", jwt: nextSignIn });
  }
  const bearer = String(req.headers.authorization || "").replace(/^Bearer /, "");
  if (req.url === "/api/v2/users/me") {
    if (!valid.has(bearer)) return json(401, { code: "AUTH_INVALID" });
    const sub = JSON.parse(Buffer.from(bearer.split(".")[1], "base64url").toString()).sub;
    return json(200, { user_id: sub, ...(noEmail.has(bearer) ? {} : { email: `${sub}@example.com` }) });
  }
  json(404, {});
});
await new Promise((r) => api.listen(0, "127.0.0.1", r));
const apiBase = `http://127.0.0.1:${api.address().port}`;

const reservation = createServer();
await new Promise((r) => reservation.listen(0, "127.0.0.1", r));
const port = reservation.address().port;
await new Promise((r) => reservation.close(r));
const BASE = `http://127.0.0.1:${port}`;
let stderr = "";
const child = spawn(process.execPath, ["src/web.js"], {
  env: {
    PATH: process.env.PATH, PORT: String(port), MCP_PUBLIC_URL: BASE,
    MCP_TOKEN_SIGNING_KEYS: TEST_SIGNING_SEED,
    MCP_OAUTH_HMAC_SECRET: "same-browser-test-hmac-secret-000000000",
    MCP_RATE_OAUTH_AUTHORIZE: "1000", // this file opens more consent pages than the default budget
    CLOUDGRID_API_URL: apiBase, CLOUDGRID_PUBLIC_API_URL: apiBase, MCP_TRUSTED_SERVER_SECRET: "",
    NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1", HTTPS_PROXY: "", HTTP_PROXY: "",
  },
  stdio: ["ignore", "ignore", "pipe"],
});
child.stderr.setEncoding("utf8");
child.stderr.on("data", (c) => { stderr += c; });
for (let i = 0; i < 100; i++) {
  if (child.exitCode !== null) throw new Error(stderr);
  try { if ((await fetch(`${BASE}/healthz`)).ok) break; } catch { /* starting */ }
  await sleep(50);
}
after(() => { child.kill("SIGTERM"); api.close(); });

async function register(redirect = REDIRECT, name = "Claude") {
  const r = await fetch(`${BASE}/oauth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ redirect_uris: [redirect], client_name: name }) });
  return (await r.json()).client_id;
}

// Open /oauth/authorize as a browser holding `cookies` (the CloudGrid session,
// if any). Returns the page, its sid and form token, and this browser's binding cookie.
async function openAuthorize({ session = null, redirect = REDIRECT, name = "Claude", state = "st" } = {}) {
  const client_id = await register(redirect, name);
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const res = await fetch(
    `${BASE}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}&redirect_uri=${encodeURIComponent(redirect)}&code_challenge=${challenge}&code_challenge_method=S256&state=${encodeURIComponent(state)}`,
    { headers: session ? { Cookie: `cloudgrid_session=${session}` } : {} },
  );
  const html = await res.text();
  const bind = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  return {
    client_id, verifier, html, bind,
    referrerPolicy: res.headers.get("referrer-policy"),
    setCookie: (res.headers.getSetCookie?.() ?? []).join(" | "),
    sid: html.match(/sid=([0-9a-f-]{36})/)?.[1] ?? html.match(/name="sid" value="([0-9a-f-]{36})"/)?.[1],
    formToken: html.match(/name="form_token" value="([^"]+)"/)?.[1],
  };
}
const poll = async (sid, cookie) => (await fetch(`${BASE}/oauth/authorize/poll?sid=${sid}`, { headers: cookie ? { Cookie: cookie } : {} })).json();

test("the binding cookie is host-only and HttpOnly", async () => {
  const a = await openAuthorize();
  assert.match(a.setCookie, /cg_mcp_authorize=/);
  assert.match(a.setCookie, /HttpOnly/i);
  assert.match(a.setCookie, /SameSite=Lax/i);
  assert.doesNotMatch(a.setCookie, /Domain=/i);
});

test("the same browser completes the sign-in", async () => {
  nextSignIn = platformJwt("same-browser");
  const a = await openAuthorize();
  const r = await poll(a.sid, `${a.bind}; cloudgrid_session=${nextSignIn}`);
  assert.equal(r.status, "ready");
  assert.ok(new URL(r.redirect).searchParams.get("code"));
});

test("a sign-in finished in another browser cannot complete the flow (#5785)", async () => {
  nextSignIn = platformJwt("victim-2");
  const attacker = await openAuthorize();
  // The attacker's own browser: its binding cookie, but no (or its own) CloudGrid session.
  const r1 = await poll(attacker.sid, `${attacker.bind}; cloudgrid_session=${platformJwt("attacker")}`);
  assert.equal(r1.status, "pending", "no code while the session is not in this browser");
  await sleep(1100);
  const r2 = await poll(attacker.sid, attacker.bind);
  assert.equal(r2.status, "pending");
  assert.ok(!JSON.stringify(r2).includes("code="));
  // The victim's browser has the session but not the attacker's binding cookie.
  const r3 = await poll(attacker.sid, `cloudgrid_session=${nextSignIn}`);
  assert.equal(r3.status, "expired", "a poll without this browser's binding cookie gets nothing");
  // After the grace period the attempt ends.
  await sleep(15_500);
  const r4 = await poll(attacker.sid, attacker.bind);
  assert.equal(r4.status, "other_browser");
  const r5 = await poll(attacker.sid, `${attacker.bind}; cloudgrid_session=${nextSignIn}`);
  assert.equal(r5.status, "expired", "and it stays ended");
});

test("the poll reaches the API at most once a second", async () => {
  nextSignIn = platformJwt("rate");
  const a = await openAuthorize();
  const before = statusCalls;
  await Promise.all([poll(a.sid, a.bind), poll(a.sid, a.bind), poll(a.sid, a.bind)]);
  assert.equal(statusCalls - before, 1);
});

test("a browser already signed in approves with one click", async () => {
  const session = platformJwt("signed-in");
  valid.add(session);
  const a = await openAuthorize({ session });
  assert.match(a.html, /Signed in as <span class="who">signed-in@example\.com<\/span>/);
  assert.match(a.html, /Use a different account/);
  const approve = (headers, body) =>
    fetch(`${BASE}/oauth/authorize/approve`, {
      method: "POST", redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(body),
    });
  const cookie = `${a.bind}; cloudgrid_session=${session}`;
  // Refused: from another site, without the form token, without the binding
  // cookie, and without either Fetch Metadata or Origin.
  assert.equal((await approve({ Cookie: cookie }, { sid: a.sid, form_token: a.formToken })).status, 403, "no Sec-Fetch-Site, no Origin");
  assert.equal((await approve({ Cookie: cookie, "Sec-Fetch-Site": "same-origin" }, { sid: a.sid, form_token: a.formToken })).status, 403, "no Origin");
  assert.equal((await approve({ Cookie: cookie, Origin: BASE }, { sid: a.sid, form_token: a.formToken })).status, 403, "no Sec-Fetch-Site");
  assert.equal((await approve({ Cookie: cookie, "Sec-Fetch-Site": "cross-site" }, { sid: a.sid, form_token: a.formToken })).status, 403);
  assert.equal((await approve({ Cookie: cookie, Origin: "https://evil.example" }, { sid: a.sid, form_token: a.formToken })).status, 403);
  const same = { "Sec-Fetch-Site": "same-origin", Origin: BASE };
  assert.equal((await approve({ Cookie: cookie, ...same }, { sid: a.sid, form_token: "wrong" })).status, 400);
  assert.equal((await approve({ Cookie: `cloudgrid_session=${session}`, ...same }, { sid: a.sid, form_token: a.formToken })).status, 400);
  // Accepted: same origin, binding cookie, form token, a session the API accepts.
  const ok = await approve({ Cookie: cookie, "Sec-Fetch-Site": "same-origin", Origin: BASE }, { sid: a.sid, form_token: a.formToken });
  assert.equal(ok.status, 302);
  const code = new URL(ok.headers.get("location")).searchParams.get("code");
  const tok = await fetch(`${BASE}/oauth/token`, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: a.verifier, redirect_uri: REDIRECT, client_id: a.client_id }),
  });
  assert.equal(tok.status, 200);
});

// cloudgrid-io/mcp#472: a desktop client's private-use scheme redirect (Cursor)
// gets the code by a 302 from Allow and by the poll's redirect, the same as https.
test("Allow and the poll hand the code to a cursor: redirect", async () => {
  const CURSOR = "cursor://anysphere.cursor-retrieval/oauth/user-cloudgrid/callback";
  const session = platformJwt("cursor-user");
  valid.add(session);
  const a = await openAuthorize({ session, redirect: CURSOR, name: "Cursor" });
  const ok = await fetch(`${BASE}/oauth/authorize/approve`, {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: `${a.bind}; cloudgrid_session=${session}`, "Sec-Fetch-Site": "same-origin", Origin: BASE },
    body: new URLSearchParams({ sid: a.sid, form_token: a.formToken }),
  });
  assert.equal(ok.status, 302);
  const loc = new URL(ok.headers.get("location"));
  assert.equal(`${loc.protocol}//${loc.host}${loc.pathname}`, CURSOR);
  assert.equal(loc.searchParams.get("state"), "st");
  const tok = await fetch(`${BASE}/oauth/token`, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: loc.searchParams.get("code"), code_verifier: a.verifier, redirect_uri: CURSOR, client_id: a.client_id }),
  });
  assert.equal(tok.status, 200);
  assert.match(stderr, /redirect handed back to client; redirect_host=cursor:\/\/anysphere\.cursor-retrieval\n/);

  nextSignIn = platformJwt("cursor-poll");
  const b = await openAuthorize({ redirect: CURSOR, name: "Cursor" });
  const r = await poll(b.sid, `${b.bind}; cloudgrid_session=${nextSignIn}`);
  assert.equal(r.status, "ready");
  assert.ok(r.redirect.startsWith(`${CURSOR}?code=`));
});

// #464: under `Referrer-Policy: no-referrer` a browser sends `Origin: null` on
// the Allow form POST, and the approve handler (which requires the page's own
// Origin) refuses every click. The tests above set Origin by hand, so only the
// served policy can catch this.
test("the connect page is never served with a no-referrer policy (#464)", async () => {
  const session = platformJwt("referrer-policy");
  valid.add(session);
  for (const a of [await openAuthorize({ session }), await openAuthorize()]) {
    assert.equal(a.referrerPolicy, "same-origin", "Referrer-Policy header");
    const meta = a.html.match(/<meta name="referrer" content="([^"]*)">/)?.[1];
    assert.equal(meta, "same-origin", "referrer meta tag");
    assert.doesNotMatch(a.html, /no-referrer/);
  }
});

test("a cookie the API does not accept gets the normal sign-in, not Allow", async () => {
  const a = await openAuthorize({ session: platformJwt("forged-or-signed-out") });
  assert.doesNotMatch(a.html, /Signed in as/);
  assert.match(a.html, /Continue to sign in/);
});

test("the tool is named only for known AI-tool hosts, from the redirect", async () => {
  assert.equal(toolNameForRedirect("https://claude.ai/api/mcp/auth_callback"), "Claude");
  assert.equal(toolNameForRedirect("https://claude.com/api/mcp/auth_callback"), "Claude");
  assert.equal(toolNameForRedirect("https://chatgpt.com/connector_platform_oauth_redirect"), "ChatGPT");
  assert.equal(toolNameForRedirect("cursor://anysphere.cursor-retrieval/oauth/x/callback"), "Cursor");
  assert.equal(toolNameForRedirect("http://127.0.0.1:3333/cb"), "");
  assert.equal(toolNameForRedirect("http://127.0.0.1:3333/cb", "Claude Code"), "Claude Code");
  assert.equal(toolNameForRedirect("http://localhost:9/cb", "Local"), "Local");
  assert.equal(toolNameForRedirect("http://[::1]:9/cb", "Local"), "Local");
  assert.equal(toolNameForRedirect("https://agent.example.dev/cb", "Claude"), "", "no client_name for another host");
  assert.equal(toolNameForRedirect("https://claude.ai/cb", "Something else"), "Claude", "a known host is named from the host");
  assert.equal(toolNameForRedirect("http://claude.ai/cb"), "");
  assert.equal(toolNameForRedirect("https://claude.ai.evil.example/cb"), "");
  const session = platformJwt("lookalike");
  valid.add(session);
  const page = await openAuthorize({ session, redirect: "https://claude.ai.evil.example/cb", name: "Claude" });
  assert.match(page.html, /<h1>Allow an app to use Cloudgrid\?<\/h1>/);
  assert.match(page.html, /An app at <span class="who">claude\.ai\.evil\.example<\/span> is asking/);
  assert.doesNotMatch(page.html, /Allow Claude/);
});

test("a malformed cookie is skipped, not a server error", async () => {
  const client_id = await register();
  const r = await fetch(`${BASE}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${b64url(randomBytes(32))}&code_challenge_method=S256`, { headers: { Cookie: "cloudgrid_session=%E0%A4%A; other=1" } });
  assert.equal(r.status, 200);
});

test("Allow re-checks the session with the API at approval time", async () => {
  const session = platformJwt("revoked-before-allow");
  valid.add(session);
  const a = await openAuthorize({ session });
  assert.match(a.html, /Allow/);
  valid.delete(session); // signed out between the page and the click
  await sleep(31_000); // past the validator's 30 s cache
  const r = await fetch(`${BASE}/oauth/authorize/approve`, {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: `${a.bind}; cloudgrid_session=${session}`, "Sec-Fetch-Site": "same-origin", Origin: BASE },
    body: new URLSearchParams({ sid: a.sid, form_token: a.formToken }),
  });
  assert.equal(r.status, 400);
});

test("a planted second cloudgrid_session neither blocks the poll nor names the wrong account silently", async () => {
  nextSignIn = platformJwt("real-user");
  const a = await openAuthorize();
  const planted = platformJwt("planter");
  const r = await poll(a.sid, `${a.bind}; cloudgrid_session=${planted}; cloudgrid_session=${nextSignIn}`);
  assert.equal(r.status, "ready", "any cloudgrid_session equal to the sign-in completes it");
});

test("no email from the API means no one-click Allow", async () => {
  const session = platformJwt("noemail");
  valid.add(session);
  noEmail.add(session);
  const a = await openAuthorize({ session });
  assert.doesNotMatch(a.html, /Allow/);
  assert.match(a.html, /Continue to sign in/);
});

// ── mcp#544: the signed-in consent page and Deny ─────────────────────────────

const ABILITIES =
  /<ul class="can"><li>Plug apps and pages to your grids<\/li><li>Update or delete them when you ask<\/li><li>Change who can see them<\/li><\/ul>/;
const SAME = { "Sec-Fetch-Site": "same-origin", Origin: BASE };
const consentPost = (path, headers, body) =>
  fetch(`${BASE}/oauth/authorize/${path}`, {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(body),
  });

test("signed in, a known tool: the approved copy, Allow and Deny", async () => {
  const session = platformJwt("known-tool");
  valid.add(session);
  const a = await openAuthorize({ session, name: "Something else" });
  assert.match(a.html, /<title>Allow Claude to use Cloudgrid\?<\/title>/);
  assert.match(a.html, /<h1>Allow Claude to use Cloudgrid\?<\/h1>/);
  assert.match(a.html, /<p class="body">Claude is asking to use your Cloudgrid account\. It will be able to:<\/p>/);
  assert.match(a.html, ABILITIES);
  assert.match(a.html, /Signed in as <span class="who">known-tool@example\.com<\/span><\/span><a id="go" href="[^"]+" target="_blank" rel="noopener noreferrer">Use a different account<\/a>/);
  assert.match(a.html, /<form method="post" action="\/oauth\/authorize\/approve">.*<button class="btn" type="submit">Allow<\/button><\/form>/);
  assert.match(a.html, /<form method="post" action="\/oauth\/authorize\/deny">.*<button class="btn deny" type="submit">Deny<\/button><\/form>/);
  assert.match(a.html, /<p class="foot">You'll go back to claude\.ai\. Didn't start this\? Choose Deny\.<\/p>/);
  assert.doesNotMatch(a.html, /Something else/);
  assert.match(a.html, /<svg class="wordmark"/);
  // Both forms carry the session and the form token.
  assert.equal((a.html.match(new RegExp(`name="form_token" value="${a.formToken}"`, "g")) || []).length, 2);

  const chatgpt = await openAuthorize({ session, redirect: "https://chatgpt.com/connector_platform_oauth_redirect", name: "x" });
  assert.match(chatgpt.html, /<h1>Allow ChatGPT to use Cloudgrid\?<\/h1>/);
  assert.match(chatgpt.html, /You'll go back to chatgpt\.com\./);
});

test("signed in, an unknown host: the host, never the client's own name", async () => {
  const session = platformJwt("unknown-host");
  valid.add(session);
  const a = await openAuthorize({ session, redirect: "https://agent.example.dev/cb", name: "Claude" });
  assert.match(a.html, /<h1>Allow an app to use Cloudgrid\?<\/h1>/);
  assert.match(a.html, /<p class="body">An app at <span class="who">agent\.example\.dev<\/span> is asking to use your Cloudgrid account\. Allow it only if you started this\. It will be able to:<\/p>/);
  assert.match(a.html, ABILITIES);
  assert.match(a.html, /<p class="foot">You'll go back to agent\.example\.dev\. Didn't start this\? Choose Deny\.<\/p>/);
  assert.doesNotMatch(a.html, /Claude/);
});

test("the signed-in email is escaped", async () => {
  const session = platformJwt(`<img src=x onerror=alert(1)>"'`);
  valid.add(session);
  const a = await openAuthorize({ session });
  assert.ok(!a.html.includes("<img src=x"), "no raw markup");
  assert.ok(a.html.includes("&lt;img src=x onerror=alert(1)&gt;&quot;&#39;@example.com"), "escaped");
});

test("signed out: Continue to sign in, no Allow or Deny", async () => {
  const a = await openAuthorize();
  assert.match(a.html, /<h1>Connect Claude to Cloudgrid<\/h1>/);
  assert.match(a.html, /Sign in to Cloudgrid first\. Then you'll go back to Claude\./);
  assert.match(a.html, />Continue to sign in<\/a>/);
  assert.match(a.html, /Didn't start this\? Close this page\./);
  assert.doesNotMatch(a.html, /authorize\/(approve|deny)/);
});

test("Deny sends the browser back with access_denied and the state, and issues no code", async () => {
  const session = platformJwt("denier");
  valid.add(session);
  const a = await openAuthorize({ session });
  const cookie = `${a.bind}; cloudgrid_session=${session}`;
  const r = await consentPost("deny", { Cookie: cookie, ...SAME }, { sid: a.sid, form_token: a.formToken });
  assert.equal(r.status, 302);
  const loc = new URL(r.headers.get("location"));
  assert.equal(`${loc.origin}${loc.pathname}`, REDIRECT);
  assert.equal(loc.searchParams.get("error"), "access_denied");
  assert.equal(loc.searchParams.get("state"), "st");
  assert.equal(loc.searchParams.has("code"), false);
  // The session is over: Allow with the same form is refused, and the poll ends.
  assert.equal((await consentPost("approve", { Cookie: cookie, ...SAME }, { sid: a.sid, form_token: a.formToken })).status, 400);
  assert.equal((await poll(a.sid, cookie)).status, "expired");
  assert.match(stderr, /\[oauth\] signed-in browser denied the connection; redirect_host=claude\.ai/);
});

test("Deny returns to a cursor: redirect", async () => {
  const CURSOR = "cursor://anysphere.cursor-retrieval/oauth/user-cloudgrid/callback";
  const session = platformJwt("deny-cursor");
  valid.add(session);
  const a = await openAuthorize({ session, redirect: CURSOR, name: "Cursor" });
  const r = await consentPost("deny", { Cookie: `${a.bind}; cloudgrid_session=${session}`, ...SAME }, { sid: a.sid, form_token: a.formToken });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), `${CURSOR}?error=access_denied&state=st`);
});

test("Deny is refused without a valid form token, binding cookie or same origin", async () => {
  const session = platformJwt("deny-refused");
  valid.add(session);
  const a = await openAuthorize({ session });
  const cookie = `${a.bind}; cloudgrid_session=${session}`;
  const cases = [
    [{ Cookie: cookie, ...SAME }, { sid: a.sid, form_token: "wrong" }, 400, "wrong form token"],
    [{ Cookie: cookie, ...SAME }, { sid: a.sid }, 400, "no form token"],
    [{ Cookie: `cloudgrid_session=${session}`, ...SAME }, { sid: a.sid, form_token: a.formToken }, 400, "no binding cookie"],
    [{ Cookie: cookie, ...SAME }, { sid: "00000000-0000-0000-0000-000000000000", form_token: a.formToken }, 400, "another sid"],
    [{ Cookie: cookie }, { sid: a.sid, form_token: a.formToken }, 403, "no Sec-Fetch-Site, no Origin"],
    [{ Cookie: cookie, "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" }, { sid: a.sid, form_token: a.formToken }, 403, "cross-site"],
  ];
  for (const [headers, body, status, label] of cases) {
    const r = await consentPost("deny", headers, body);
    assert.equal(r.status, status, label);
    assert.equal(r.headers.get("location"), null, `${label}: never redirected`);
  }
  // The refusals left the session intact: the real Allow still works.
  const ok = await consentPost("approve", { Cookie: cookie, ...SAME }, { sid: a.sid, form_token: a.formToken });
  assert.equal(ok.status, 302);
  assert.ok(new URL(ok.headers.get("location")).searchParams.get("code"));
});

test("Deny goes only to the registered redirect", async () => {
  const session = platformJwt("deny-redirect");
  valid.add(session);
  // A redirect_uri in the form is ignored: the browser goes to the registered one.
  const a = await openAuthorize({ session });
  const r = await consentPost("deny", { Cookie: `${a.bind}; cloudgrid_session=${session}`, ...SAME }, {
    sid: a.sid, form_token: a.formToken, redirect_uri: "https://evil.example/cb",
  });
  assert.equal(r.status, 302);
  assert.ok(r.headers.get("location").startsWith(`${REDIRECT}?error=access_denied`));
  // An unregistered redirect never gets a page, so there is no form to deny with.
  const client_id = await register();
  const res = await fetch(
    `${BASE}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}&redirect_uri=${encodeURIComponent("https://evil.example/cb")}&code_challenge=${b64url(randomBytes(32))}&code_challenge_method=S256&state=st`,
    { redirect: "manual", headers: { Cookie: `cloudgrid_session=${session}` } },
  );
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("location"), null);
  assert.doesNotMatch(await res.text(), /form_token/);
});

test("a loopback redirect keeps the client's own name, on this computer with its host (Claude Code)", async () => {
  const session = platformJwt("loopback");
  valid.add(session);
  const redirect = "http://localhost:43210/callback";
  const a = await openAuthorize({ session, redirect, name: "Claude Code" });
  assert.match(a.html, /<h1>Allow Claude Code to use Cloudgrid\?<\/h1>/);
  assert.match(a.html, /<p class="body">Claude Code on this computer \(<span class="who">localhost:43210<\/span>\) is asking to use your Cloudgrid account\. It will be able to:<\/p>/);
  assert.match(a.html, /<p class="foot">You'll go back to localhost:43210\. Didn't start this\? Choose Deny\.<\/p>/);
  assert.doesNotMatch(a.html, /An app at/);
  const ip = await openAuthorize({ session, redirect: "http://127.0.0.1:43210/callback", name: "Claude Code" });
  assert.match(ip.html, /<p class="body">Claude Code on this computer \(<span class="who">127\.0\.0\.1:43210<\/span>\) is asking/);
  const out = await openAuthorize({ redirect: "http://127.0.0.1:43210/callback", name: "Claude Code" });
  assert.match(out.html, /<h1>Connect Claude Code to Cloudgrid<\/h1>/);
  // Without a registered name, a loopback client is an app at its host.
  const unnamed = await openAuthorize({ session, redirect, name: "" });
  assert.match(unnamed.html, /An app at <span class="who">localhost:43210<\/span> is asking/);
  // The name is still escaped.
  const hostile = await openAuthorize({ session, redirect, name: `<img src=x onerror=alert(1)>` });
  assert.ok(!hostile.html.includes("<img src=x"));
  assert.match(hostile.html, /<h1>Allow &lt;img src=x onerror=alert\(1\)&gt; to use Cloudgrid\?<\/h1>/);
});

test("a known tool and an unknown https host never say \"on this computer\"", async () => {
  const session = platformJwt("not-loopback");
  valid.add(session);
  for (const redirect of [REDIRECT, "https://chatgpt.com/connector_platform_oauth_redirect", "https://agent.example.dev/cb", "cursor://anysphere.cursor-retrieval/oauth/user-cloudgrid/callback"]) {
    const a = await openAuthorize({ session, redirect, name: "Claude Code" });
    assert.doesNotMatch(a.html, /on this computer/, redirect);
  }
});

test("bidi and format characters are stripped from a client's own name", async () => {
  const session = platformJwt("bidi");
  valid.add(session);
  const redirect = "http://localhost:43211/callback";
  const a = await openAuthorize({ session, redirect, name: "Claude\u202ecod\u200be\u2066 Co\u200fde\u2069\u202a" });
  assert.match(a.html, /<h1>Allow Claudecode Code to use Cloudgrid\?<\/h1>/);
  assert.ok(!/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(a.html), "no bidi or format characters on the page");
  // A name made only of them is no name: the page names the host.
  const empty = await openAuthorize({ session, redirect, name: "\u202e\u200b" });
  assert.match(empty.html, /An app at <span class="who">localhost:43211<\/span> is asking/);
});

test("Deny appends to a registered redirect that already has a query string", async () => {
  const session = platformJwt("deny-query");
  valid.add(session);
  const redirect = "https://agent.example.dev/cb?install=7";
  const a = await openAuthorize({ session, redirect, name: "x" });
  const r = await consentPost("deny", { Cookie: `${a.bind}; cloudgrid_session=${session}`, ...SAME }, { sid: a.sid, form_token: a.formToken });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), `${redirect}&error=access_denied&state=st`);
});

test("Deny percent-encodes the state", async () => {
  const session = platformJwt("deny-state");
  valid.add(session);
  const state = "a b&code=x/é#";
  const a = await openAuthorize({ session, state });
  const r = await consentPost("deny", { Cookie: `${a.bind}; cloudgrid_session=${session}`, ...SAME }, { sid: a.sid, form_token: a.formToken });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), `${REDIRECT}?error=access_denied&state=${encodeURIComponent(state)}`);
  const loc = new URL(r.headers.get("location"));
  assert.equal(loc.searchParams.get("state"), state);
  assert.equal(loc.searchParams.has("code"), false);
});
