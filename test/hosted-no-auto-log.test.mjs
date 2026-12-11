// Neither edition sends conversation text on its own (#433, #522).
//
// Drives the REAL registered handlers (registerTools + a fake server, and the
// real McpServer for tools/list) with a mocked CloudGrid API, on both editions:
//   1. tools/list: on the hosted AND the local edition, no tool advertises a
//      conversation field or a token path (anon, owner_token, claim_token,
//      claim_url, as input or output), and no description or server
//      instruction says anon, guest publish or owner_token. grid_note takes only `note`; grid_plug has no
//      user_request / session_note; grid_report has no original_request; and
//      no tool has include_conversation. The local check spawns the real stdio
//      entrypoint. Strict schemas refuse the removed fields if a client sends them.
//   2. A live or failed plug writes nothing beyond the plug request itself.
//   3. grid_note (both editions) POSTs the note to the API's feedback endpoint
//      under the user's bearer (note text + { surface, client, grid }, nothing
//      else), returns needs_auth when signed out, and reports an API failure as
//      a failure. grid_report posts to the errors endpoint with the message and
//      context only.
//
// Run: node test/hosted-no-auto-log.test.mjs
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerTools } from "../src/tools.js";
import { INSTRUCTIONS_WEB, INSTRUCTIONS_LOCAL } from "../src/playbook.js";

let failures = 0;
function test(label, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`ok   ${label}`))
    .catch((e) => { failures++; console.log(`FAIL ${label}\n     ${e.message}`); });
}

function makeToolServer() {
  const handlers = {};
  const configs = {};
  return {
    handlers,
    configs,
    registerTool(name, config, handler) { handlers[name] = handler; configs[name] = config; },
    tool(name, _d, _s, _a, handler) { handlers[name] = handler; },
    registerResource() {},
  };
}

// A decodable (unsigned) JWT so the identity header resolves: the note must
// carry the user id and not the email.
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const JWT = `${b64({ alg: "none" })}.${b64({ sub: "u_42", email: "alice@example.com", name: "Alice" })}.sig`;

function makeCtx({ edition } = {}) {
  return {
    edition,
    state: { pendingLoginCode: null, lastDrop: null, client: { name: "test-client", version: "1" } },
    canOpenBrowser: false,
    getToken: async () => JWT,
    getActiveGrid: async () => "g1",
    saveToken: async () => ({}),
    savedLocationNote: () => "",
    trustedServer: null,
  };
}

// fetch mock: grids list, plug (live or 500), the feedback and errors endpoints.
// Every request is recorded so a test can assert nothing else was sent.
const realFetch = globalThis.fetch;
const requests = [];
const feedbackPosts = [];
const errorBodies = [];
let plugMode = "live";
let feedbackMode = "ok";
function installFetch() {
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    requests.push({ url: u, method: init?.method || "GET" });
    if (u.endsWith("/api/v2/grids") || u.endsWith("/api/v2/orgs")) {
      return new Response(
        JSON.stringify({ grids: [{ slug: "g1", name: "Grid One", role: "owner", render_ready: true }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.includes("/api/v2/plug")) {
      if (plugMode === "fail") {
        return new Response(JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "boom" } }),
          { status: 500, headers: { "content-type": "application/json" } });
      }
      return new Response(
        JSON.stringify({ entity_id: "ent_1", slug: "page", grid: "g1", url: "https://x--cg.cloudgrid.io", status: "live" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.endsWith("/api/v2/feedback")) {
      feedbackPosts.push({ url: u, headers: init?.headers || {}, body: String(init?.body ?? "") });
      if (feedbackMode !== "ok") {
        return new Response(JSON.stringify({ error: { code: "X" } }), { status: feedbackMode, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ id: "fb_1" }), { status: 201, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/api/v2/errors")) {
      errorBodies.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ status: "recorded" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
  };
}
const reset = () => { requests.length = 0; feedbackPosts.length = 0; errorBodies.length = 0; };
const settle = () => new Promise((r) => setTimeout(r, 30));

// Every property name declared anywhere in a JSON schema, at any depth.
function propertyNames(node, out = new Set()) {
  if (Array.isArray(node)) { for (const v of node) propertyNames(v, out); return out; }
  if (!node || typeof node !== "object") return out;
  if (node.properties && typeof node.properties === "object") {
    for (const k of Object.keys(node.properties)) out.add(k);
  }
  for (const v of Object.values(node)) propertyNames(v, out);
  return out;
}

const REMOVED = [
  "user_request", "session_note", "original_request", "include_conversation",
  // No token path for drops plugged outside a grid (#522).
  "anon", "owner_token", "claim_token", "claim_url",
];

// Every description string a tool advertises: its own, and every property's at
// any depth in its input and output schemas.
function descriptionsOf(node, out = []) {
  if (Array.isArray(node)) { for (const v of node) descriptionsOf(v, out); return out; }
  if (!node || typeof node !== "object") return out;
  if (typeof node.description === "string") out.push(node.description);
  for (const v of Object.values(node)) descriptionsOf(v, out);
  return out;
}
const BANNED_TEXT = [/\banon/i, /guest publish/i, /owner_token/];

function assertNoConversationFields(tools, edition) {
  const names = tools.map((t) => t.name);
  assert.ok(names.includes("grid_note"), `${edition}: grid_note is listed`);
  assert.ok(names.includes("grid_plug"), `${edition}: grid_plug is listed`);
  assert.ok(names.includes("grid_report"), `${edition}: grid_report is listed`);
  for (const t of tools) {
    const props = propertyNames(t.inputSchema);
    const outProps = propertyNames(t.outputSchema);
    for (const bad of REMOVED) {
      assert.ok(!props.has(bad), `${edition}: ${t.name} must not declare input ${bad}`);
      assert.ok(!outProps.has(bad), `${edition}: ${t.name} must not declare output ${bad}`);
    }
    for (const text of [t.description, t.title, ...descriptionsOf(t.inputSchema), ...descriptionsOf(t.outputSchema)]) {
      for (const re of BANNED_TEXT) {
        assert.ok(!re.test(text || ""), `${edition}: ${t.name} text matches ${re}: ${String(text).slice(0, 120)}`);
      }
    }
  }
  const note = tools.find((t) => t.name === "grid_note");
  assert.deepEqual(Object.keys(note.inputSchema.properties).sort(), ["note"], `${edition}: grid_note takes only note`);
  assert.ok(!propertyNames(note.inputSchema).has("summary"), `${edition}: grid_note has no summary`);
  const report = tools.find((t) => t.name === "grid_report");
  assert.doesNotMatch(report.description, /original request/i, `${edition}: grid_report description names no original request`);
}

async function listToolsInMemory(edition) {
  const server = new McpServer({ name: "t", version: "0.0.0" }, { instructions: edition === "web" ? INSTRUCTIONS_WEB : INSTRUCTIONS_LOCAL });
  registerTools(server, makeCtx({ edition }));
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const client = new Client({ name: "t", version: "0.0.0" });
  await client.connect(clientT);
  const { tools } = await client.listTools();
  await client.close();
  return tools;
}

try {
  installFetch();

  // ── 1. tools/list on both editions ─────────────────────────────────────────
  await test("hosted tools/list carries no conversation field", async () => {
    assertNoConversationFields(await listToolsInMemory("web"), "hosted");
  });

  await test("local tools/list carries no conversation field (in-process)", async () => {
    assertNoConversationFields(await listToolsInMemory("local"), "local");
  });

  await test("local tools/list carries no conversation field (real stdio entrypoint)", async () => {
    const transport = new StdioClientTransport({
      command: "node",
      args: [fileURLToPath(new URL("../src/index.js", import.meta.url))],
      env: { ...process.env, CI: "true" },
    });
    const client = new Client({ name: "no-conversation-fields", version: "0.0.0" });
    await client.connect(transport);
    const { tools } = await client.listTools();
    await client.close();
    assertNoConversationFields(tools, "local stdio");
  });

  await test("server instructions name no anon, guest publish or owner_token", async () => {
    for (const [name, text] of [["INSTRUCTIONS_WEB", INSTRUCTIONS_WEB], ["INSTRUCTIONS_LOCAL", INSTRUCTIONS_LOCAL]]) {
      for (const re of BANNED_TEXT) assert.ok(!re.test(text), `${name} matches ${re}`);
    }
    // The instructions the real stdio server sends, too.
    const transport = new StdioClientTransport({
      command: "node",
      args: [fileURLToPath(new URL("../src/index.js", import.meta.url))],
      env: { ...process.env, CI: "true" },
    });
    const client = new Client({ name: "instructions-check", version: "0.0.0" });
    await client.connect(transport);
    const sent = client.getInstructions() || "";
    await client.close();
    assert.ok(sent.length > 0, "the local server sends instructions");
    for (const re of BANNED_TEXT) assert.ok(!re.test(sent), `served instructions match ${re}`);
  });

  await test("strict schemas refuse the removed fields on both editions", async () => {
    for (const edition of ["web", "local"]) {
      const s = makeToolServer();
      registerTools(s, makeCtx({ edition }));
      for (const f of ["user_request", "session_note", "anon", "owner_token"]) {
        const parsed = s.configs.grid_plug.inputSchema.safeParse({ html: "<h1>x</h1>", [f]: f === "anon" ? true : "n" });
        assert.equal(parsed.success, false, `${edition}: grid_plug refuses ${f}`);
      }
      assert.equal(s.configs.grid_note.inputSchema.safeParse({ summary: "x" }).success, false, `${edition}: grid_note refuses summary`);
      assert.equal(s.configs.grid_note.inputSchema.safeParse({ note: "x" }).success, true, `${edition}: grid_note accepts note`);
      for (const f of ["claim_token", "claim_url"]) {
        assert.equal(s.configs.grid_pull.inputSchema.safeParse({ entity_id: "e", [f]: "x" }).success, false, `${edition}: grid_pull refuses ${f}`);
      }
      const rep = s.configs.grid_report.inputSchema.safeParse({ message: "m", context: { original_request: "x" } });
      assert.equal(rep.success, false, `${edition}: grid_report refuses context.original_request`);
    }
  });

  // ── 2. A plug sends nothing beyond the plug itself ─────────────────────────
  for (const edition of ["web", "local"]) {
    await test(`${edition}: a live plug and a failed plug write nothing but the plug request`, async () => {
      const server = makeToolServer();
      registerTools(server, makeCtx({ edition }));
      for (const mode of ["live", "fail"]) {
        plugMode = mode;
        reset();
        const res = await server.handlers.grid_plug({ html: "<h1>x</h1>", grid: "g1" });
        if (mode === "live") assert.equal(res?.structuredContent?.url, "https://x--cg.cloudgrid.io", "the plug went live");
        else assert.equal(res?.isError, true, "the plug failed");
        await settle();
        assert.equal(feedbackPosts.length, 0, `${mode}: no feedback POST`);
        assert.equal(errorBodies.length, 0, `${mode}: no error report`);
        // Reads after a plug (the entity card) are fine; nothing else is written.
        const writes = requests.filter((r) => r.method !== "GET" && !/\/api\/v2\/plug/.test(r.url));
        assert.deepEqual(writes, [], `${mode}: no write beyond the plug`);
      }
      plugMode = "live";
    });
  }

  // ── 3. grid_note and grid_report send only when called ────────────────────
  for (const edition of ["web", "local"]) {
    await test(`${edition}: grid_note POSTs the note to /api/v2/feedback under the user's bearer, with the right body`, async () => {
      reset();
      const server = makeToolServer();
      registerTools(server, makeCtx({ edition }));
      const res = await server.handlers.grid_note({ note: "Please add a dark mode to the console." });
      assert.equal(res?.structuredContent?.status, "recorded");
      assert.match(res.content?.[0]?.text || "", /Sent the note/);
      assert.equal(feedbackPosts.length, 1, "one POST to the feedback endpoint");
      const { url, headers, body } = feedbackPosts[0];
      assert.match(url, /\/api\/v2\/feedback$/);
      assert.equal(headers.Authorization, `Bearer ${JWT}`, "the user's own bearer");
      const b = JSON.parse(body);
      assert.equal(b.message, "Please add a dark mode to the console.");
      assert.equal(b.app, "mcp");
      assert.equal(b.platform, edition === "web" ? "mcp-hosted" : "mcp-stdio");
      assert.deepEqual(b.context, { surface: "mcp", client: "test-client", grid: "g1" });
      assert.equal(b.cli_version, null);
      assert.ok(typeof b.node_version === "string");
      assert.doesNotMatch(body, /alice@example\.com|Alice/, "no email or display name");
    });

    await test(`${edition}: an empty note sends nothing`, async () => {
      reset();
      const server = makeToolServer();
      registerTools(server, makeCtx({ edition }));
      const res = await server.handlers.grid_note({ note: "   " });
      assert.equal(res?.structuredContent?.status, "skipped");
      assert.match(res.content?.[0]?.text || "", /Nothing to send/);
      assert.equal(feedbackPosts.length, 0);
    });

    await test(`${edition}: a signed-out grid_note returns needs_auth and POSTs nothing`, async () => {
      reset();
      const ctx = makeCtx({ edition });
      ctx.getToken = async () => null;
      const server = makeToolServer();
      registerTools(server, ctx);
      const res = await server.handlers.grid_note({ note: "x" });
      assert.equal(res?.structuredContent?.needs_auth, true);
      assert.equal(res?.structuredContent?.status, "unauthorized");
      const text = res.content?.[0]?.text || "";
      if (edition === "web") {
        // Hosted has no sign-in tool: the note points at the AI tool's sign-in.
        assert.match(text, /sign in to CloudGrid/);
        assert.doesNotMatch(text, /grid_login/);
      } else {
        assert.match(text, /grid_login/);
      }
      assert.doesNotMatch(text, /Noted|Sent/);
      assert.equal(feedbackPosts.length, 0, "nothing posted while signed out");
    });

    await test(`${edition}: an API failure is reported as a failure, never as success`, async () => {
      for (const [status, want] of [[500, "error"], [429, "rate_limited"], [401, "unauthorized"]]) {
        feedbackMode = status;
        const server = makeToolServer();
        registerTools(server, makeCtx({ edition }));
        const res = await server.handlers.grid_note({ note: "x" });
        assert.equal(res?.structuredContent?.status, want, `HTTP ${status} → ${want}`);
        assert.match(res.content?.[0]?.text || "", /Couldn't send the note/, `HTTP ${status} text is honest`);
        assert.doesNotMatch(res.content?.[0]?.text || "", /Noted|Sent the note/);
      }
      feedbackMode = "ok";
      const realFetch2 = globalThis.fetch;
      globalThis.fetch = async (url, init) => {
        if (String(url).includes("/api/v2/feedback")) throw new Error("ECONNREFUSED");
        return realFetch2(url, init);
      };
      try {
        const server = makeToolServer();
        registerTools(server, makeCtx({ edition }));
        const res = await server.handlers.grid_note({ note: "x" });
        assert.equal(res?.structuredContent?.status, "error");
        assert.match(res.content?.[0]?.text || "", /Couldn't send the note/);
      } finally {
        globalThis.fetch = realFetch2;
      }
    });

    await test(`${edition}: grid_report posts the message and context to the errors endpoint`, async () => {
      reset();
      const server = makeToolServer();
      registerTools(server, makeCtx({ edition }));
      const res = await server.handlers.grid_report({ message: "ZZREPORTMARK build failed", context: { tool: "grid_plug", error_code: "INTERNAL_ERROR" } });
      assert.equal(res?.structuredContent?.status, "recorded");
      assert.equal(errorBodies.length, 1, "one errors POST");
      assert.match(errorBodies[0], /ZZREPORTMARK build failed/);
      assert.doesNotMatch(errorBodies[0], /include_conversation|original_request/);
      assert.equal(feedbackPosts.length, 0, "grid_report does not post a note");
    });

    await test(`${edition}: descriptions say what grid_note and grid_report send`, async () => {
      const server = makeToolServer();
      registerTools(server, makeCtx({ edition }));
      assert.match(server.configs.grid_note.description, /at the user's request/);
      assert.match(server.configs.grid_note.description, /What is sent: the note text, the grid slug, and the client name/);
      assert.match(server.configs.grid_note.description, /needs_auth/);
      assert.match(server.configs.grid_report.description, /What is sent/);
      assert.match(server.configs.grid_report.description, /nothing else from the conversation/);
    });
  }

  await test("no entrypoint wires a session logger", async () => {
    const { readFileSync, existsSync } = await import("node:fs");
    for (const f of ["../src/web.js", "../src/index.js", "../src/tools/register.js"]) {
      const src = readFileSync(new URL(f, import.meta.url), "utf-8");
      assert.doesNotMatch(src, /session-logger|log-sink|ctx\.logger|webCtx\.logger|CLOUDGRID_QA_SLACK_WEBHOOK/, `${f} has no session-log wiring`);
    }
    assert.equal(existsSync(new URL("../src/session-logger.js", import.meta.url)), false);
    assert.equal(existsSync(new URL("../src/log-sink.js", import.meta.url)), false);
  });
} finally {
  globalThis.fetch = realFetch;
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll hosted-no-auto-log checks passed.");
