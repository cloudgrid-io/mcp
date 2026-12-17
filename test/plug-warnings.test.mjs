// Offline test: grid_plug returns the server's plug warnings.
//
// POST /api/v2/plug may answer with `warnings: [{ code, message }]` (for example, a
// re-plugged page that is live while its preview image is still catching up, or a
// runtime source with a Dockerfile the platform ignored). The result carries them in
// two places, matching the CloudGrid CLI:
//   - structured: `warnings`, the well-formed { code, message } entries, only when
//     there are any;
//   - text: one "Warning: <message>" line each, right after the status line.
// Unknown codes are passed through; malformed entries are dropped; no warnings
// leaves today's output unchanged.
//
// The two plugs that run through the CloudGrid CLI (a zip project, and the local
// create fallback) see only the CLI's printed output: they carry its whole
// "Warning: <message>" lines into the text, and add no structured warnings.
//
// Covers a page create, an in-place re-plug, and a runtime build still in flight,
// and validates the result against the ACTUAL registered grid_plug outputSchema
// (additionalProperties: false, so an undeclared key would fail clients).
// Run: node test/plug-warnings.test.mjs
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv-provider.js";
import { zipSync } from "fflate";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runPlug, registerTools, plugViaCliFallback } from "../src/tools.js";

let failures = 0;
function check(label, cond) {
  console.log(`${cond ? "ok  " : "FAIL"} ${label}`);
  if (!cond) failures++;
}

function makeCtx() {
  return {
    edition: "local",
    state: { pendingLoginCode: null, lastDrop: null },
    canOpenBrowser: false,
    getToken: async () => "jwt-w",
    getActiveGrid: async () => "atomic",
    saveToken: async () => ({}),
    savedLocationNote: () => "",
    trustedServer: null,
    deployPollBudgetMs: 20,
    deployPollIntervalMs: 5,
  };
}

// fetch mock: the plug POST answers from `plugReply`; every other call (the
// target-kind read, the visibility read-back, the deploy poll) gets a 404, so
// nothing else changes the result.
let plugReply = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const isPlug = String(url).endsWith("/api/v2/plug") && (opts.method || "GET") === "POST";
  const next = isPlug ? plugReply : { status: 404, body: {} };
  return new Response(JSON.stringify(next.body), { status: next.status, headers: { "content-type": "application/json" } });
};

const SERVED_PENDING = {
  code: "SERVED_PENDING",
  message: "The new version is saved and live. Its preview image and plug history may take a moment to catch up.",
};
const UNKNOWN = { code: "SOMETHING_NEW", message: "A new thing to know." };

const page = (extra = {}) => ({
  status: 202,
  body: { entity_id: "ent-w", slug: "deck", grid: "atomic", url: "https://deck--atomic.cloudgrid.io/", status: "live", ...extra },
});
const warningLines = (text) => text.split("\n").filter((l) => l.startsWith("Warning: "));

try {
  // The registered schema, as a client validates it.
  const server = new McpServer({ name: "cloudgrid-mcp", version: "test" });
  registerTools(server, makeCtx());
  const client = new Client({ name: "plug-warnings-test", version: "1.0.0" });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  await client.connect(clientT);
  const plugTool = (await client.listTools()).tools.find((t) => t.name === "grid_plug");
  const validate = new AjvJsonSchemaValidator().getValidator(plugTool.outputSchema);

  // ── 1. In-place re-plug, one warning ────────────────────────────────────────
  {
    plugReply = page({ warnings: [SERVED_PENDING] });
    const r = await runPlug(makeCtx(), { html: "<h1>v2</h1>", target_entity_id: "ent-w" });
    check("re-plug: structured.warnings is the server's warning", JSON.stringify(r.structured.warnings) === JSON.stringify([SERVED_PENDING]));
    const lines = r.text.split("\n");
    check("re-plug: one Warning line with the server's message", JSON.stringify(warningLines(r.text)) === JSON.stringify([`Warning: ${SERVED_PENDING.message}`]));
    check(
      "re-plug: the Warning line comes right after the status line",
      lines[0].startsWith("Updated in place: ") && lines[1] === `Warning: ${SERVED_PENDING.message}`,
    );
    check("re-plug: the result validates against grid_plug's outputSchema", validate(r.structured).valid);
  }

  // ── 2. Page create, an unknown code plus malformed entries ─────────────────
  {
    plugReply = page({ warnings: [UNKNOWN, { code: 7, message: "x" }, { code: "NO_MESSAGE" }, "nope", null] });
    const r = await runPlug(makeCtx(), { html: "<h1>new</h1>" });
    check("create: an unknown code is passed through; malformed entries are dropped", JSON.stringify(r.structured.warnings) === JSON.stringify([UNKNOWN]));
    check("create: one Warning line, for the unknown code", JSON.stringify(warningLines(r.text)) === JSON.stringify([`Warning: ${UNKNOWN.message}`]));
    check("create: the result validates against grid_plug's outputSchema", validate(r.structured).valid);
  }

  // ── 3. Runtime build still in flight: the warning rides the building result ─
  {
    plugReply = {
      status: 202,
      body: { entity_id: "ent-r", slug: "api", grid: "atomic", url: "https://api--atomic.cloudgrid.io", status: "building", poll_url: "/api/v2/deploys/t1", detection: { kind: "app" }, warnings: [UNKNOWN, SERVED_PENDING] },
    };
    const r = await runPlug(makeCtx(), { html: "<h1>app</h1>" });
    check("building: still building (the poll did not settle)", r.structured.status === "building");
    check("building: both warnings, in order", JSON.stringify(r.structured.warnings) === JSON.stringify([UNKNOWN, SERVED_PENDING]));
    const lines = r.text.split("\n");
    const w = lines.findIndex((l) => l.startsWith("Warning: "));
    check(
      "building: the Warning lines follow the status and Next lines",
      lines[0].startsWith("Plugging (async): ") && lines[1].startsWith("Next: ") && w === 2 && lines[3] === `Warning: ${SERVED_PENDING.message}`,
    );
    check("building: the result validates against grid_plug's outputSchema", validate(r.structured).valid);
  }

  // ── 4. No warnings: today's output, unchanged ──────────────────────────────
  for (const [label, extra] of [["absent", {}], ["empty", { warnings: [] }], ["only malformed", { warnings: [{ code: 1 }] }], ["not an array", { warnings: "x" }]]) {
    plugReply = page(extra);
    const r = await runPlug(makeCtx(), { html: "<h1>v3</h1>", target_entity_id: "ent-w" });
    check(`no warnings (${label}): no warnings key`, !("warnings" in r.structured));
    check(`no warnings (${label}): no Warning line`, warningLines(r.text).length === 0);
  }

  // ── 5. A zip project, plugged through the CLI ──────────────────────────────
  const CLI_OUT_WARN =
    "  \u2713 Live.\n" +
    `Warning: ${SERVED_PENDING.message}\n` +
    "  Outlet: https://zip-w--atomic.cloudgrid.io\n" +
    "  Note: Warning: this is not a warning line\n" +
    "   Warning: nor is this indented one\n";
  const CLI_OUT_PLAIN = "  \u2713 Live.\n  Outlet: https://zip-w--atomic.cloudgrid.io\n";
  const zipDir = mkdtempSync(join(tmpdir(), "plug-warnings-zip-"));
  const zipPath = join(zipDir, "zip-w.zip");
  writeFileSync(zipPath, Buffer.from(zipSync({
    "index.html": new TextEncoder().encode("<h1>zip</h1>"),
    "about.html": new TextEncoder().encode("<h1>about</h1>"),
  })));
  const zipPlug = (out) =>
    runPlug(makeCtx(), { path: zipPath, grid: "atomic" }, { cliRun: async () => out, fetchImpl: async () => new Response("{}") });
  {
    const r = await zipPlug(CLI_OUT_WARN);
    check("zip via CLI: the plug went through the CLI", r.structured.via === "zip-cli");
    check("zip via CLI: the CLI's Warning line, and only that line, is in the text", JSON.stringify(warningLines(r.text)) === JSON.stringify([`Warning: ${SERVED_PENDING.message}`]));
    check("zip via CLI: it follows the Live line", r.text.split("\n")[1] === `Warning: ${SERVED_PENDING.message}`);
    check(
      "zip via CLI: a line that only contains, or is indented before, 'Warning: ' is not carried",
      !r.text.includes("not a warning line") && !r.text.includes("nor is this indented"),
    );
    check("zip via CLI: no structured warnings (the CLI's text has no code)", !("warnings" in r.structured));
    check("zip via CLI: the result validates against grid_plug's outputSchema", validate(r.structured).valid);
    const plain = await zipPlug(CLI_OUT_PLAIN);
    check(
      "zip via CLI: no Warning line, today's text unchanged",
      plain.text === "Live: https://zip-w--atomic.cloudgrid.io\n(Deployed from the zip archive as a static app via the bundled CloudGrid CLI.)",
    );
  }

  // ── 6. The local create fallback, through the CLI ──────────────────────────
  {
    const artifacts = [{ path: "index.html", buffer: Buffer.from("<h1>f</h1>") }];
    const r = await plugViaCliFallback(makeCtx(), artifacts, { run: async () => CLI_OUT_WARN });
    check("CLI fallback: the CLI's Warning line, and only that line, is in the text", JSON.stringify(warningLines(r.text)) === JSON.stringify([`Warning: ${SERVED_PENDING.message}`]));
    check("CLI fallback: no structured warnings", !("warnings" in r.structured));
    check("CLI fallback: lines that do not start with 'Warning: ' are not carried", !r.text.includes("not a warning line") && !r.text.includes("nor is this indented"));
    const plain = await plugViaCliFallback(makeCtx(), artifacts, { run: async () => CLI_OUT_PLAIN });
    check("CLI fallback: no Warning line, no change", warningLines(plain.text).length === 0 && plain.text.startsWith("Live: https://zip-w--atomic.cloudgrid.io\n(Recovered via"));
  }

  // ── 7. The schema stays tight on the new field ─────────────────────────────
  check(
    "schema rejects a warning without a string message",
    validate({ url: "https://x", status: "live", warnings: [{ code: "X", message: 1 }] }).valid === false,
  );

  await client.close();
  await server.close();
} catch (err) {
  console.error(err);
  failures++;
} finally {
  globalThis.fetch = realFetch;
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall plug-warnings checks passed");
