// The CLI-free sign-in in the login doc uses the server-issued device code
// (RFC 8628): the server starts the sign-in, the link carries only what the
// server returned, and the token is collected with the device_code in a POST
// body. A client-chosen code polled in a URL is never taught.
//
// Run: node test/skill-login-doc.test.mjs
import { readFileSync } from "node:fs";

let failures = 0;
const check = (label, cond) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${label}`);
  if (!cond) failures++;
};

const doc = readFileSync(new URL("../src/corpus/skill-login.md", import.meta.url), "utf-8");

check("starts the sign-in on the server", /-X POST https:\/\/api\.cloudgrid\.io\/auth\/device\/start/.test(doc));
check("the link comes from the server's answer", /verification_uri/.test(doc));
check("the device_code goes in the request body", /-d "\{\\"device_code\\":\\"\$DEVICE_CODE\\"\}"/.test(doc));
check("never polls /auth/status", !/\/auth\/status/.test(doc));
check("never makes its own code", !/uuidgen|code=\$CODE/.test(doc));
check("never puts the device_code in a URL", !/[?&]device_code=/.test(doc));
check("says to keep the device_code private", /never show, log or share it/.test(doc));
check("keeps the token answer in a variable, not on screen", /RESULT=\$\(curl -sS -X POST https:\/\/api\.cloudgrid\.io\/auth\/device\/token/.test(doc) && /jq -r \.status/.test(doc));

console.log(failures ? `\n${failures} failure(s)` : "\nall skill-login doc checks passed");
process.exit(failures ? 1 : 0);
