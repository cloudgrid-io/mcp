// Test helper: a loopback API that answers POST /auth/device/start the way the
// platform API does (server-issued device code, RFC 8628), and 404s everything
// else. For tests that open /oauth/authorize or call grid_login but are not
// about the sign-in itself, so they need neither a real API nor a full stub.

import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";

export function deviceStartBody() {
  const userCode = randomUUID();
  return {
    device_code: `${userCode}.${randomBytes(32).toString("base64url")}`,
    user_code: userCode,
    interval: 2,
    expires_in: 300,
  };
}

export async function startDeviceStartStub() {
  const server = createServer((req, res) => {
    req.resume();
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST" && req.url === "/auth/device/start") {
      res.end(JSON.stringify(deviceStartBody()));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
