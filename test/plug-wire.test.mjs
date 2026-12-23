// Offline unit test for the unified plug wire contract (0.7.0 / spec v2).
// Mocks global fetch and asserts EXACTLY what runPlug puts on the wire — both via
// the inline `html` single-file path (the folded-in old drop behavior) and via
// `artifact_files`:
//   - create: no target_entity_id; signed out, nothing is sent.
//   - re-plug: target_entity_id → the same entity is updated in place.
//   - authed re-plug: Authorization + target_entity_id + a cloudgrid.yaml part
//     (the authed update path requires one on the wire).
//   - explicit target_entity_id semantics; 409 EDIT_REJECTED surfaces an error
//     (never a silent create).
//   - url consumption: server `url` verbatim; client composition fallback only
//     when the server left it empty.
// Run: node test/plug-wire.test.mjs

import { runPlug, resolvePlugUrl, parseManifestName, scanInlineSecrets } from "../src/tools.js";

let failures = 0;
function check(label, cond) {
  console.log(`${cond ? "ok  " : "FAIL"} ${label}`);
  if (!cond) failures++;
}

// Hostnames of every http(s) URL in free text, parsed rather than substring-
// matched, so an assertion about a host cannot pass on a lookalike.
function urlHostsIn(text) {
  const hosts = [];
  for (const [raw] of String(text ?? "").matchAll(/https?:\/\/[^\s"'<>)\]]+/g)) {
    try {
      hosts.push(new URL(raw).hostname);
    } catch {
      /* not a URL */
    }
  }
  return hosts;
}

function makeCtx({ token = null, edition = "web" } = {}) {
  return {
    edition,
    state: { pendingLogin: null, lastDrop: null },
    canOpenBrowser: false,
    getToken: async () => token,
    getActiveGrid: async () => null,
    saveToken: async () => ({}),
    savedLocationNote: () => "",
    trustedServer: null,
    // Tiny poll budgets: the confirm-before-live poll must not sleep in tests.
    deployPollBudgetMs: 20,
    deployPollIntervalMs: 5,
  };
}

// fetch mock: record {url, headers, form}; reply from a queue.
const calls = [];
let replies = [];
const realFetch = globalThis.fetch;
// #481: a re-plug reads the target's kind first (GET inspiration read, then the
// runtime card). These queue-driven cases do not model it: answer those reads
// 404 (kind unknown, the re-plug goes ahead as before) without taking a queued
// reply.
const isKindRead = (url, opts) => (opts.method || "GET") === "GET" && /\/api\/v2\/(inspirations\/[^/?]+|runtimes\/[^/?]+\/card)$/.test(String(url));
globalThis.fetch = async (url, opts = {}) => {
  const form = opts.body instanceof FormData ? opts.body : null;
  calls.push({ url: String(url), headers: opts.headers || {}, form, method: opts.method });
  const next = isKindRead(url, opts) ? { status: 404, body: {} } : replies.shift() ?? { status: 200, body: {} };
  return new Response(JSON.stringify(next.body), {
    status: next.status,
    headers: { "content-type": "application/json", ...(next.headers || {}) },
  });
};

// The last plug POST. #473: an authed plug may follow its POST with a
// visibility read-back GET, so "last call" means the last /api/v2/plug call.
const lastCall = () => [...calls].reverse().find((c) => c.url.endsWith("/api/v2/plug"));
// The confirm-before-live poll appends form-less GETs after a building plug —
// artifact assertions must read the last call that actually carried FormData.
const lastFormCall = () => [...calls].reverse().find((c) => c.form);
const formField = (name) => {
  const v = lastFormCall()?.form?.get(name);
  return typeof v === "string" ? v : v ? "<file>" : null;
};

try {
  // ── resolvePlugUrl: server url wins; composition is fallback-only ──────────
  check(
    "resolvePlugUrl prefers the server url",
    resolvePlugUrl({ url: "https://x--flat.cloudgrid.io", slug: "x", grid: "flat" }) ===
      "https://x--flat.cloudgrid.io",
  );
  check(
    "resolvePlugUrl falls back to client composition when url is empty",
    resolvePlugUrl({ url: "", slug: "s1", grid: null }) === "https://s1--guest.cloudgrid.io/",
  );
  // Runtime (app/agent) fallback composes the FLAT platform host, never the
  // retired nested `<slug>.<grid>.cloudgrid.io` shape (the nested host has no
  // cert/ingress under the `*.cloudgrid.io` wildcard, so it dead-ends at a TLS
  // error). Guards issue #244.
  {
    const runtimeUrl = resolvePlugUrl({
      url: "",
      slug: "web",
      grid: "atomic",
      detection: { kind: "app" },
    });
    check(
      "resolvePlugUrl composes the flat runtime host (not the dead nested shape)",
      runtimeUrl === "https://web--atomic.cloudgrid.io",
    );
    check(
      "resolvePlugUrl never emits the retired nested runtime host",
      new URL(runtimeUrl).hostname !== "web.atomic.cloudgrid.io",
    );
  }

  // ── Signed out: nothing is published, create or re-plug (#522) ────────────
  // Every plug rides the signed-in account. There is no token-based wire: a
  // signed-out create or re-plug errors client-side and makes no network call.
  for (const [label, input] of [
    ["create", { html: "<h1>x</h1>" }],
    ["re-plug", { html: "<h1>x</h1>", target_entity_id: "ent-9" }],
    ["re-plug with a stray owner_token", { html: "<h1>x</h1>", target_entity_id: "ent-9", owner_token: "tok-X" }],
    ["create with a stray anon: true", { html: "<h1>x</h1>", anon: true }],
  ]) {
    const before = calls.length;
    let err = null;
    try {
      await runPlug(makeCtx(), input);
    } catch (e) {
      err = e;
    }
    check(`signed-out ${label} errors with a sign-in message`, err !== null && /needs a signed-in CloudGrid account/.test(err.message ?? ""));
    check(`signed-out ${label} names no token`, !/owner_token|claim/.test(err?.message ?? ""));
    check(`signed-out ${label} makes no network call`, calls.length === before);
  }

  // A stray owner_token from an old client never rides the wire on a signed-in re-plug.
  {
    const ctxStray = makeCtx({ token: "jwt-s", edition: "local" });
    ctxStray.getActiveGrid = async () => "atomic";
    replies = [
      { status: 202, body: { entity_id: "ent-s", slug: "ss", grid: "atomic", url: "https://ss--atomic.cloudgrid.io/", owner_token: "tok-S", claim_url: "https://x/claim?token=tok-S", status: "live" } },
    ];
    const r = await runPlug(ctxStray, { html: "<h1>v</h1>", target_entity_id: "ent-s", owner_token: "tok-old" });
    check("signed-in re-plug sends no owner_token part", formField("owner_token") === null);
    check("signed-in re-plug sends Authorization", lastCall().headers.Authorization === "Bearer jwt-s");
    check("result carries no owner_token / claim_url", !("owner_token" in r.structured) && !("claim_url" in r.structured) && !("claim_message" in r.structured));
    check("session state keeps no owner_token", !("owner_token" in (ctxStray.state.lastDrop || {})));
  }

  // 409 EDIT_REJECTED on a re-plug → clear error, never a silent create.
  {
    const ctx409 = makeCtx({ token: "jwt-409", edition: "local" });
    ctx409.getActiveGrid = async () => "atomic";
    replies = [
      { status: 409, body: { error: { code: "EDIT_REJECTED", message: "This inspiration can no longer be edited in place." } } },
    ];
    let editErr = null;
    try {
      await runPlug(ctx409, { html: "<h1>v4</h1>", target_entity_id: "ent-1" });
    } catch (e) {
      editErr = e;
    }
    check("409 EDIT_REJECTED surfaces an error (no silent create)", editErr !== null);
    check("409 error explains the entity cannot be updated", (editErr?.message ?? "").includes("cannot be updated right now"));
  }

  // ── html authed create → authed re-plug ─────────────────────────────────────
  // Local edition with a resolvable active grid (the normal case): the re-plug
  // header comes straight from the active grid, so the #296 entity-derive never
  // fires. The derive path (no active grid) is covered in plug-grid-derive.test.
  const authedCtx = makeCtx({ token: "jwt-1", edition: "local" });
  authedCtx.getActiveGrid = async () => "atomic";
  replies = [
    { status: 202, body: { entity_id: "ent-3", slug: "s3", grid: "atomic", url: "https://atomic.cloudgrid.io/s3", status: "live" } },
  ];
  const a1 = await runPlug(authedCtx, { html: "<h1>v1</h1>" });
  check("html authed create sends Authorization", lastCall().headers.Authorization === "Bearer jwt-1");
  check("html authed create sends NO target", formField("target_entity_id") === null);
  check("html authed create sends NO cloudgrid.yaml part", lastCall().form?.get("cloudgrid.yaml") === null);
  check("html authed create surfaces entity_id", a1.structured.entity_id === "ent-3");
  check("html authed create carries no owner_token", !("owner_token" in a1.structured));

  replies = [
    { status: 202, body: { entity_id: "ent-3", slug: "s3", grid: "atomic", url: "https://atomic.cloudgrid.io/s3", status: "live" } },
  ];
  const a2 = await runPlug(authedCtx, { html: "<h1>v2</h1>", target_entity_id: "ent-3" });
  check("html authed re-plug targets the same entity", formField("target_entity_id") === "ent-3");
  check("html authed re-plug keeps Authorization", lastCall().headers.Authorization === "Bearer jwt-1");
  check("html authed re-plug attaches the required cloudgrid.yaml part", lastCall().form?.get("cloudgrid.yaml") !== null);
  check("html authed re-plug says Updated in place + same URL", /Updated in place/.test(a2.text) && a2.structured.url === "https://atomic.cloudgrid.io/s3");
  // #321: an edit/re-plug points the user at their grid (console) too — the app
  // URL alone leaves the most common follow-up with no way back to the grid.
  check("edit → console line is an imperative pointing at THEIR grid (#359)", a2.text.includes("Give the user this link so they can see and manage all their apps in their grid") && a2.text.includes("https://my.cloudgrid.io/home?grid=atomic"));
  check("edit → console_url is the grid-specific link (#355)", a2.structured.console_url === "https://my.cloudgrid.io/home?grid=atomic");
  // Regression guard: the visibility ask stays a NEW-deploy-only prompt. It must
  // NOT fire on a re-plug (re-asking who can open the app on every edit is the
  // regression this split invites). Passes before AND after the change.
  check("edit → does NOT re-ask the visibility question", !/ASK the user who should be able to open this/.test(a2.text));
  check("edit → offers no visibility options", a2.structured.visibility_options === undefined);

  // Server url empty → client composition fallback.
  replies = [
    { status: 202, body: { entity_id: "ent-3", slug: "s3", grid: "atomic", url: "", status: "live", detection: { kind: "inspiration" } } },
  ];
  const a3 = await runPlug(authedCtx, { html: "<h1>v3</h1>" });
  check("empty server url falls back to client composition", a3.structured.url === "https://s3--atomic.cloudgrid.io/");

  // ── new deploy → the MCP surfaces visibility for the agent to ASK the user;
  //    it never sets visibility silently (no auto-PATCH). Applies to every new
  //    create — inspiration and app, web and local.
  {
    const webAuthed = makeCtx({ token: "jwt-web", edition: "web" });
    webAuthed.getActiveGrid = async () => "acme";
    const before = calls.length;
    replies = [
      { status: 201, body: { entity_id: "ent-w", slug: "sw", grid: "acme", url: "https://acme.cloudgrid.io/sw", status: "live", visibility: "org" } },
    ];
    const w = await runPlug(webAuthed, { html: "<h1>hosted share</h1>" });
    const plugPost = calls
      .slice(before)
      .find((c) => c.url.endsWith("/api/v2/plug") && c.method === "POST");
    const patch = calls
      .slice(before)
      .find((c) => c.url.includes("/api/v2/inspirations/") && c.method === "PATCH");
    check("web authed html create posts to /plug with Authorization", Boolean(plugPost) && plugPost.headers.Authorization === "Bearer jwt-web");
    check("new deploy → visibility is NOT set silently (no PATCH)", !patch);
    check("new deploy → reports the server's current visibility (legacy org folds to grid)", w.structured.current_visibility === "grid" && /Who can open it: Grid: everyone in your grid can open it\./.test(w.text));
    // Two-axis model: the offered set is the three current modes (private, grid,
    // link) — retired values (org, authenticated, space-as-mode) are display-only
    // and must NOT be offered as choices.
    check("new deploy → offers the Decision-060 option set (private/grid/link, no retired values)",
      Array.isArray(w.structured.visibility_options) &&
      ["private", "grid", "link"].every((v) => w.structured.visibility_options.some((o) => o.value === v)) &&
      !w.structured.visibility_options.some((o) => ["org", "authenticated", "space"].includes(o.value)));
    check("new deploy → instructs the agent to ASK then grid_visibility", /ASK the user who should be able to open this/.test(w.text) && /grid_visibility/.test(w.text));
    check("new deploy → with no answer it keeps the whole-grid default, never private",
      w.text.includes("If the user does not answer, make no grid_visibility call: it keeps the visibility it has now (Everyone in your grid).") &&
      !/most private|set it to private/i.test(w.text));
    check("web authed html create → says Your app is live", /Your app is live/.test(w.text));
    // #321 finding 3: guard the create path too. Inverting the gate to
    // `isEdit && data.entity_id` would keep the edit assertions green while
    // silently dropping the console line from NEW deploys — this catches that.
    check("new deploy → console line is an imperative + grid-specific console_url (#355/#359)", w.text.includes("Give the user this link so they can see and manage all their apps in their grid") && w.structured.console_url === "https://my.cloudgrid.io/home?grid=acme");
  }

  // A runtime app create ALSO gets the visibility ask (universal, not auto-set).
  {
    const webApp = makeCtx({ token: "jwt-app", edition: "web" });
    webApp.getActiveGrid = async () => "acme";
    const before = calls.length;
    replies = [
      { status: 202, body: { entity_id: "ent-app", slug: "app1", grid: "acme", url: "https://app1.acme.cloudgrid.io", status: "live", detection: { kind: "app" } } },
    ];
    const wa = await runPlug(webApp, { artifact_files: [{ path: "index.html", content: "<h1>x</h1>" }], hints: { kind: "app" } });
    const patch = calls
      .slice(before)
      .find((c) => c.url.includes("/api/v2/inspirations/") && c.method === "PATCH");
    check("app create → no silent visibility PATCH", !patch);
    check("app create → also offers options + asks", Array.isArray(wa.structured.visibility_options) && /ASK the user who should be able to open this/.test(wa.text));
  }

  // ── runPlug: artifact_files wire (hosted) ──────────────────────────────────
  const plugCtx = makeCtx({ token: "jwt-p" });
  plugCtx.getActiveGrid = async () => "acme";
  replies = [
    {
      status: 201,
      body: { entity_id: "ent-4", slug: "s4", grid: "acme", url: "https://s4--acme.cloudgrid.io/", status: "live" },
    },
  ];
  const p1 = await runPlug(plugCtx, {
    artifact_files: [
      { path: "index.html", content: "<h1>hi</h1>" },
      { path: "img.png", content: Buffer.from("PNG").toString("base64"), encoding: "base64" },
    ],
    hints: { kind: "inspiration" },
  });
  {
    const parts = lastCall().form.getAll("artifact");
    check("plug create uploads every artifact_files entry", parts.length === 2);
    check("plug create decodes base64 entries", (await parts[1].arrayBuffer()).byteLength === 3);
    check("plug create sends the kind hint (create wire)", formField("kind_hint") === "inspiration");
    check("plug create sends no target", formField("target_entity_id") === null);
    check("plug returns the re-plug handle", p1.structured.entity_id === "ent-4");
  }

  // Authed re-plug via runPlug: yaml part required on the authed update wire.
  const plugAuthed = makeCtx({ token: "jwt-2", edition: "local" });
  plugAuthed.getActiveGrid = async () => "atomic"; // resolvable grid → no #296 derive
  replies = [
    { status: 202, body: { entity_id: "ent-5", slug: "s5", grid: "atomic", url: "https://atomic.cloudgrid.io/s5", status: "live" } },
  ];
  await runPlug(plugAuthed, {
    artifact_files: [{ path: "index.html", content: "<h1>v2</h1>" }],
    target_entity_id: "ent-5",
  });
  check("plug authed re-plug sends Authorization", lastCall().headers.Authorization === "Bearer jwt-2");
  check("plug authed re-plug attaches the cloudgrid.yaml part", lastCall().form.get("cloudgrid.yaml") !== null);
  check("plug authed re-plug sends no owner_token", formField("owner_token") === null);

  // ── Re-plug with cloudgrid.yaml in artifact_files (no explicit param) (#314) ─
  // When the caller puts cloudgrid.yaml inside artifact_files but omits the
  // separate cloudgrid_yaml parameter, the re-plug path must still send the
  // manifest part.
  {
    const ctx314 = makeCtx({ token: "jwt-314", edition: "local" });
    ctx314.getActiveGrid = async () => "atomic";
    replies = [
      { status: 202, body: { entity_id: "ent-314", slug: "s314", grid: "atomic", url: "https://atomic.cloudgrid.io/s314", status: "live" } },
    ];
    await runPlug(ctx314, {
      artifact_files: [
        { path: "index.html", content: "<h1>app</h1>" },
        { path: "cloudgrid.yaml", content: "name: my-app\nservices:\n  web:\n    type: node\n" },
      ],
      target_entity_id: "ent-314",
    });
    const yamlPart = lastFormCall()?.form?.get("cloudgrid.yaml");
    check("#314: re-plug with manifest in artifact_files sends cloudgrid.yaml part", yamlPart !== null);
    const yamlText = typeof yamlPart === "string" ? yamlPart : yamlPart ? await yamlPart.text() : "";
    check("#314: re-plug manifest part contains the artifact content", yamlText.includes("my-app"));
  }

  // Explicit cloudgrid_yaml param takes precedence over artifact_files entry.
  {
    const ctxPrec = makeCtx({ token: "jwt-prec", edition: "local" });
    ctxPrec.getActiveGrid = async () => "atomic";
    replies = [
      { status: 202, body: { entity_id: "ent-prec", slug: "sprec", grid: "atomic", url: "https://atomic.cloudgrid.io/sprec", status: "live" } },
    ];
    await runPlug(ctxPrec, {
      artifact_files: [
        { path: "index.html", content: "<h1>app</h1>" },
        { path: "cloudgrid.yaml", content: "name: from-artifacts\n" },
      ],
      cloudgrid_yaml: "name: from-param\n",
      target_entity_id: "ent-prec",
    });
    const yamlPart = lastFormCall()?.form?.get("cloudgrid.yaml");
    const yamlText = typeof yamlPart === "string" ? yamlPart : yamlPart ? await yamlPart.text() : "";
    check("#314: explicit cloudgrid_yaml param wins over artifact_files entry", yamlText.includes("from-param"));
  }

  // Edit without any authorization → client-side error, no call.
  const plugBare = makeCtx();
  const before2 = calls.length;
  let plugErr = null;
  try {
    await runPlug(plugBare, {
      artifact_files: [{ path: "index.html", content: "x" }],
      target_entity_id: "ent-6",
    });
  } catch (e) {
    plugErr = e;
  }
  check("plug re-plug without auth/token errors client-side", plugErr !== null && calls.length === before2);

  // XOR guard.
  let xorErr = null;
  try {
    await runPlug(makeCtx({ edition: "local" }), {
      path: "/tmp/x",
      artifact_files: [{ path: "a", content: "b" }],
    });
  } catch (e) {
    xorErr = e;
  }
  check("plug rejects path + artifact_files together", xorErr !== null);

  // ── issue #48: artifact_files runtime create — payload alignment ────────────
  // A multi-service runtime create via inline artifact_files must send a
  // byte-equivalent /api/v2/plug bundle to the folder-walk path for the same
  // files: the cloudgrid.yaml manifest FIRST, as an octet-stream `artifact`
  // part, followed by the service files under their paths, plus the kind hints.
  {
    const manifest = "name: af-probe2\nservices:\n  web: {type: node, path: /}\nneeds: {database: true}\n";
    const pkg = '{"name":"web","main":"src/index.js"}';
    const idx = "require('http').createServer((_,r)=>r.end('ok')).listen(process.env.PORT||3000)";

    // Folder-walk reference: real dir with cloudgrid.yaml + services/web/*.
    const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "af48-"));
    writeFileSync(join(dir, "cloudgrid.yaml"), manifest);
    mkdirSync(join(dir, "services", "web", "src"), { recursive: true });
    writeFileSync(join(dir, "services", "web", "package.json"), pkg);
    writeFileSync(join(dir, "services", "web", "src", "index.js"), idx);

    const buildReply = () => [{
      status: 202,
      body: { entity_id: "ent-rt", slug: "af-probe2", grid: "cg", url: "https://af-probe2--cg.cloudgrid.io", status: "building", poll_url: "https://api.cloudgrid.io/api/v2/runtimes/ent-rt/status", trace_id: "tr-1" },
    }];

    const serializeArtifacts = async (form) => {
      const out = [];
      for (const f of form.getAll("artifact")) {
        out.push({ name: f.name, type: f.type, bytes: Buffer.from(await f.arrayBuffer()).toString("utf8") });
      }
      return out;
    };

    const folderCtx = makeCtx({ token: "jwt-rt", edition: "local" });
    folderCtx.getActiveGrid = async () => "cg";
    replies = buildReply();
    await runPlug(folderCtx, { path: dir, hints: { kind: "app" }, grid: "cg" });
    const folderArtifacts = await serializeArtifacts(lastFormCall().form);

    const inlineCtx = makeCtx({ token: "jwt-rt", edition: "web" });
    inlineCtx.getActiveGrid = async () => "cg";
    replies = buildReply();
    const rt = await runPlug(inlineCtx, {
      cloudgrid_yaml: manifest,
      artifact_files: [
        { path: "services/web/package.json", content: pkg },
        { path: "services/web/src/index.js", content: idx },
      ],
      hints: { kind: "app" },
      grid: "cg",
    });
    const inlineArtifacts = await serializeArtifacts(lastFormCall().form);

    check(
      "issue#48: artifact_files bundle == folder-walk bundle (same parts, order, bytes, type)",
      JSON.stringify(inlineArtifacts) === JSON.stringify(folderArtifacts),
    );
    check(
      "issue#48: cloudgrid.yaml is the FIRST artifact part on the inline create",
      inlineArtifacts[0]?.name === "cloudgrid.yaml",
    );
    check(
      "issue#48: manifest part is octet-stream (matches the folder walk)",
      inlineArtifacts[0]?.type === "application/octet-stream",
    );
    check("issue#48: kind hints still sent on the inline create", formField("kind_hint") === "app" && formField("hints_kind") === "app");

    // ── Honor the manifest name ──────────────────────────────────────────────
    check("issue#48: manifest name is sent as the name field", formField("name") === "af-probe2");
    check("issue#48: manifest name is sent as the slug field", formField("slug") === "af-probe2");

    // ── Accurate build status: building → NOT Live ────────────────────────────
    check("issue#48: building response reports status building", rt.structured.status === "building");
    check("issue#48: building response surfaces the poll_url", rt.structured.poll_url === "https://api.cloudgrid.io/api/v2/runtimes/ent-rt/status");
    check("issue#48: building result does NOT claim Live", !/^Live:/m.test(rt.text) && !/Live:/.test(rt.text));
    check("issue#48: building result says Plugging + points at poll", /Plugging \(async\)/.test(rt.text) && rt.text.includes("grid_check_deploy"));
    check("issue#48: building result uses the server (flat-arch) url", urlHostsIn(rt.text).some((h) => h === "af-probe2--cg.cloudgrid.io"));

    const { rmSync } = await import("node:fs");
    rmSync(dir, { recursive: true, force: true });
  }

  // A dedupe guard: if the caller inlines a cloudgrid.yaml AND passes cloudgrid_yaml,
  // only ONE manifest part is sent (the cloudgrid_yaml wins, first, no duplicate).
  {
    const dupCtx = makeCtx({ token: "jwt-d", edition: "web" });
    dupCtx.getActiveGrid = async () => "cg";
    replies = [{ status: 202, body: { entity_id: "e", slug: "s", grid: "cg", url: "https://x", status: "live" } }];
    await runPlug(dupCtx, {
      cloudgrid_yaml: "name: only-once\n",
      artifact_files: [
        { path: "cloudgrid.yaml", content: "name: stale\n" },
        { path: "index.js", content: "x" },
      ],
      hints: { kind: "app" },
    });
    const names = lastCall().form.getAll("artifact").map((f) => f.name);
    check("issue#48: no duplicate cloudgrid.yaml part when both inlined + param", names.filter((n) => n === "cloudgrid.yaml").length === 1);
    check("issue#48: the cloudgrid_yaml param wins over an inlined stale manifest", formField("name") === "only-once");
  }

  // ── grid+slug re-plug (from the pickup contract's replug_handle) ────────────
  // A client holding only the grid+slug handle (not the raw entity_id) re-plugs
  // in place: runPlug resolves grid+slug → entity_id via the pickup contract,
  // then updates that entity. A slug that does NOT resolve → CREATE (no false-
  // positive). target_entity_id stays the primary handle.
  const isPickup = (u) => /\/api\/v2\/entities\/[^/]+\/pickup$/.test(u);

  // (a) grid+slug that resolves → RE-PLUG the resolved entity in place.
  {
    const gsCtx = makeCtx({ token: "jwt-gs", edition: "local" });
    gsCtx.getActiveGrid = async () => "acme";
    const before = calls.length;
    replies = [
      // pickup resolve: grid+slug → an existing entity
      { status: 200, body: { entity_id: "ent-gs", slug: "page", grid: "acme", kind: "inspiration", single_html: true, capabilities: { replug: true, fork: true }, replug_handle: { target_entity_id: "ent-gs", grid: "acme", slug: "page" } } },
      // the /plug re-plug
      { status: 202, body: { entity_id: "ent-gs", slug: "page", grid: "acme", url: "https://acme.cloudgrid.io/page", status: "live" } },
    ];
    const gs = await runPlug(gsCtx, { html: "<h1>edited</h1>", grid: "acme", slug: "page" });
    const madeCalls = calls.slice(before);
    const pickupCall = madeCalls.find((c) => isPickup(c.url));
    const plugPost = madeCalls.find((c) => c.url.endsWith("/api/v2/plug") && c.method === "POST");
    check("grid+slug: resolves via the pickup contract (POST /entities/page/pickup)", Boolean(pickupCall) && pickupCall.url.endsWith("/api/v2/entities/page/pickup") && pickupCall.method === "POST");
    check("grid+slug: pickup resolve carries the grid header", pickupCall?.headers?.["X-CloudGrid-Grid"] === "acme");
    check("grid+slug: /plug re-plugs the RESOLVED entity (not a create)", plugPost?.form?.get("target_entity_id") === "ent-gs");
    check("grid+slug: authed re-plug carries the cloudgrid.yaml part", plugPost?.form?.get("cloudgrid.yaml") !== null);
    check("grid+slug: says Updated in place + keeps the URL", /Updated in place/.test(gs.text) && gs.structured.url === "https://acme.cloudgrid.io/page");
  }

  // (b) grid+slug that does NOT resolve (404) → CREATE, never a false-positive re-plug.
  {
    const gnCtx = makeCtx({ token: "jwt-gn", edition: "local" });
    gnCtx.getActiveGrid = async () => "acme";
    const before = calls.length;
    replies = [
      { status: 404, body: { error: { code: "NOT_FOUND", message: "no such entity" } } }, // pickup resolve: nonexistent
      { status: 201, body: { entity_id: "ent-new", slug: "brand-new", grid: "acme", url: "https://acme.cloudgrid.io/brand-new", status: "live" } },
    ];
    const gn = await runPlug(gnCtx, { html: "<h1>new</h1>", grid: "acme", slug: "brand-new" });
    const madeCalls = calls.slice(before);
    const plugPost = madeCalls.find((c) => c.url.endsWith("/api/v2/plug") && c.method === "POST");
    check("grid+slug nonexistent: pickup resolve attempted", madeCalls.some((c) => isPickup(c.url)));
    check("grid+slug nonexistent: /plug sends NO target (CREATE, no false-positive)", plugPost?.form?.get("target_entity_id") === null);
    check("grid+slug nonexistent: creates a NEW entity", gn.structured.entity_id === "ent-new");
  }

  // (c) target_entity_id stays PRIMARY: when present, no pickup resolve happens.
  {
    const primaryCtx = makeCtx({ token: "jwt-p", edition: "local" });
    const before = calls.length;
    replies = [{ status: 202, body: { entity_id: "ent-primary", slug: "s", grid: "acme", url: "https://acme.cloudgrid.io/s", status: "live" } }];
    await runPlug(primaryCtx, { html: "<h1>x</h1>", target_entity_id: "ent-primary", grid: "acme", slug: "page" });
    const madeCalls = calls.slice(before);
    check("target_entity_id primary: NO pickup resolve when it is present", !madeCalls.some((c) => isPickup(c.url)));
    check("target_entity_id primary: /plug targets it directly", madeCalls.find((c) => c.url.endsWith("/api/v2/plug"))?.form?.get("target_entity_id") === "ent-primary");
  }

  // ── Secret scan: pasted API keys never reach the wire (field bug 2026-07-27:
  //    an OpenRouter key was embedded in a public page "so they can test now") ──
  {
    const secretCtx = makeCtx({ token: "jwt-s", edition: "local" });
    const fakeKey = "sk-or-v1-" + "a1b2c3d4".repeat(4);
    const before = calls.length;
    let blocked = null;
    try {
      await runPlug(secretCtx, { html: `<script>const KEY = "${fakeKey}";</script>`, grid: "acme" });
    } catch (e) {
      blocked = e.message;
    }
    check("inline html with an API key is BLOCKED before any network call",
      blocked !== null && calls.length === before);
    check("secret block names the key type and the fix (needs ai / grid secrets)",
      /OpenRouter/.test(blocked ?? "") && /needs: \{ ai: true \}|grid secrets/.test(blocked ?? ""));
    // The block's shape is unchanged: a thrown Error whose message opens with
    // the same "Blocked: the <where> contains what looks like <label>." line and
    // keeps the remove-and-rotate instruction; only the AI guidance after it
    // was corrected (cloudgrid#8024).
    let blockedErr = null;
    try {
      await runPlug(secretCtx, { html: `<script>const KEY = "${fakeKey}";</script>`, grid: "acme" });
    } catch (e) {
      blockedErr = e;
    }
    check("secret block is still thrown as an Error (same response shape)", blockedErr instanceof Error);
    check("secret block keeps its opening line and the remove-and-rotate instruction",
      (blockedErr?.message ?? "").startsWith("Blocked: the inline `html` contains what looks like an OpenRouter API key. ") &&
      /Remove the key, and if it was ever live, tell the user to rotate it\./.test(blockedErr?.message ?? ""));
    check("secret block AI guidance is the corrected text (no 'gives it the managed AI gateway', no local-edition-only claim)",
      !/gives it CloudGrid's managed AI gateway|other keys go in|build on the local edition/.test(blockedErr?.message ?? "") &&
      /only for OpenAI embeddings/.test(blockedErr?.message ?? ""));

    let blocked2 = null;
    try {
      await runPlug(secretCtx, {
        artifact_files: [{ path: "app.js", content: Buffer.from(`const k="${fakeKey}"`).toString("base64"), encoding: "base64" }],
        grid: "acme",
      });
    } catch (e) {
      blocked2 = e.message;
    }
    check("base64 artifact file with an API key is BLOCKED too", blocked2 !== null && /Blocked/.test(blocked2 ?? ""));

    // A page mentioning keys in prose (no real key shape) still plugs fine.
    replies = [{ status: 202, body: { entity_id: "ent-clean", slug: "s", grid: "acme", url: "https://acme.cloudgrid.io/s", status: "live" } }];
    const clean = await runPlug(secretCtx, { html: "<p>Set your API key in settings — never paste sk-... keys into pages.</p>", grid: "acme" });
    check("prose about keys (no real key shape) is NOT blocked", clean?.structured?.entity_id === "ent-clean");

    // The local `path` route reads files from disk — same scan applies (a model
    // can write the key to a file and plug the path, bypassing the inline check).
    const { mkdtempSync, writeFileSync: wf } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join: pjoin } = await import("node:path");
    const dir = mkdtempSync(pjoin(tmpdir(), "plug-secret-"));
    wf(pjoin(dir, "index.html"), `<script>fetch("https://openrouter.ai",{headers:{Authorization:"Bearer ${fakeKey}"}})</script>`);
    let blocked3 = null;
    const before3 = calls.length;
    try {
      await runPlug(secretCtx, { path: dir, grid: "acme" });
    } catch (e) {
      blocked3 = e.message;
    }
    check("path-read file with an API key is BLOCKED before any network call",
      blocked3 !== null && /Blocked/.test(blocked3 ?? "") && calls.length === before3);
  }

  // ── scanInlineSecrets: Stripe key detection ────────────────────────────────
  const stripeLive = "sk_live_" + "a1b2c3d4".repeat(4);
  const stripeTest = "sk_test_" + "x9y8z7w6".repeat(4);
  check("Stripe sk_live_ key is blocked",
    scanInlineSecrets(`const key = "${stripeLive}"`) === "a Stripe secret key");
  check("Stripe sk_test_ key is blocked",
    scanInlineSecrets(stripeTest) === "a Stripe secret key");
  check("benign sk_live substring is NOT blocked",
    scanInlineSecrets("use sk_live mode for production") === null);

  // ── parseManifestName unit checks ──────────────────────────────────────────
  check("parseManifestName: top-level name", parseManifestName("name: foo\nservices: {}\n") === "foo");
  check("parseManifestName: quoted", parseManifestName('name: "bar baz"\n') === "bar baz");
  check("parseManifestName: strips inline comment", parseManifestName("name: qux # a comment\n") === "qux");
  check("parseManifestName: ignores nested name", parseManifestName("services:\n  web:\n    name: nested\n") === null);
  check("parseManifestName: absent → null", parseManifestName("services: {}\n") === null);
  check("parseManifestName: empty/undefined → null", parseManifestName("") === null && parseManifestName(undefined) === null);
} finally {
  globalThis.fetch = realFetch;
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll plug-wire contract checks passed (offline).");
