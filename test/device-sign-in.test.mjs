// Sign-in uses the server-issued device code (RFC 8628).
//
// Driven against a stub API that implements POST /auth/device/start and
// POST /auth/device/token, and the previous GET /auth/status. Covers:
//   - the helpers in src/auth.js (start, poll, expired, invalid, a 404 start),
//   - the local edition end to end over stdio (grid_login → grid_login_status
//     → credentials file), on both flows,
//   - the hosted connector's /oauth/authorize bridge, on both flows,
// and that the device_code never appears in a link, a page, a tool result or a
// log line, and the jwt never appears in a log line.

import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { TEST_SIGNING_SEED, fakePlatformJwt } from "./helpers/mcp-tokens.mjs";

// ── Stub API ────────────────────────────────────────────────────────────────
const stub = {
  deviceStart: true, // false: /auth/device/start answers 404 (an older API)
  sessions: new Map(), // user_code -> { deviceCode, state: pending|authenticated|expired, jwt }
  legacy: new Map(), // client-chosen code -> { state, jwt }
  requests: [], // { method, path, query, body }
};
function resetStub({ deviceStart = true } = {}) {
  stub.deviceStart = deviceStart;
  stub.sessions.clear();
  stub.legacy.clear();
  stub.requests.length = 0;
}
function newJwt(sub) {
  const now = Math.floor(Date.now() / 1000);
  return fakePlatformJwt({ sub, email: `${sub}@example.com`, iat: now, exp: now + 3600 });
}

const api = createServer(async (req, res) => {
  const json = (s, b) => { res.writeHead(s, { "Content-Type": "application/json" }); res.end(JSON.stringify(b)); };
  let raw = "";
  for await (const c of req) raw += c;
  let body = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  const u = new URL(req.url, "http://stub");
  stub.requests.push({ method: req.method, path: u.pathname, query: u.search, body });

  if (req.method === "POST" && u.pathname === "/auth/device/start") {
    if (!stub.deviceStart) return json(404, { error: "Not found" });
    const userCode = randomUUID();
    const deviceCode = `${userCode}.${randomBytes(32).toString("base64url")}`;
    stub.sessions.set(userCode, { deviceCode, state: "pending", jwt: null });
    return json(200, { device_code: deviceCode, user_code: userCode, interval: 1, expires_in: 300 });
  }
  if (req.method === "POST" && u.pathname === "/auth/device/token") {
    const dc = body?.device_code;
    const s = typeof dc === "string" ? stub.sessions.get(dc.split(".")[0]) : null;
    if (!s || s.deviceCode !== dc) return json(400, { status: "invalid" });
    if (s.state === "expired") return json(410, { status: "expired" });
    if (s.state === "authenticated") {
      s.state = "expired"; // handed out once
      return json(200, { status: "authenticated", jwt: s.jwt });
    }
    return json(200, { status: "pending" });
  }
  if (req.method === "GET" && u.pathname === "/auth/status") {
    const s = stub.legacy.get(u.searchParams.get("code"));
    if (!s) return json(404, { status: "not_found" });
    if (s.state === "authenticated") {
      s.state = "expired";
      return json(200, { status: "authenticated", jwt: s.jwt });
    }
    return json(200, { status: s.state });
  }
  if (u.pathname === "/api/v2/users/me") {
    const bearer = String(req.headers.authorization || "").replace(/^Bearer /, "");
    try {
      const sub = JSON.parse(Buffer.from(bearer.split(".")[1], "base64url").toString()).sub;
      return json(200, { user_id: sub, email: `${sub}@example.com` });
    } catch {
      return json(401, { code: "AUTH_INVALID" });
    }
  }
  json(404, {});
});
await new Promise((r) => api.listen(0, "127.0.0.1", r));
const API = `http://127.0.0.1:${api.address().port}`;
after(() => api.close());

// The stub's only device session: the one the code under test started.
function onlySession() {
  assert.equal(stub.sessions.size, 1, "exactly one device sign-in was started");
  const [userCode, s] = [...stub.sessions.entries()][0];
  return { userCode, ...s };
}
const secretOf = (deviceCode) => deviceCode.split(".")[1];

const NET_ENV = { NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1", HTTPS_PROXY: "", HTTP_PROXY: "", https_proxy: "", http_proxy: "" };

// ── 1. The helpers ──────────────────────────────────────────────────────────
// src/auth.js reads its API base at import, so it is imported with the stub's.
process.env.CLOUDGRID_API_URL = API;
process.env.CLOUDGRID_PUBLIC_API_URL = API;
Object.assign(process.env, NET_ENV);
const auth = await import("../src/auth.js");

async function captureStderr(fn) {
  const lines = [];
  const orig = console.error;
  console.error = (...a) => { lines.push(a.join(" ")); };
  try {
    return { result: await fn(), lines };
  } finally {
    console.error = orig;
  }
}

test("helpers: start, link, poll by POST, authenticated once", async () => {
  resetStub();
  const { result: login, lines } = await captureStderr(() => auth.startLogin({ source: "mcp" }));
  const s = onlySession();
  assert.equal(login.flow, "device");
  assert.equal(login.userCode, s.userCode);
  assert.equal(login.deviceCode, s.deviceCode);
  assert.equal(login.intervalMs, 1000);
  assert.deepEqual(stub.requests[0].body, { source: "mcp" });
  assert.ok(!JSON.stringify(login).includes(secretOf(s.deviceCode)), "the device_code is not serialised");
  assert.ok(!JSON.stringify({ ...login }).includes(secretOf(s.deviceCode)), "nor copied by spread");
  assert.deepEqual(lines, []);

  const link = new URL(auth.buildLoginUrl(login.userCode));
  assert.equal(link.pathname, "/auth/login");
  assert.equal(link.searchParams.get("code"), s.userCode);
  assert.equal(link.searchParams.get("source"), "mcp");
  assert.ok(!link.href.includes(secretOf(s.deviceCode)));

  assert.deepEqual(await auth.pollLoginOnce(login), { status: "pending" });
  const tokenReq = stub.requests.at(-1);
  assert.equal(tokenReq.method, "POST");
  assert.equal(tokenReq.path, "/auth/device/token");
  assert.equal(tokenReq.query, "", "nothing in the query string");
  assert.deepEqual(tokenReq.body, { device_code: s.deviceCode });

  const jwt = newJwt("helper");
  Object.assign(stub.sessions.get(s.userCode), { state: "authenticated", jwt });
  assert.deepEqual(await auth.pollLoginOnce(login), { status: "authenticated", jwt });
  assert.deepEqual(await auth.pollLoginOnce(login), { status: "expired" }, "handed out once");
});

test("helpers: an expired sign-in reads expired, an unknown device_code reads invalid", async () => {
  resetStub();
  const login = await auth.startLogin();
  stub.sessions.get(login.userCode).state = "expired";
  assert.deepEqual(await auth.pollLoginOnce(login), { status: "expired" });
  assert.deepEqual(await auth.pollDeviceTokenOnce(`${randomUUID()}.${randomBytes(32).toString("base64url")}`), { status: "invalid" });
  assert.deepEqual(await auth.pollDeviceTokenOnce("not-a-device-code"), { status: "invalid" });
});

test("helpers: a 404 start falls back to the code-status flow with one log line", async () => {
  resetStub({ deviceStart: false });
  const { result: login, lines } = await captureStderr(() => auth.startLogin());
  assert.equal(login.flow, "legacy");
  assert.match(login.userCode, /^[0-9a-f-]{36}$/);
  assert.equal(login.deviceCode, undefined);
  assert.equal(lines.length, 1, "exactly one log line");
  assert.match(lines[0], /device sign-in is not available/);

  // A 404 on the status read still means "not started".
  assert.deepEqual(await auth.pollLoginOnce(login), { status: "not_started" });
  assert.equal(stub.requests.at(-1).path, "/auth/status");
  assert.equal(new URLSearchParams(stub.requests.at(-1).query).get("code"), login.userCode);

  const jwt = newJwt("legacy-helper");
  stub.legacy.set(login.userCode, { state: "authenticated", jwt });
  assert.deepEqual(await auth.pollLoginOnce(login), { status: "authenticated", jwt });
});

test("helpers: a start that fails other than 404 is an error, not a fallback", async () => {
  const srv = createServer((_req, res) => { res.writeHead(500); res.end("{}"); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = new URL(`../src/auth.js?err=${Date.now()}`, import.meta.url);
  const prev = process.env.CLOUDGRID_API_URL;
  process.env.CLOUDGRID_API_URL = `http://127.0.0.1:${srv.address().port}`;
  try {
    const fresh = await import(url.href);
    await assert.rejects(fresh.startLogin(), /Could not start sign-in: HTTP 500/);
  } finally {
    process.env.CLOUDGRID_API_URL = prev;
    srv.close();
  }
});

// ── 2. Local edition over stdio ─────────────────────────────────────────────
async function localServer() {
  const home = mkdtempSync(join(tmpdir(), "cgmcp-device-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["src/index.js"],
    env: {
      PATH: process.env.PATH, HOME: home, CLOUDGRID_HOME: home, CLOUDGRID_NO_BROWSER: "1",
      CLOUDGRID_API_URL: API, CLOUDGRID_PUBLIC_API_URL: API, ...NET_ENV,
    },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (c) => { stderr += c; });
  const client = new Client({ name: "device-sign-in-test", version: "0.0.0" });
  await client.connect(transport);
  const texts = [];
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    texts.push(JSON.stringify(r));
    return r;
  };
  return { home, client, call, texts, stderr: () => stderr };
}

test("local edition: grid_login → link with the user_code → token poll by POST → jwt stored", async () => {
  resetStub();
  const srv = await localServer();
  try {
    const start = await srv.call("grid_login");
    const s = onlySession();
    const link = new URL(start.structuredContent.login_url);
    assert.equal(link.searchParams.get("code"), s.userCode);

    const p1 = await srv.call("grid_login_status");
    assert.equal(p1.structuredContent.status, "pending");
    const tokenReq = stub.requests.filter((r) => r.path === "/auth/device/token").at(-1);
    assert.equal(tokenReq.method, "POST");
    assert.deepEqual(tokenReq.body, { device_code: s.deviceCode });
    assert.ok(!stub.requests.some((r) => r.path === "/auth/status" && r.query.includes(s.userCode)), "the code-status read is not used");

    const jwt = newJwt("local-user");
    Object.assign(stub.sessions.get(s.userCode), { state: "authenticated", jwt });
    const done = await srv.call("grid_login_status");
    assert.equal(done.structuredContent.status, "authenticated");
    assert.equal(done.structuredContent.email, "local-user@example.com");
    const creds = JSON.parse(readFileSync(join(srv.home, "credentials"), "utf8"));
    assert.equal(creds.jwt, jwt);

    const after = await srv.call("grid_login_status");
    assert.equal(after.isError, true, "the finished sign-in is cleared");

    const secret = secretOf(s.deviceCode);
    for (const t of srv.texts) {
      assert.ok(!t.includes(secret), "no tool result carries the device_code");
      assert.ok(!t.includes(jwt), "no tool result carries the jwt");
    }
    assert.ok(!srv.stderr().includes(secret), "no log line carries the device_code");
    assert.ok(!srv.stderr().includes(jwt), "no log line carries the jwt");
  } finally {
    await srv.client.close();
  }
});

test("local edition: expired and invalid sign-ins end with a restart instruction", async () => {
  resetStub();
  const srv = await localServer();
  try {
    await srv.call("grid_login");
    stub.sessions.get(onlySession().userCode).state = "expired";
    const expired = await srv.call("grid_login_status");
    assert.equal(expired.isError, true);
    assert.match(expired.content[0].text, /expired/);

    resetStub();
    await srv.call("grid_login");
    stub.sessions.clear(); // the API no longer knows this device_code
    const invalid = await srv.call("grid_login_status");
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0].text, /no longer valid/);
  } finally {
    await srv.client.close();
  }
});

test("local edition: an API without device start falls back, with one log line", async () => {
  resetStub({ deviceStart: false });
  const srv = await localServer();
  try {
    const start = await srv.call("grid_login");
    const code = new URL(start.structuredContent.login_url).searchParams.get("code");
    assert.match(code, /^[0-9a-f-]{36}$/);
    const p1 = await srv.call("grid_login_status");
    assert.equal(p1.structuredContent.status, "pending", "a 404 status read is still 'not started'");
    const jwt = newJwt("legacy-local");
    stub.legacy.set(code, { state: "authenticated", jwt });
    const done = await srv.call("grid_login_status");
    assert.equal(done.structuredContent.status, "authenticated");
    assert.equal(JSON.parse(readFileSync(join(srv.home, "credentials"), "utf8")).jwt, jwt);
    const fallbackLines = srv.stderr().split("\n").filter((l) => /device sign-in is not available/.test(l));
    assert.equal(fallbackLines.length, 1);
    assert.ok(!srv.stderr().includes(jwt));
  } finally {
    await srv.client.close();
  }
});

// ── 3. Hosted connector ─────────────────────────────────────────────────────
const b64url = (b) => Buffer.from(b).toString("base64url");
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

const reservation = createServer();
await new Promise((r) => reservation.listen(0, "127.0.0.1", r));
const PORT = reservation.address().port;
await new Promise((r) => reservation.close(r));
const BASE = `http://127.0.0.1:${PORT}`;
let webLog = "";
const web = spawn(process.execPath, ["src/web.js"], {
  env: {
    PATH: process.env.PATH, PORT: String(PORT), MCP_PUBLIC_URL: BASE,
    MCP_TOKEN_SIGNING_KEYS: TEST_SIGNING_SEED,
    MCP_OAUTH_HMAC_SECRET: "device-sign-in-test-hmac-secret-0000000",
    CLOUDGRID_API_URL: API, CLOUDGRID_PUBLIC_API_URL: API, MCP_TRUSTED_SERVER_SECRET: "",
    ...NET_ENV,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
web.stdout.setEncoding("utf8");
web.stderr.setEncoding("utf8");
web.stdout.on("data", (c) => { webLog += c; });
web.stderr.on("data", (c) => { webLog += c; });
for (let i = 0; i < 100; i++) {
  if (web.exitCode !== null) throw new Error(webLog);
  try { if ((await fetch(`${BASE}/healthz`)).ok) break; } catch { /* starting */ }
  await sleep(50);
}
after(() => web.kill("SIGTERM"));

async function openAuthorize() {
  const reg = await fetch(`${BASE}/oauth/register`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: "Claude" }),
  });
  const client_id = (await reg.json()).client_id;
  const challenge = b64url(createHash("sha256").update(b64url(randomBytes(32))).digest());
  const res = await fetch(
    `${BASE}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${challenge}&code_challenge_method=S256&state=st`,
  );
  const html = await res.text();
  const bind = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const sid = html.match(/sid=([0-9a-f-]{36})/)?.[1] ?? html.match(/name="sid" value="([0-9a-f-]{36})"/)?.[1];
  return { status: res.status, html, bind, sid };
}
const poll = async (sid, cookie) => {
  const r = await fetch(`${BASE}/oauth/authorize/poll?sid=${sid}`, { headers: { Cookie: cookie } });
  const text = await r.text();
  return { text, json: JSON.parse(text) };
};

test("hosted: the page links the user_code; the server polls by POST and keeps the device_code", async () => {
  resetStub();
  const a = await openAuthorize();
  assert.equal(a.status, 200);
  const s = onlySession();
  const secret = secretOf(s.deviceCode);
  assert.ok(a.html.includes(`code=${s.userCode}`), "the login link carries the user_code");
  assert.ok(!a.html.includes(secret), "the page never carries the device_code");

  const jwt = newJwt("hosted-user");
  Object.assign(stub.sessions.get(s.userCode), { state: "authenticated", jwt });
  const r = await poll(a.sid, `${a.bind}; cloudgrid_session=${jwt}`);
  assert.equal(r.json.status, "ready");
  assert.ok(!r.text.includes(secret) && !r.text.includes(jwt));
  const tokenReq = stub.requests.find((x) => x.path === "/auth/device/token");
  assert.equal(tokenReq.method, "POST");
  assert.equal(tokenReq.query, "");
  assert.deepEqual(tokenReq.body, { device_code: s.deviceCode });
  assert.ok(!stub.requests.some((x) => x.path === "/auth/status" && x.query.includes(s.userCode)));

  await sleep(100);
  assert.ok(!webLog.includes(secret), "no log line carries the device_code");
  assert.ok(!webLog.includes(jwt), "no log line carries the jwt");
});

test("hosted: an expired or invalid sign-in ends the attempt", async () => {
  resetStub();
  const a = await openAuthorize();
  stub.sessions.get(onlySession().userCode).state = "expired";
  assert.equal((await poll(a.sid, a.bind)).json.status, "expired");

  resetStub();
  const b = await openAuthorize();
  stub.sessions.clear();
  assert.equal((await poll(b.sid, b.bind)).json.status, "expired");
});

test("hosted: an API without device start falls back, with one log line", async () => {
  resetStub({ deviceStart: false });
  const before = webLog.split("\n").filter((l) => /device sign-in is not available/.test(l)).length;
  const a = await openAuthorize();
  assert.equal(a.status, 200);
  const code = a.html.match(/auth\/login\?code=([0-9a-f-]{36})/)?.[1];
  assert.ok(code, "the login link carries a client-chosen code");
  assert.equal((await poll(a.sid, a.bind)).json.status, "pending", "a 404 status read is still 'not started'");
  const jwt = newJwt("hosted-legacy");
  stub.legacy.set(code, { state: "authenticated", jwt });
  await sleep(1100);
  assert.equal((await poll(a.sid, `${a.bind}; cloudgrid_session=${jwt}`)).json.status, "ready");
  await sleep(100);
  const afterCount = webLog.split("\n").filter((l) => /device sign-in is not available/.test(l)).length;
  assert.equal(afterCount - before, 1, "exactly one log line");
  assert.ok(!webLog.includes(jwt));
});
