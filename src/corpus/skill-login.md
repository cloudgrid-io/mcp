---
version: 0.2.0
name: login
description: |
  Sign in to CloudGrid, with or without the CLI. Use when the user wants to log in,
  sign in, authenticate, or connect their account. Uses CloudGrid's existing OAuth. No new account needed.
argument-hint: ""
allowed-tools: Bash
---

# CloudGrid Login

Get the user a CloudGrid identity token. Every plug needs one, so the published
page belongs to the user.

There are two paths. Pick the first that fits.

## Path 1 — the CLI is installed

If `grid` is on `$PATH`, this is the simplest and safest:

```
grid login
```

It opens the browser, handles the OAuth flow, and stores the token. Stop here.

## Path 2 — no CLI (the CLI-free flow)

Reproduce the same OAuth flow by hand with `curl` and `jq`. It writes the same
credentials file the CLI uses (`~/.cloudgrid/credentials`), so the two share one
identity.

1. Start a sign-in. The server returns a `device_code` and a sign-in link:

   ```
   START=$(curl -sS -X POST https://api.cloudgrid.io/auth/device/start \
     -H 'content-type: application/json' -d '{"source":"mcp"}')
   DEVICE_CODE=$(printf '%s' "$START" | jq -r .device_code)
   LOGIN_URL=$(printf '%s' "$START" | jq -r .verification_uri)
   echo "Sign in at: $LOGIN_URL"
   ```

   Show the user only `LOGIN_URL`. The `device_code` is what collects the
   token: keep it in the shell, and never show, log or share it. The user signs
   in with Google, then chooses Approve on the page that follows. Wait for them
   to say they finished.

2. Collect the token with the `device_code` in the request body (the sign-in
   lasts 15 minutes, and the token is returned once):

   ```
   RESULT=$(curl -sS -X POST https://api.cloudgrid.io/auth/device/token \
     -H 'content-type: application/json' \
     -d "{\"device_code\":\"$DEVICE_CODE\"}")
   printf '%s' "$RESULT" | jq -r .status
   ```

   - `pending` — not done yet. Ask the user to finish, then retry after a few
     seconds.
   - `authenticated` — keep the token without printing it, then continue:
     `JWT=$(printf '%s' "$RESULT" | jq -r .jwt)`
   - `expired` or `invalid` — this sign-in can't be used any more. Start over
     from step 1.

3. Save the token in the CLI's format, readable only by the user:

   ```
   umask 077 && mkdir -p ~/.cloudgrid
   # JWT holds the token captured above
   PAYLOAD=$(printf '%s' "$JWT" | cut -d. -f2 | tr '_-' '/+')
   EMAIL=$(printf '%s==' "$PAYLOAD" | base64 -d 2>/dev/null | (jq -r .email 2>/dev/null || true))
   UID=$(printf '%s==' "$PAYLOAD" | base64 -d 2>/dev/null | (jq -r .sub 2>/dev/null || true))
   printf '{"jwt":"%s","issued_at":"%s","email":"%s","user_id":"%s"}\n' \
     "$JWT" "$(date -u +%FT%TZ)" "$EMAIL" "$UID" > ~/.cloudgrid/credentials
   chmod 600 ~/.cloudgrid/credentials
   ```

   Only the `jwt` matters; the server reads identity from the token itself.

## UX rules

- Be concise. The user does one thing: open a link and sign in.
- Detect the user's language from their first message and reply in it.
- Never write the token anywhere except `~/.cloudgrid/credentials`. Never print it.

## After login

Confirm the user is signed in (`grid whoami` if the CLI is present).

## Notes

- Enterprise single sign-on is not supported in this flow yet; those users sign in
  through the Console for now.
- The MCP server exposes the same flow as `grid_login` and
  `grid_login_status`, which handle the polling and the credentials write for
  you.
