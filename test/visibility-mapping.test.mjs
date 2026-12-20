// Content eval: the playbook's visibility mapping table. Two layers:
// Parts 1-5 read the live grid_visibility schema — enum conformance cannot
// drift. Part 6 checks each row against a dated snapshot of deriveVisibilityAxes
// (v1-types.ts) — this CAN drift if the platform derivation changes, since the
// snapshot is not importable from this repo.
//
// Run: node test/visibility-mapping.test.mjs

import { PLAYBOOK, ORIENTATION, fetchCorpus } from "../src/playbook.js";

// ── The "never private on its own" guard (cloudgrid-io/mcp#531) ───────────
// Units: a table row or list item is its own unit; other wrapped lines join
// into their paragraph. Each unit splits into clauses on . ! ? and ;.
function clauses(text) {
  const units = [];
  let para = [];
  const flush = () => { if (para.length) units.push(para.join(" ")); para = []; };
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (t === "") { flush(); continue; }
    if (/^(\||[-*] |\d+\. )/.test(t)) flush();
    para.push(t);
    if (t.startsWith("|")) flush();
  }
  flush();
  return units.flatMap((u) => u.replace(/\s+/g, " ").split(/(?<=[.!?;])\s+/));
}
// A clause about an unanswered, deferred or unspecified choice.
const UNANSWERED = /\b(not|no|never|doesn't|don't) (answer|answers|reply|replies|respond|say|says|choose|chooses|pick|picks)\b|\bno answer\b|\bdefers?\b|\bdeferr|whatever you think|says nothing|without saying who|up to you|you decide|if you must choose/i;
// Wordings that pick private (or the narrowest choice) on the agent's own.
const PICKS_PRIVATE = /\b(make|makes|set|sets|keep|keeps|leave|leaves|default|defaults|narrow|narrows|fall back|falls back|choose|pick|prefer|use)\b[^.;|(]{0,30}\b(private|only (you|the owner)|just (you|me)|narrowest|most restrictive)\b|private by default|\bmost private\b|\bnarrowest\b|most restrictive|sharing never mentioned/i;

/** The clauses that fall back to private: empty means guarded. */
function privateFallbacks(text) {
  return clauses(text).filter((c) =>
    (UNANSWERED.test(c) && /\bprivate\b|only (you|the owner)|narrow/i.test(c)) || PICKS_PRIVATE.test(c));
}

let failures = 0;
function check(label, cond) {
  console.log(`${cond ? "ok  " : "FAIL"} ${label}`);
  if (!cond) failures++;
}

// ── Part 1: structural — the playbook encodes the mapping ─────────────────

check("playbook contains the two-axis model line",
  PLAYBOOK.includes("Two axes"));

check("playbook contains the visibility ask line",
  PLAYBOOK.includes("ask who should see it"));

check("playbook states the two-axis model BEFORE the ask",
  PLAYBOOK.indexOf("Two axes") >= 0 &&
  PLAYBOOK.indexOf("Two axes") < PLAYBOOK.indexOf("ask who should see it"));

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

// The no-answer fallback (cloudgrid-io/mcp#531): ask first; only when the user
// gives no answer does the new plug keep the default the plug result reports.
// There is no "most private" fallback: the agent never narrows it on its own.
const NO_ANSWER = PLAYBOOK.split("\n").find((l) => /when the user does not answer/i.test(l)) ?? "";
check("playbook defines the no-answer fallback", NO_ANSWER !== "");
check("no answer → keep the default the plug result reports",
  /keep the default the plug result reports/i.test(NO_ANSWER));
check("no answer → no grid_visibility call",
  /no `grid_visibility` call/.test(NO_ANSWER));
check("no answer → not narrowed to private",
  !/private/i.test(NO_ANSWER));
check(`no private fallback anywhere in the playbook${privateFallbacks(PLAYBOOK).map((c) => `\n     ${c}`).join("")}`,
  privateFallbacks(PLAYBOOK).length === 0);
check("the ask comes before the no-answer fallback",
  PLAYBOOK.indexOf("ask who should see it") < PLAYBOOK.indexOf(NO_ANSWER) && NO_ANSWER !== "");
// A link asked for without saying who adds the link and keeps the reported
// inside value: it never takes the "anyone with the link" row (inside: private).
const LINK_NO_WHO = clauses(PLAYBOOK).find((c) => /link without saying who/i.test(c)) ?? "";
check("a link asked for without saying who → keeps the reported inside, sets only outside: link",
  /keep `inside` as the plug result reports it/.test(LINK_NO_WHO) && /`outside: link`/.test(LINK_NO_WHO));
check("a link asked for without saying who → not the anyone-with-the-link row, not private",
  LINK_NO_WHO !== "" && !/anyone with the link/i.test(LINK_NO_WHO) && !/private/i.test(LINK_NO_WHO));
check("a link asked for without saying who → never narrows inside",
  /Never narrow `inside` on your own/.test(PLAYBOOK));

// grid_start's orientation carries the same rule in one sentence.
check("orientation: asks who should see it", /ask who should see it/i.test(ORIENTATION));
check("orientation: no answer keeps the default the plug result reports",
  /if the user does not answer, keep the default the plug result reports/i.test(ORIENTATION));
check(`orientation: no private fallback${privateFallbacks(ORIENTATION).map((c) => `\n     ${c}`).join("")}`,
  privateFallbacks(ORIENTATION).length === 0);

// The docs-app workflow (a byte-identical twin of cloudgrid-io/skills
// workflows/docs-app.md) asks, and falls back the same way.
const DOCS_APP = (fetchCorpus("workflow", "docs-app") ?? "").replace(/\s+/g, " ");
check("docs-app: asks who should open it", /ASK the user who should be able to open it/.test(DOCS_APP));
check("docs-app: no answer keeps the default the plug result reports",
  /If they do not answer, keep the default the plug result reports/.test(DOCS_APP));
const DOCS_APP_RAW = fetchCorpus("workflow", "docs-app") ?? "";
check(`docs-app: no private fallback${privateFallbacks(DOCS_APP_RAW).map((c) => `\n     ${c}`).join("")}`,
  DOCS_APP_RAW !== "" && privateFallbacks(DOCS_APP_RAW).length === 0);

// The guard itself: every known wording of a private fallback is caught, and
// the real text is not.
for (const bad of [
  "When the user defers, make it private.",
  "If the user says nothing at all, set inside: private, outside: none.",
  "If they do not answer, keep the default. Otherwise make it private.",
  "If you must choose, prefer the narrowest.",
  "With no answer, make it private.",
  "If the user does not answer, set it to private.",
  "Pick the most private option.",
  "It is private by default.",
  "When the user doesn't reply, keep it to just you.",
  "Asked for a link without saying who → the anyone with the link row (inside: private).",
]) {
  check(`guard catches: ${bad}`, privateFallbacks(bad).length > 0);
}
for (const ok of [
  "Ask who should see it, then set it with `grid_visibility` (private, grid, or link).",
  "If the user does not answer, keep the default the plug result reports and make no `grid_visibility` call.",
  "| \"just me\" / \"private\" | `private` | `none` | |",
]) {
  check(`guard allows: ${ok}`, privateFallbacks(ok).length === 0);
}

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
