// grid_share → `grid visibility set <slug> <mode>` argv. The mode is the user's
// choice: there is no default, so the tool never sends a mode nobody chose.
//
// Run: node test/share-args.test.mjs
import { buildShareArgs } from "../src/tools.js";
import { registerTools } from "../src/tools/register.js";

let failures = 0;
const check = (label, cond) => { console.log(`${cond ? "ok  " : "FAIL"} ${label}`); if (!cond) failures++; };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Explicit mode is honoured, for every mode.
for (const mode of ["link", "private", "authenticated", "grid"]) {
  check(`explicit ${mode} → visibility set <slug> ${mode}`,
    eq(buildShareArgs({ name: "my-thing", mode }), ["visibility", "set", "my-thing", mode]));
}

// No mode → an ask, never a default.
let threw = null;
try { buildShareArgs({ name: "my-thing" }); } catch (err) { threw = err; }
check("missing mode throws (no default mode is sent)", threw !== null);
check("the error asks who should see it", /Ask the user who should see it/.test(threw?.message ?? ""));

// The advertised schema makes mode required and names no default.
const tools = {};
const fakeServer = {
  registerTool(name, config) { tools[name] = config; },
  tool(name, ...rest) { tools[name] = { raw: rest }; },
};
registerTools(fakeServer, { edition: "local" });
const share = tools.grid_share;
check("grid_share is registered", !!share);
const mode = share?.inputSchema?.shape?.mode;
check("mode is required in the input schema", !!mode && mode.safeParse(undefined).success === false);
check("description names no default mode", !/Default(s)? (to )?link/i.test(share?.description ?? ""));

console.log(failures === 0 ? "\nAll share-args checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
