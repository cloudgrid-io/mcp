// Content eval: the playbook's visibility mapping table. Two layers:
// Parts 1-5 read the live grid_visibility schema — enum conformance cannot
// drift. Part 6 checks each row against a dated snapshot of deriveVisibilityAxes
// (v1-types.ts) — this CAN drift if the platform derivation changes, since the
// snapshot is not importable from this repo.
//
// Run: node test/visibility-mapping.test.mjs

import { readFileSync } from "node:fs";
import { PLAYBOOK, ORIENTATION, INSTRUCTIONS_WEB, INSTRUCTIONS_LOCAL } from "../src/playbook.js";

let failures = 0;
function check(label, cond) {
  console.log(`${cond ? "ok  " : "FAIL"} ${label}`);
  if (!cond) failures++;
}

// ── Part 1: structural — the playbook encodes the mapping ─────────────────

check("playbook contains the two-axis model line",
  PLAYBOOK.includes("Two axes"));

// A new plug keeps the server default: everyone in the grid, nothing outside
// it. The agent does not ask on every plug and does not narrow it on its own.
const NEW_PLUG_RULE = "On a NEW plug, keep the server default";
const RESULT_SENTENCE = "Everyone in <grid> can see it; say if you want it private or shared by link.";

check("playbook contains the new-plug default rule",
  PLAYBOOK.includes(NEW_PLUG_RULE));

check("playbook states the two-axis model BEFORE the new-plug rule",
  PLAYBOOK.indexOf("Two axes") >= 0 &&
  PLAYBOOK.indexOf("Two axes") < PLAYBOOK.indexOf(NEW_PLUG_RULE));

check("playbook defines a mapping table",
  /Answer.*grid_visibility.*call/i.test(PLAYBOOK) || /User says.*inside.*outside/i.test(PLAYBOOK));

// Each of the six canonical phrasings must appear in the mapping.
const EXPECTED_ROWS = [
  { phrase: "just me",                inside: "private", outside: "none" },
  { phrase: "my team",                inside: "grid",    outside: "none" },
  { phrase: "anyone with the link",   inside: "private", outside: "link" },
  { phrase: "they must sign in",      inside: "private", outside: "link" },
  { phrase: "findable on Google",     inside: "grid",    outside: "public" },
  { phrase: "only these spaces",      inside: "spaces",  outside: "none" },
];

for (const row of EXPECTED_ROWS) {
  check(`mapping table includes "${row.phrase}" → inside:${row.inside} outside:${row.outside}`,
    PLAYBOOK.includes(row.phrase) &&
    new RegExp(`${row.phrase}[^\\n]*\\|[^|]*\\b${row.inside}\\b[^|]*\\|[^|]*\\b${row.outside}\\b`).test(PLAYBOOK));
}

check("mapping table includes require_signin for sign-in row",
  /sign in[^|]*\|[^|]*private[^|]*\|[^|]*link[^|]*\|[^|]*require_signin/.test(PLAYBOOK));

check("mapping table includes spaces param for spaces row",
  /only these spaces[^|]*\|[^|]*spaces[^|]*\|[^|]*none[^|]*\|[^|]*spaces:/.test(PLAYBOOK));

// ── Part 2: structural — default, spaces trigger, model-before-ask ────────

check("default: the new-plug rule names the whole grid, nothing outside it",
  new RegExp(`${NEW_PLUG_RULE}[^\\n]*inside: grid, outside: none`).test(PLAYBOOK));

check("default: the whole-grid sentence is the wording for the whole-grid case only",
  /\(`grid`\)[^\n]*Everyone in <grid> can see it; say if you want it private or shared by link\./.test(PLAYBOOK));

// A grid can narrow the default (a default space, or its own default), so the
// agent says the audience the plug result reports, never a fixed sentence.
const REPORTED = /as the plug result reports it/i;
check("default: the agent says who can open it as the plug result reports it",
  new RegExp(`${NEW_PLUG_RULE}[^\\n]*as the plug result reports it`).test(PLAYBOOK));

const REPORTED_WORDS = [
  ["space", "(`space`)", "Members of <space> in <grid> can see it; say if you want the whole grid, private, or shared by link."],
  ["private", "(`private`)", "Only you can see it; say if you want everyone in <grid> to see it, or a link to share."],
  ["link", "(`link`)", "Anyone with the link can open it; say if you want it limited to <grid> or private."],
  ["authenticated", "(`authenticated`)", "Anyone with the link who is signed in to CloudGrid can open it; say if you want it limited to <grid> or private."],
  ["public", "(`public`)", "Anyone can open it, and search engines can list it; say if you want it limited to <grid> or private."],
];
for (const [key, marker, words] of REPORTED_WORDS) {
  check(`reported ${key} → its own words`,
    PLAYBOOK.split("\n").some((l) => l.includes(marker) && l.includes(words)));
}
check("reported visibility not confirmed → the agent does not say who can open it",
  /not confirmed[^\n]*Do not say who can open it/i.test(PLAYBOOK));

check("default: grid_visibility only when the user asks",
  /only when the user asks/i.test(PLAYBOOK));

check("deferred case keeps the default (no narrowing to private) and reports it",
  /whatever you think[^\n]*keep the default[^\n]*as the plug result reports it/i.test(PLAYBOOK));

check("no rule narrows a new plug to private when sharing is not mentioned",
  !/never mentioned[^\n]*inside: private/i.test(PLAYBOOK) &&
  !/most private option/i.test(PLAYBOOK));

// Every agent-facing text says the same thing: no ask on every new plug.
const ASK_EVERY_PLUG = /ask who should see it|ASK the user who should|most private option|Do not pick the visibility for them/i;
const AGENT_TEXTS = [
  ["playbook.md", PLAYBOOK],
  ["ORIENTATION", ORIENTATION],
  ["INSTRUCTIONS_WEB", INSTRUCTIONS_WEB],
  ["INSTRUCTIONS_LOCAL", INSTRUCTIONS_LOCAL],
  ["workflows/docs-app.md", readFileSync(new URL("../src/corpus/workflows/docs-app.md", import.meta.url), "utf8")],
];
for (const [name, text] of AGENT_TEXTS) {
  check(`${name}: does not tell the agent to ask on every new plug`, !ASK_EVERY_PLUG.test(text));
}

check("ORIENTATION: say who can open it as the plug result reports it; the whole-grid words for that case",
  REPORTED.test(ORIENTATION) && ORIENTATION.includes(`whole grid: "${RESULT_SENTENCE}"`));

// No agent text claims every new plug is whole-grid: a grid can narrow it.
const FIXED_AUDIENCE = /new plug is visible to everyone in its grid|State the result: "Everyone in/i;
for (const [name, text] of AGENT_TEXTS) {
  check(`${name}: no fixed whole-grid claim for every new plug`, !FIXED_AUDIENCE.test(text));
}
check("workflows/docs-app.md: says who can open it as the plug result reports it",
  REPORTED.test(AGENT_TEXTS[4][1]));

check("spaces has a trigger condition (not in default ask)",
  /do not offer.*spaces.*unless/i.test(PLAYBOOK) ||
  /Do not offer.*spaces.*unless/i.test(PLAYBOOK));

// ── Part 3: vocabulary unchanged ──────────────────────────────────────────

check("vocabulary: inside axis values are private|spaces|grid",
  /inside the grid.*private.*spaces.*grid/i.test(PLAYBOOK));

check("vocabulary: outside axis values are none|link|public",
  /outside.*none.*link.*public/i.test(PLAYBOOK));

check("vocabulary: authenticated is retired",
  /authenticated.*retired/i.test(PLAYBOOK));

check("vocabulary: org is gone",
  /org.*gone.*grid/i.test(PLAYBOOK) || /org.*gone.*use.*grid/i.test(PLAYBOOK));

// ── Part 4: re-plug behaviour preserved ───────────────────────────────────

check("re-plug rule preserved: leave visibility as-is unless asked",
  /re-plug.*leave.*current visibility.*as-is/i.test(PLAYBOOK) ||
  /re-plug.*leave.*visibility.*as-is/i.test(PLAYBOOK));

// ── Part 5: behavioral — walk the six phrasings against the schema ────────
// Import the live grid_visibility schema to confirm the mapping values are
// valid enum members.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({ command: "node", args: ["src/index.js"] });
const client = new Client({ name: "visibility-mapping-eval", version: "0.0.0" });
await client.connect(transport);

const { tools } = await client.listTools();
const vis = tools.find((t) => t.name === "grid_visibility");
const visProps = vis?.inputSchema?.properties ?? {};
const insideEnum = visProps.inside?.enum ?? [];
const outsideEnum = visProps.outside?.enum ?? [];

check("schema: inside enum exists", insideEnum.length > 0);
check("schema: outside enum exists", outsideEnum.length > 0);

for (const row of EXPECTED_ROWS) {
  check(`schema validates inside:${row.inside}`, insideEnum.includes(row.inside));
  check(`schema validates outside:${row.outside}`, outsideEnum.includes(row.outside));
}

check("schema: require_signin param exists", "require_signin" in visProps);
check("schema: spaces param exists", "spaces" in visProps);

await client.close();

// ── Part 6: derivation — each row matches the platform's deriveVisibilityAxes ─
// The canonical derivation lives in packages/shared/src/v1-types.ts in the
// monorepo and is not importable from this repo. The values below are
// snapshots of deriveVisibilityAxes at v1-types.ts:488-520 (read 2026-08-02).
// If the derivation changes, update these and reconcile.
const CANONICAL_DERIVATION = [
  // v1-types.ts:490-491 — isPrivateVisibility
  { legacy: "private",       inside: "private", outside: "none",   require_signin: false },
  // v1-types.ts:493-494 — isOrgVisibility (grid)
  { legacy: "grid",          inside: "grid",    outside: "none",   require_signin: false },
  // v1-types.ts:496-498 — isAuthenticatedVisibility (retired, = sign-in link)
  { legacy: "authenticated", inside: "private", outside: "link",   require_signin: true  },
  // v1-types.ts:507 — isLinkVisibility, non-indexed
  { legacy: "link",          inside: "private", outside: "link",   require_signin: false },
  // v1-types.ts:506 — isLinkVisibility, indexed
  { legacy: "link_indexed",  inside: "grid",    outside: "public", require_signin: false },
  // v1-types.ts:500-501 — isSpaceVisibility
  { legacy: "space",         inside: "spaces",  outside: "none",   require_signin: false },
];

const ROW_TO_LEGACY = [
  { rowPhrase: "just me",              legacy: "private" },
  { rowPhrase: "my team",              legacy: "grid" },
  { rowPhrase: "anyone with the link", legacy: "link" },
  { rowPhrase: "they must sign in",    legacy: "authenticated" },
  { rowPhrase: "findable on Google",   legacy: "link_indexed" },
  { rowPhrase: "only these spaces",    legacy: "space" },
];

for (const mapping of ROW_TO_LEGACY) {
  const row = EXPECTED_ROWS.find(r => r.phrase.includes(mapping.rowPhrase));
  const canon = CANONICAL_DERIVATION.find(c => c.legacy === mapping.legacy);
  if (!row || !canon) {
    check(`derivation: "${mapping.rowPhrase}" row and canon found`, false);
    continue;
  }
  check(`derivation: "${mapping.rowPhrase}" inside matches deriveVisibilityAxes (${canon.inside})`,
    row.inside === canon.inside);
  check(`derivation: "${mapping.rowPhrase}" outside matches deriveVisibilityAxes (${canon.outside})`,
    row.outside === canon.outside);
}

// ── Summary ───────────────────────────────────────────────────────────────

console.log(`\n--- Behavioral mapping (six phrasings → grid_visibility) ---`);
for (const row of EXPECTED_ROWS) {
  const extra =
    row.phrase.includes("sign in") ? ", require_signin: true" :
    row.phrase.includes("spaces") ? ", spaces: [<slugs>]" : "";
  console.log(`  "${row.phrase}" → { inside: ${row.inside}, outside: ${row.outside}${extra} }`);
}

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED.`);
  process.exit(1);
}
console.log("\nAll visibility-mapping checks passed.");
