# ai-app template — AI chatbot on Next.js + the grid AI gateway + Mongo

A minimal but real, deployable AI chatbot. A Next.js App Router app that calls
the grid AI gateway (via `@cloudgrid-io/runtime`) for replies and persists the
conversation to the grid-shared MongoDB, so history survives refresh and is
shared across sessions.

## How the grid gives you AI + a database

Managed AI needs no key, and you do not provision a database. In `cloudgrid.yaml` you
declare `needs: { ai: true, database: true }`, and the grid:

- lets the app call the **AI gateway** with its in-grid identity: `@cloudgrid-io/runtime`
  reads the gateway URL from the injected `RUNTIME_GATEWAY_URL` itself (every
  service gets it; `ai: true` records the use), so there is **no API key to set**
  (managed AI may not be available on every grid); and
- provisions shared Mongo and injects the connection string as the
  **`DATABASE_MONGODB_URL`** environment variable (plus the legacy `MONGODB_URL`
  alias) — at dev-time (`grid dev`) and at runtime (after `grid plug`).

### The AI call

```js
import { runtime } from "@cloudgrid-io/runtime";
// Chat expects a model and returns { text }. No key, no baseURL.
const { text: reply } = await runtime.ai.chat({
  model: "claude-haiku",
  messages: [{ role: "user", content: text }],
});
```

`runtime.ai.chat` takes no key — the SDK reads `RUNTIME_GATEWAY_URL` (injected by
the grid) and uses the in-grid identity, so it only works inside a deployed grid
app (or under `grid dev`). No key is needed for managed AI, and never reference
the env var yourself. Managed AI may not be available on every grid. Customers
may use their own provider credentials where supported and permitted; follow the
AI selection rule in the `capability-map` reference. A 429 usage limit
(`AI_BUDGET_EXCEEDED` or `AI_TOKEN_CAP_EXCEEDED`) is reported, not routed around.

A failed call throws `GridAIError` (`status`, `code`). The chat route answers a
429 (`RATE_LIMITED`) with 429 and a 5xx (`AI_UNAVAILABLE`) with 503, each with a
short message, instead of an unhandled 500. For more patterns, `grid recipes` prints
the SDK's worked examples (for example `grid recipes chat-with-memory`).

### The database

The app reads `process.env.DATABASE_MONGODB_URL` (with a legacy
`process.env.MONGODB_URL` fallback) inside `getDb` in
`services/web/lib/db.js` — **lazily, never at module top level** (a top-level
read fails `next build`, which imports the module for route analysis before the
grid injects the var). Never hardcode a connection string; never commit a secret.

> **Declare `needs: { ai: true, database: true }` (the canonical shape).** The
> deployer provisions Mongo, injecting
> `DATABASE_MONGODB_URL` (plus the legacy `MONGODB_URL` alias). `requires:` is
> the deprecated v1 alias — don't author new yaml with it, and never set `needs:`
> and `requires:` together (the validator rejects the combination).

## Service layout

App code lives under **`services/web/`**, not the template root. `path:` in
`cloudgrid.yaml` is the URL mount, not the filesystem path — the service named
`web` means the CLI looks for `services/web/`. Files at the root fail with
`Error: Service directory not found: …/services/web`.

## Run locally

```bash
cd services/web && npm install && cd -
grid dev          # runs Next.js with the AI gateway + DATABASE_MONGODB_URL wired
```

## Deploy

```bash
grid plug         # builds + deploys the folder (async — poll status until live)
```

A runtime deploy is asynchronous: `plug` returns `status: building`; poll status
until the app is live, then use the returned live URL. Re-plug the same entity to
update the same URL.

## File tree

```
cloudgrid.yaml                        # name + services.web (nextjs) + needs: { ai: true, database: true }
services/web/package.json             # next, react, react-dom, @cloudgrid-io/runtime, mongodb
services/web/lib/db.js                # lazy Mongo client from DATABASE_MONGODB_URL (legacy MONGODB_URL fallback)
services/web/app/layout.js            # root layout + inline CSS
services/web/app/page.js              # server component: reads chat history from Mongo
services/web/app/chat.js              # client component: sends messages, renders the log
services/web/app/api/chat/route.js    # POST: runtime.ai.chat(...) -> persist -> reply; GET: history
```

## Adapt it

- Give the assistant a persona — pass a `{ role: "system", content: "…" }`
  message ahead of the user message in the `runtime.ai.chat({ model, messages })`
  call (or pass `system:` directly alongside `messages`).
- Send prior turns as context by including the stored history in `messages`.
- Change the `messages` collection / fields; add users, sessions, titles.
- Restyle the chat UI in `layout.js` / `chat.js`.

## RAG / retrieval (not included)

To answer over **your own documents** (retrieval-augmented generation) you need a
vector store — `needs: { vector: pgvector }`. That need is **now available** —
#1545 shipped (verified live 2026-07-16) — but this template is a plain chatbot:
declare the need and build the retrieval code on top if you want RAG.
