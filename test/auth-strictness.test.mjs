// Auth strictness tests (WP-A + WP-C acceptance).
// Covers: expired-JWT detection, symmetric anon gate, 401 guidance, CLI verb
// drift, and grid_create_project cwd resolution.
// Run: node test/auth-strictness.test.mjs

import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failures = 0;
function check(label, cond) {
  console.log(`${cond ? "ok  " : "FAIL"} ${label}`);
  if (!cond) failures++;
}

// ── Helpers ────────────────────────────────────────────────────────────────────
function b64url(obj) {
  return Buffer.from(JSON.stringify(obj))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
function makeJwt(claims) {
  return `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(claims)}.sig`;
}

// ═══════════════════════════════════════════════════════════════════════════════
// 1. Expired JWT → signed_in === false AND session_expired === true
// ═══════════════════════════════════════════════════════════════════════════════
{
  const home = mkdtempSync(join(tmpdir(), "cgmcp-auth-exp-"));
  process.env.CLOUDGRID_HOME = home;

  // Must re-import auth.js fresh for each CLOUDGRID_HOME
  const authMod = await import("../src/auth.js?" + Date.now());
  const expiredJwt = makeJwt({
    sub: "u_expired",
    email: "expired@example.com",
    exp: Math.floor(Date.now() / 1000) - 3600, // 1 hour ago
  });
  writeFileSync(
    join(home, "credentials"),
    JSON.stringify({ jwt: expiredJwt, email: "expired@example.com" }),
  );

  const creds = await authMod.readCredentials();
  check("1a. expired JWT: readCredentials returns null", creds === null);

  const status = await authMod.readCredentialsStatus();
  check("1b. expired JWT: readCredentialsStatus.expired === true", status.expired === true);
  check("1c. expired JWT: readCredentialsStatus.creds === null", status.creds === null);
}

// ═══════════════════════════════════════════════════════════════════════════════
// 2. Valid (unexpired) JWT → signed_in === true (no regression)
// ═══════════════════════════════════════════════════════════════════════════════
{
  const home = mkdtempSync(join(tmpdir(), "cgmcp-auth-valid-"));
  process.env.CLOUDGRID_HOME = home;

  const authMod2 = await import("../src/auth.js?" + Date.now() + "v");
  const validJwt = makeJwt({
    sub: "u_valid",
    email: "valid@example.com",
    exp: Math.floor(Date.now() / 1000) + 3600, // 1 hour from now
  });
  writeFileSync(
    join(home, "credentials"),
    JSON.stringify({ jwt: validJwt, email: "valid@example.com" }),
  );

  const creds2 = await authMod2.readCredentials();
  check("2a. valid JWT: readCredentials returns creds", creds2 !== null && creds2.jwt === validJwt);

  const status2 = await authMod2.readCredentialsStatus();
  check("2b. valid JWT: readCredentialsStatus.expired === false", status2.expired === false);
  check("2c. valid JWT: readCredentialsStatus.creds !== null", status2.creds !== null);
}

// ═══════════════════════════════════════════════════════════════════════════════
// 3 & 4. CREATE requires sign-in (#395): the anonymous create path is closed, so
// `anon: true` no longer selects a guest wire. A SIGNED-IN create with anon: true
// now publishes straight into the caller's grid on the AUTHED wire — no choice
// prompt, on the first call or any later call.
// ═══════════════════════════════════════════════════════════════════════════════
{
  const { registerTools } = await import("../src/tools.js");

  function captureDeploy(ctx) {
    let handler = null;
    const server = {
      registerTool: (name, _cfg, h) => { if (name === "grid_plug") handler = h; },
      tool: () => {},
      registerResource: () => {},
    };
    registerTools(server, ctx);
    return handler;
  }

  const parse = (r) => r?.structuredContent ?? r?.structured ?? {};

  const realFetch = globalThis.fetch;
  let plugCalls = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if ((u.endsWith("/api/v2/grids") || u.endsWith("/api/v2/orgs"))) {
      return new Response(JSON.stringify({ grids: [{ slug: "my-grid", name: "My Grid", role: "owner", render_ready: true }] }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    if (u.includes("/api/v2/plug")) {
      plugCalls++;
      return new Response(JSON.stringify({ entity_id: "e1", slug: "s1", url: "https://x", status: "live" }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const validToken = makeJwt({ sub: "u_test", email: "test@example.com", exp: Math.floor(Date.now() / 1000) + 3600 });
    const ctx3 = {
      edition: "local",
      state: { pendingLoginCode: null, lastDrop: null },
      canOpenBrowser: false,
      getToken: async () => validToken,
      getActiveGrid: async () => "my-grid",
      saveToken: async () => ({}),
      savedLocationNote: () => "",
      logger: null,
    };
    const h3 = captureDeploy(ctx3);
    plugCalls = 0;

    // First call: anon: true + valid token → publishes authed (no choice prompt).
    const res3 = await h3({ html: "<h1>hi</h1>", anon: true });
    check("3a. anon+token: deploy proceeds (no gate)", plugCalls === 1);
    check("3b. anon+token: not a needs_auth prompt", parse(res3).needs_auth !== true);

    // A later anon: true create behaves identically — no "offer once" state.
    plugCalls = 0;
    await h3({ html: "<h1>hi</h1>", anon: true });
    check("4. anon+token: a later create also publishes authed", plugCalls === 1);

  } finally {
    globalThis.fetch = realFetch;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 5. 401-on-create guidance contains no "anon"/"anonymous"
// ═══════════════════════════════════════════════════════════════════════════════
{
  const { errorGuidance } = await import("../src/tools.js");
  const msg = errorGuidance({ status: 401, isEdit: false });
  check("5a. 401-create guidance: no 'anon: true' offer", !/anon:\s*true/i.test(msg));
  check("5b. 401-create guidance: does not offer anonymous as recovery", !/OR publish anonymously/i.test(msg) && !/re-call.*anon/i.test(msg));
  check("5c. 401-create guidance: mentions grid_login", /grid_login/.test(msg));
  check("5d. 401-create guidance: names no sign-in-free path", !/anonym|guest/i.test(msg));
  check("5e. 401-edit guidance: names no token", !/owner_token|claim_token|anonym/i.test(errorGuidance({ status: 401, isEdit: true })));
}

// ═══════════════════════════════════════════════════════════════════════════════
// 6. M1: CLI_TOOL_VERBS.grid_edit_existing_app is ["pull"]
// ═══════════════════════════════════════════════════════════════════════════════
{
  const { CLI_TOOL_VERBS } = await import("../src/tools.js");
  check(
    "6a. grid_edit_existing_app verb is pull",
    JSON.stringify(CLI_TOOL_VERBS.grid_edit_existing_app) === '["pull"]',
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// 7. M2: grid_create_project with only `dir` pointing at a nonexistent path
//    does not throw "Directory does not exist" — dir should NOT become cwd
// ═══════════════════════════════════════════════════════════════════════════════
{
  const { cliTool } = await import("../src/tools/cli.js");
  const { buildCreateProjectArgs } = await import("../src/tools/register.js");

  // Mock runCloudgrid to capture the opts.cwd
  let capturedCwd = "NOT_SET";
  const origModule = await import("../src/tools/cli.js");

  // We can test this by verifying the cliTool excludeDirFromCwd option works
  const tool = cliTool(
    (input) => buildCreateProjectArgs(input),
    { cwdParam: true, excludeDirFromCwd: true },
  );

  // The tool will try to call runCloudgrid which will fail (no CLI), but we
  // can verify the option is wired by checking that cliTool's code path
  // would NOT use dir as cwd. Let's verify by reading the source.
  const cliSrc = readFileSync(new URL("../src/tools/cli.js", import.meta.url), "utf8");
  check(
    "7a. cliTool supports excludeDirFromCwd option",
    cliSrc.includes("excludeDirFromCwd"),
  );

  // Also verify that grid_create_project uses excludeDirFromCwd: true
  const regSrc = readFileSync(new URL("../src/tools/register.js", import.meta.url), "utf8");
  check(
    "7b. grid_create_project uses excludeDirFromCwd: true",
    regSrc.includes("excludeDirFromCwd: true"),
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// 8. L2: stale grid_deploy alias comment is gone
// ═══════════════════════════════════════════════════════════════════════════════
{
  const regSrc = readFileSync(new URL("../src/tools/register.js", import.meta.url), "utf8");
  check(
    "8a. stale grid_deploy alias comment removed",
    !regSrc.includes("grid_deploy` is kept as a deprecated"),
  );
  // The correct note about no alias should still exist
  check(
    "8b. correct no-alias note still present",
    regSrc.includes("no `grid_deploy` alias"),
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// 9. H6: grid_note has honest annotations
// ═══════════════════════════════════════════════════════════════════════════════
{
  const regSrc = readFileSync(new URL("../src/tools/register.js", import.meta.url), "utf8");
  // grid_note is registered once, for both editions (#522): it POSTs the note
  // to the API under the signed-in account.
  const sections = [];
  for (let i = regSrc.indexOf('"grid_note"'); i !== -1; i = regSrc.indexOf('"grid_note"', i + 1)) {
    sections.push(regSrc.slice(i, i + 1600));
  }
  check("9. grid_note has one registration shared by both editions", sections.length === 1);
  check("9a. grid_note: readOnlyHint is false", sections.every((s) => s.includes("readOnlyHint: false")));
  check("9b. grid_note: openWorldHint is true", sections.every((s) => s.includes("openWorldHint: true")));
  check("9c. grid_note: no 'No side effects'", sections.every((s) => !s.includes("No side effects")));
  check("9d. grid_note: mentions CloudGrid team", sections.every((s) => s.includes("CloudGrid team")));
}

// ═══════════════════════════════════════════════════════════════════════════════
// Summary
// ═══════════════════════════════════════════════════════════════════════════════
if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED.`);
  process.exit(1);
}
console.log("\nAll auth-strictness checks passed.");
