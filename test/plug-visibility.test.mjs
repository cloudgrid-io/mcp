// Offline test: the grid_plug result states who can open the page (#473).
//
// Claims under test:
//   1. a create whose plug response carries no visibility reads it back from
//      the API once and names it in BOTH the text and structured content
//      (current_visibility), with the grid_visibility hint.
//   2. the read-back routes by kind: an inspiration reads GET
//      /api/v2/inspirations/:id, an app reads GET /api/v2/runtimes/:id/card.
//   3. the two stored axes win over the legacy enum.
//   4. an unreadable visibility is never guessed: no current_visibility, and
//      the text says it is not confirmed.
//   5. an update states the current visibility too, without re-asking.
//   6. the live-result card gets current_visibility and marks that pill.
//   7. the same result on the local edition.
//   8. visibilityKeyFromRead folds every stored form to one label key.
// Run: node test/plug-visibility.test.mjs

import { runPlug, visibilityKeyFromRead } from "../src/tools.js";
import { readResult, visibilityPills } from "../src/widgets/live-result/view.js";

let failures = 0;
function check(label, cond) {
  console.log(`${cond ? "ok  " : "FAIL"} ${label}`);
  if (!cond) failures++;
}

function makeCtx({ token = "jwt-v", edition = "web" } = {}) {
  return {
    edition,
    state: { pendingLoginCode: null, lastDrop: null },
    canOpenBrowser: false,
    getToken: async () => token,
    getActiveGrid: async () => "acme",
    saveToken: async () => ({}),
    savedLocationNote: () => "",
    trustedServer: null,
    deployPollBudgetMs: 20,
    deployPollIntervalMs: 5,
  };
}

// fetch mock: route by URL so the plug POST and the read-back GET each get
// their own reply.
let calls = [];
let routes = {};
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  calls.push({ url: u, method: opts.method || "GET", headers: opts.headers || {} });
  const key = Object.keys(routes).find((k) => u.includes(k));
  const r = key ? routes[key] : { status: 404, body: { error: { code: "NOT_FOUND" } } };
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
};
const reset = (r) => { calls = []; routes = r; };
const gets = (frag) => calls.filter((c) => c.method === "GET" && c.url.includes(frag));

const PAGE = { entity_id: "ent-p", slug: "p", grid: "acme", url: "https://acme.cloudgrid.io/p", status: "live", detection: { kind: "inspiration" } };

try {
  // ── 1. create, private page, visibility read back ────────────────────────
  reset({
    "/api/v2/plug": { status: 201, body: PAGE },
    "/api/v2/inspirations/ent-p": { status: 200, body: { entity_id: "ent-p", visibility: "private", share_scope: "private", external_access: "none" } },
  });
  const c = await runPlug(makeCtx(), { html: "<h1>private page</h1>" });
  check("create → reads the visibility back from the inspiration read", gets("/api/v2/inspirations/ent-p").length === 1);
  check("create → read-back carries the caller's session", gets("/api/v2/inspirations/ent-p")[0]?.headers.Authorization === "Bearer jwt-v");
  check("create → structured current_visibility is private", c.structured.current_visibility === "private");
  check("create → text names it", c.text.includes("Who can open it: Private: only you can open it. grid_visibility changes who can open it."));
  check("create → keeps the visibility, changes it only when the user asks, still offers the options",
    !/ASK the user/.test(c.text) &&
    /call grid_visibility only when the user asks/.test(c.text) &&
    c.structured.visibility_options?.length === 3);
  check("create → never claims anyone with the link can open it", !/Who can open it: Link/.test(c.text));

  // ── 6. the card gets it and marks that pill ─────────────────────────────
  const model = readResult({ content: [{ type: "text", text: c.text }], structuredContent: c.structured });
  const pressed = visibilityPills(model).filter((p) => p.pressed).map((p) => p.value);
  check("card → current_visibility reaches the view model", model.visibility === "private");
  check("card → exactly the Only you pill is marked", pressed.length === 1 && pressed[0] === "private");

  // ── 1b. the plug response's own visibility wins; no extra read ──────────
  reset({ "/api/v2/plug": { status: 201, body: { ...PAGE, visibility: "link" } } });
  const own = await runPlug(makeCtx(), { html: "<h1>link page</h1>" });
  check("response visibility → no read-back", gets("/api/v2/inspirations/").length === 0);
  check("response visibility → used as reported", own.structured.current_visibility === "link" && own.text.includes("Link: anyone with the link can open it."));

  // ── 2. app create reads the runtime card ─────────────────────────────────
  reset({
    "/api/v2/plug": { status: 202, body: { entity_id: "ent-a", slug: "a", grid: "acme", url: "https://a.acme.cloudgrid.io", status: "live", detection: { kind: "app" } } },
    "/api/v2/runtimes/ent-a/card": { status: 200, body: { visibility: "grid", share_scope: "grid", external_access: "none" } },
  });
  const a = await runPlug(makeCtx(), { artifact_files: [{ path: "index.html", content: "<h1>x</h1>" }], hints: { kind: "app" } });
  check("app create → reads the runtime card, not the inspiration read",
    gets("/api/v2/runtimes/ent-a/card").length === 1 && gets("/api/v2/inspirations/").length === 0);
  check("app create → grid named in text + structured",
    a.structured.current_visibility === "grid" && a.text.includes("Grid: everyone in your grid can open it."));

  // ── 3. the stored axes win over the legacy enum ──────────────────────────
  reset({
    "/api/v2/plug": { status: 201, body: PAGE },
    "/api/v2/inspirations/ent-p": { status: 200, body: { visibility: "grid", share_scope: "private", external_access: "none" } },
  });
  const ax = await runPlug(makeCtx(), { html: "<h1>axes</h1>" });
  check("axes disagree with the enum → the axes win", ax.structured.current_visibility === "private");

  // ── 4. unreadable → not confirmed, never guessed ─────────────────────────
  reset({
    "/api/v2/plug": { status: 201, body: PAGE },
    "/api/v2/inspirations/ent-p": { status: 500, body: {} },
  });
  const u = await runPlug(makeCtx(), { html: "<h1>unknown</h1>" });
  check("read fails → no current_visibility", u.structured.current_visibility === undefined);
  check("read fails → text says not confirmed and points to grid_visibility",
    u.text.includes("Who can open it: not confirmed.") && /Do not tell the user who can open it; grid_visibility sets it\./.test(u.text));
  check("read fails → the plug still succeeds", /Your app is live/.test(u.text));
  check("read fails → card marks no pill",
    visibilityPills(readResult({ content: [{ type: "text", text: u.text }], structuredContent: u.structured })).every((p) => !p.pressed));

  reset({
    "/api/v2/plug": { status: 201, body: PAGE },
    "/api/v2/inspirations/ent-p": { status: 200, body: { visibility: "something-new" } },
  });
  const odd = await runPlug(makeCtx(), { html: "<h1>odd</h1>" });
  check("unknown stored value → not confirmed, not passed through", odd.structured.current_visibility === undefined && odd.text.includes("not confirmed"));

  // ── 5. update states it, does not re-ask ─────────────────────────────────
  reset({
    "/api/v2/plug": { status: 202, body: { entity_id: "ent-p", slug: "p", grid: "acme", url: "https://acme.cloudgrid.io/p", status: "live" } },
    "/api/v2/inspirations/ent-p": { status: 200, body: { visibility: "private" } },
  });
  const e = await runPlug(makeCtx(), { html: "<h1>v2</h1>", target_entity_id: "ent-p" });
  check("update → names the current visibility", e.structured.current_visibility === "private" && e.text.includes("Who can open it: Private: only you can open it."));
  check("update → does not re-ask or offer options", !/ASK the user/.test(e.text) && e.structured.visibility_options === undefined);

  // ── 7. local edition, same code path ─────────────────────────────────────
  reset({
    "/api/v2/plug": { status: 201, body: PAGE },
    "/api/v2/inspirations/ent-p": { status: 200, body: { visibility: "private" } },
  });
  const l = await runPlug(makeCtx({ edition: "local" }), { html: "<h1>local</h1>" });
  check("local edition → same visibility line", l.structured.current_visibility === "private" && l.text.includes("Who can open it: Private: only you can open it."));

  // ── 9. a new plug states the audience the API reports, not a fixed one ───
  // The plug response's legacy `visibility: grid` is the same for the whole
  // grid and for a grid whose default space narrows a new creation, so it is
  // read back; the read-back's axes and space list decide the words.
  const APP = { entity_id: "ent-s", slug: "s", grid: "acme", url: "https://s.acme.cloudgrid.io", status: "live", detection: { kind: "app" }, visibility: "grid" };
  const appFiles = { artifact_files: [{ path: "index.html", content: "<h1>s</h1>" }], hints: { kind: "app" } };

  reset({
    "/api/v2/plug": { status: 202, body: APP },
    "/api/v2/runtimes/ent-s/card": { status: 200, body: { visibility: "grid", share_scope: "spaces", external_access: "none", visibility_spaces: ["design"], spaces: [{ space_id: "sp1", slug: "design", name: "Design" }] } },
  });
  const sp = await runPlug(makeCtx(), appFiles);
  check("default space → legacy grid in the plug response is read back", gets("/api/v2/runtimes/ent-s/card").length === 1);
  check("default space → current_visibility is space, with the space named",
    sp.structured.current_visibility === "space" && JSON.stringify(sp.structured.current_visibility_spaces) === JSON.stringify(["Design"]));
  check("default space → Who can open it names the space", sp.text.includes("Who can open it: Selected spaces (Design): members of these spaces in your grid can open it."));
  check("default space → the user hears the space, not the whole grid",
    sp.text.includes('Tell the user, in these words: "Members of Design in acme can see it; say if you want the whole grid, private, or shared by link."') &&
    !/Everyone in acme can see it/.test(sp.text));

  reset({
    "/api/v2/plug": { status: 202, body: APP },
    "/api/v2/runtimes/ent-s/card": { status: 200, body: { visibility: "grid", share_scope: "spaces", external_access: "none", visibility_spaces: ["design", "ops"] } },
  });
  const sl = await runPlug(makeCtx(), appFiles);
  check("spaces without names → the slugs are used",
    JSON.stringify(sl.structured.current_visibility_spaces) === JSON.stringify(["design", "ops"]) &&
    sl.text.includes('"Members of design and ops in acme can see it;'));

  reset({
    "/api/v2/plug": { status: 202, body: APP },
    "/api/v2/runtimes/ent-s/card": { status: 200, body: { visibility: "grid", share_scope: "grid", external_access: "none", visibility_spaces: ["everyone"] } },
  });
  const wg = await runPlug(makeCtx(), appFiles);
  check("whole grid → the whole-grid sentence, with the grid's name",
    wg.structured.current_visibility === "grid" && wg.structured.current_visibility_spaces === undefined &&
    wg.text.includes('Tell the user, in these words: "Everyone in acme can see it; say if you want it private or shared by link."'));

  reset({
    "/api/v2/plug": { status: 202, body: APP },
    "/api/v2/runtimes/ent-s/card": { status: 500, body: {} },
  });
  const ug = await runPlug(makeCtx(), appFiles);
  check("legacy grid and the read-back fails → not confirmed, no whole-grid claim",
    ug.structured.current_visibility === undefined && ug.text.includes("Who can open it: not confirmed.") &&
    !/Everyone in acme/.test(ug.text) && !/Tell the user, in these words/.test(ug.text) &&
    /call grid_visibility only when the user asks/.test(ug.text));

  const tell = async (body, want) => {
    reset({ "/api/v2/plug": { status: 201, body: { ...PAGE, ...body } } });
    const r = await runPlug(makeCtx(), { html: "<h1>t</h1>" });
    check(`new plug, ${JSON.stringify(body)} → "${want}"`, r.text.includes(`Tell the user, in these words: "${want}"`));
  };
  await tell({ visibility: "private" }, "Only you can see it; say if you want everyone in acme to see it, or a link to share.");
  await tell({ visibility: "link" }, "Anyone with the link can open it; say if you want it limited to acme or private.");
  await tell({ visibility: "public" }, "Anyone can open it, and search engines can list it; say if you want it limited to acme or private.");
  await tell({ share_scope: "private", external_access: "link", require_signin: true }, "Anyone with the link who is signed in to CloudGrid can open it; say if you want it limited to acme or private.");

  reset({
    "/api/v2/plug": { status: 202, body: { ...APP, grid: undefined } },
    "/api/v2/runtimes/ent-s/card": { status: 200, body: { share_scope: "grid", external_access: "none" } },
  });
  const ng = await runPlug({ ...makeCtx(), getActiveGrid: async () => null }, appFiles);
  check("grid name unknown → 'your grid'", ng.text.includes('"Everyone in your grid can see it;'));

  reset({
    "/api/v2/plug": { status: 202, body: { entity_id: "ent-s", slug: "s", grid: "acme", url: "https://s.acme.cloudgrid.io", status: "live", visibility: "grid" } },
    "/api/v2/runtimes/ent-s/card": { status: 200, body: { share_scope: "spaces", external_access: "none", visibility_spaces: ["design"] } },
  });
  const es = await runPlug(makeCtx(), { ...appFiles, target_entity_id: "ent-s" });
  check("update in a space → names the space, says nothing to the user, offers nothing",
    es.structured.current_visibility === "space" && es.text.includes("Selected spaces (design)") &&
    !/Tell the user, in these words/.test(es.text) && es.structured.visibility_options === undefined);

  // ── 8. folding table ─────────────────────────────────────────────────────
  const fold = [
    [{ visibility: "org" }, "grid"],
    [{ visibility: "grid" }, "grid"],
    [{ visibility: "private" }, "private"],
    [{ visibility: "link" }, "link"],
    [{ visibility: "link-anonymous" }, "link"],
    [{ visibility: "link", link_indexed: true }, "public"],
    [{ visibility: "link-indexed" }, "public"],
    [{ visibility: "public" }, "public"],
    [{ visibility: "authenticated" }, "authenticated"],
    [{ visibility: "space" }, "space"],
    [{ share_scope: "private", external_access: "link", require_signin: true }, "authenticated"],
    [{ share_scope: "private", external_access: "link" }, "link"],
    [{ share_scope: "grid", external_access: "public" }, "public"],
    [{ share_scope: "spaces", external_access: "none" }, "space"],
    [{ share_scope: "grid", external_access: "link" }, null],
    [{}, null],
    [null, null],
  ];
  for (const [input, want] of fold) {
    check(`fold ${JSON.stringify(input)} → ${want}`, visibilityKeyFromRead(input) === want);
  }
} finally {
  globalThis.fetch = realFetch;
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll plug-visibility checks passed (offline).");
