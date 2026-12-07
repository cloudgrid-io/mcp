// CLI-free sign-in against CloudGrid's existing OAuth backend.
//
// The flow is the same one `grid login` uses, driven without the CLI:
//   1. pick a UUID `code`
//   2. user opens GET /auth/login?code=<code> and signs in with Google
//   3. poll GET /auth/status?code=<code> until it returns the signed JWT (once)
//   4. write the JWT to ~/.cloudgrid/credentials in the CLI's format, so the CLI
//      and the MCP share one identity.
//
// No new identity provider, no localhost callback, no CLI dependency.

import { randomUUID } from "node:crypto";
import { mkdir, writeFile, chmod, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isCertError } from "./system-ca.js";

// Base for server-to-API calls. On a hosted deployment this is the in-cluster
// service address (CLOUDGRID_API_URL), which is fast but NOT reachable by a browser.
const API_BASE = (process.env.CLOUDGRID_API_URL || "https://api.cloudgrid.io").replace(/\/+$/, "");

// Base for URLs handed to the user's browser (the sign-in link). Must be public,
// regardless of the internal API address. Defaults to the public host.
const PUBLIC_API_BASE = (
  process.env.CLOUDGRID_PUBLIC_API_URL || "https://api.cloudgrid.io"
).replace(/\/+$/, "");

// The public URL of the hosted MCP, used in error guidance that suggests the
// hosted connector as an alternative. Derived from MCP_PUBLIC_URL (set on the
// deployment) with a fallback.
const CONNECTED_MCP_HOST =
  process.env.MCP_PUBLIC_URL?.replace(/\/+$/, "") ||
  "https://mcp.cloudgrid.io";

export function cloudgridHome() {
  return process.env.CLOUDGRID_HOME || join(homedir(), ".cloudgrid");
}

export function credentialsPath() {
  return join(cloudgridHome(), "credentials");
}

export function newLoginCode() {
  return randomUUID();
}

// The sign-in URL the user opens in a browser — always the public host.
//
// Two independent params, matching what the CLI sends (cloudgrid packages/cli
// commands/login.ts, #2979):
//
//   source=mcp        signup ATTRIBUTION. Stamped as `signup_source` on the
//                     user row, and only when this login CREATES the user.
//   arrival=ai_tool   the onboarding PATH selector. Nothing to do with source.
//
// `arrival` is sent explicitly rather than left to the server. The API defaults
// a missing arrival to `website`, which is the seven-screen browser onboarding
// instead of the two-screen path that ends back in the tool — that default is
// exactly what bit the CLI before #2979 added it there. The API does currently
// infer `ai_tool` for source=mcp, so this changes nothing observable today; it
// stops the flow depending on an inference we do not own and would not notice
// losing.
// `tool` (cloudgrid#7445, cloudgrid-console#1256 B1): the AI tool the sign-in
// came from, a slug from the API's closed list, so the Console's signed-in page
// can say "Go back to Claude". Optional; the API drops anything it does not know.
export function buildLoginUrl(code, tool = "") {
  const toolParam = tool ? `&tool=${encodeURIComponent(tool)}` : "";
  return `${PUBLIC_API_BASE}/auth/login?code=${encodeURIComponent(code)}&source=mcp&arrival=ai_tool${toolParam}`;
}

const CERT_ERROR_GUIDANCE =
  "TLS certificate validation failed. This machine has a TLS-inspecting " +
  "proxy or a custom root CA that is not in the OS trust store. The MCP " +
  "trusts the system certificate store automatically, so if you still see " +
  "this error the intercepting CA's root certificate is not installed in " +
  "your OS trust store.\n\n" +
  "To resolve this:\n" +
  "- Install the root CA into your OS trust store (macOS Keychain, Windows " +
  "Certificate Manager, or /usr/local/share/ca-certificates on Linux), or\n" +
  "- Set NODE_EXTRA_CA_CERTS=/path/to/root-ca.pem before launching the MCP, or\n" +
  `- Use the hosted MCP connector: ${CONNECTED_MCP_HOST}/mcp`;

function throwCertError() {
  const err = new Error(CERT_ERROR_GUIDANCE);
  err.certError = true;
  throw err;
}

export async function checkApiConnectivity() {
  try {
    await fetch(`${API_BASE}/auth/status?code=connectivity-probe`);
  } catch (err) {
    if (isCertError(err)) throwCertError();
    throw err;
  }
}

// One poll. Returns { status: 'not_started' | 'pending' | 'authenticated' | 'expired', jwt? }.
// A 404 means the session for this code does not exist yet — the user has not
// opened the sign-in URL — so it is reported as 'not_started', not an error.
export async function pollStatusOnce(code) {
  let res;
  try {
    res = await fetch(`${API_BASE}/auth/status?code=${encodeURIComponent(code)}`);
  } catch (err) {
    if (isCertError(err)) throwCertError();
    const cause = err?.cause?.code || err?.cause?.message || err?.cause || err.message;
    throw new Error(
      `Can't reach api.cloudgrid.io (${cause}). ` +
        `If you are behind a proxy, set HTTPS_PROXY; or use the hosted connector ` +
        `${CONNECTED_MCP_HOST}/mcp.`,
    );
  }
  if (res.status === 404) {
    return { status: "not_started" };
  }
  if (!res.ok) {
    throw new Error(`Sign-in status check failed: HTTP ${res.status}`);
  }
  return res.json();
}

// Read the stored credentials, or null if absent/unreadable/expired. Same file
// the CLI writes, so an MCP can reuse a CLI login (and vice versa).
// Returns { jwt, email, ... } when valid, null otherwise.
export async function readCredentials() {
  const result = await readCredentialsStatus();
  if (result.expired || !result.creds) return null;
  return result.creds;
}

// Like readCredentials, but distinguishes "expired" from "absent" so callers
// (grid_start) can surface a targeted message.
export async function readCredentialsStatus() {
  try {
    const creds = JSON.parse(await readFile(credentialsPath(), "utf8"));
    if (!creds || !creds.jwt) return { creds: null, expired: false };
    const claims = decodeJwt(creds.jwt);
    if (claims.exp && claims.exp * 1000 <= Date.now()) {
      return { creds: null, expired: true };
    }
    return { creds, expired: false };
  } catch {
    return { creds: null, expired: false };
  }
}

// The CLI's active grid slug from ~/.cloudgrid/config.yaml, or null. A minimal
// line parse — no YAML dependency for one field. Accepts the grid-native
// `active_grid_slug` key and falls back to the legacy `active_org_slug` (CLI 0.12
// still writes the org key; this is forward-compatible with a future rename).
export async function readActiveGridSlug() {
  try {
    const raw = await readFile(join(cloudgridHome(), "config.yaml"), "utf8");
    const m =
      raw.match(/^\s*active_grid_slug:\s*(\S+)\s*$/m) ||
      raw.match(/^\s*active_org_slug:\s*(\S+)\s*$/m);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// Decode a JWT payload without verifying it — only to populate the credentials
// file's email/user_id fields. The server verifies the token on every use.
export function decodeJwt(jwt) {
  try {
    const part = jwt.split(".")[1];
    const json = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    return JSON.parse(json);
  } catch {
    return {};
  }
}

// Write the JWT to ~/.cloudgrid/credentials in the CLI's exact shape and 0600.
export async function writeCredentials(jwt) {
  const claims = decodeJwt(jwt);
  const creds = {
    jwt,
    issued_at: new Date().toISOString(),
    email: claims.email ?? null,
    user_id: claims.sub ?? null,
  };
  await mkdir(cloudgridHome(), { recursive: true });
  const path = credentialsPath();
  await writeFile(path, JSON.stringify(creds, null, 2) + "\n", { mode: 0o600 });
  await chmod(path, 0o600); // enforce even if the file pre-existed
  return creds;
}
