---
name: ai-knowledge-base
when: "RAG, ask my docs, knowledge base chatbot, retrieval-augmented search over documents"
needs: ai+database
deploy: runtime
editions: all
kind: blueprint
capabilities_note: "persistent RAG — needs ai + database. Runtime app, async build, any edition (hosted: artifact_files inline; local: a folder). Declare needs:{ai:true, database:true}; the deployer injects RUNTIME_GATEWAY_URL (AI Gateway via @cloudgrid-io/runtime — works today) and DATABASE_MONGODB_URL (+legacy MONGODB_URL). The ideal embedding store needs:{vector:pgvector} (VECTOR_PGVECTOR_URL) is now AVAILABLE — #1545 shipped (verified live 2026-07-16) — but this blueprint still stores embeddings in a Mongo `chunks` collection and cosine-ranks in-app; declare vector:pgvector only if you also build the retrieval on pgvector."
summary: "A BLUEPRINT for a retrieval-augmented 'ask my docs' knowledge base — ingest documents, chunk + embed them, retrieve the nearest chunks per question, and answer grounded with citations, on persistent Next.js + Mongo + the CloudGrid AI Gateway. This is not fill-in-the-blanks app code; it ships structure + cloudgrid.yaml. Fetch the template, read AGENTS.md for the file tree / collections / RAG loop / CloudGrid wiring (needs ai+database, the pgvector note — #1545 shipped), then BUILD the app under services/web/ following it, and deploy async to a live URL (any edition)."
---

# Workflow: ai-knowledge-base

The user wants a retrieval-augmented knowledge base — an "ask my docs" chatbot
that answers questions **grounded in their own documents**, with citations, rather
than from the model's memory. That is a **persistent runtime app** (Next.js + the
grid's shared Mongo) with a **RAG loop**: ingest documents → chunk → embed → store
→ at query time embed the question, retrieve the nearest chunks, and ask the model
to answer using only those. It is the `app-with-data` shape plus embeddings +
retrieval + a grounded answer step. Both the embedding and answer calls run through
CloudGrid's **AI Gateway** (`@cloudgrid-io/runtime`).

**This is a BLUEPRINT.** Unlike a fill-in-the-blanks template, it ships
*structure* — a `cloudgrid.yaml` and an `AGENTS.md` structure guide — not finished
app code. The recipe is: fetch it, **read `AGENTS.md`**, then **build** the app
following it. Be honest that a runtime deploy is async and needs a cloudgrid.yaml and an async build.

> **Vector-store status:** the ideal embedding store is `needs: { vector: pgvector }`
> (injects `VECTOR_PGVECTOR_URL`), and it is **now available** — #1545 shipped. The
> **blueprint still stores embeddings in a Mongo `chunks` collection** and
> cosine-ranks in the app; it declares `needs: { ai: true, database: true }` and
> keeps `vector: pgvector` commented. Uncomment it only if you also build the
> retrieval on pgvector.

## 1. Edition check FIRST (pick the plug path)

A persistent app is a built + deployed container: an async build, not an
instant static drop. It works on every edition; what differs is how the files
reach the grid.

- **Hosted edition (Claude Web / hosted MCP):** write the files in the
  conversation and pass them inline to `grid_plug` as `artifact_files` (one
  entry per file, with the manifest as `cloudgrid_yaml`), then poll
  `grid_check_deploy`. A few text files plug fine; a framework build with a
  lockfile or binary assets is more reliable from the CLI
  (`npx -y @cloudgrid-io/cli@latest plug`), so say so rather than dropping
  files silently. Where this recipe says "scaffold with `grid new`" or "deploy
  the folder", do the same work inline: write the same files and plug them.
- **Local edition:** continue — scaffold, write the folder, and plug it with
  `path`.
## 2. Auth + grid

1. Ensure signed in: `grid_login_status`; if not, `grid_login`.
2. A grid is required. Respect the grid picker: if the user has more than one
   grid, ask which to use; do not assume a target.

## 3. Fetch the blueprint and READ AGENTS.md

`grid_get_template("template", "ai-knowledge-base")`. The deliverable is the
**`AGENTS.md` structure guide** — read it before writing anything. It defines:
- the `services/web/` file tree (pages, `api/documents` + `api/ask` routes, `lib/`),
- the Mongo collections (`documents`, `chunks`) + fields,
- the CloudGrid injection table (needs ai+database + the pgvector note),
- the ingest → retrieve → answer RAG loop, with lazy `lib/db.js` / `lib/ai.js` /
  `lib/retrieve.js` (cosine top-k over Mongo embeddings as shipped),
- optional auth/payments wiring via `vault:`,
- the deploy flow and the pgvector swap-in (now available — #1545 shipped).

There is no app code to copy — you generate it from the guide.

## 4. Scaffold + fill cloudgrid.yaml

`grid new <name>` — it scaffolds the project folder and a
starter `cloudgrid.yaml` with empty `services:{}` (no server entity yet; the
first `grid plug` auto-creates it from the manifest, honoring its `name:`, and
writes `.cloudgrid/link.json`). Then put the app under **`services/web/`** and
set `cloudgrid.yaml` to
the blueprint's active fields:

```yaml
name: my-knowledge-base
services:
  web:
    type: nextjs
    path: /
needs:
  ai: true
  database: true
```

**App code MUST live under `services/<name>/`** — `path:` is the URL mount, NOT
the filesystem path. **Declare `needs: { ai: true, database: true }`** (canonical)
— the deployer injects `RUNTIME_GATEWAY_URL` (routed through `@cloudgrid-io/runtime`, no API
key) and provisions Mongo, injecting `DATABASE_MONGODB_URL` (+ legacy
`MONGODB_URL`). `requires:` is the deprecated v1 alias; never author it and never
set `needs:` and `requires:` together (the validator rejects the combination).
Leave `vector: pgvector` **commented** unless you build the retrieval on pgvector
— the need is available (#1545 shipped), but this blueprint's code uses Mongo
embeddings.

## 5. Build the app following AGENTS.md

Generate the files under `services/web/` per the guide:
- **Lazy Mongo getter** — read `process.env.DATABASE_MONGODB_URL` (legacy
  `MONGODB_URL` fallback) in `lib/db.js` **inside** a getter, never at module top
  level (a top-level read fails `next build`). `lib/ai.js` just imports
  `@cloudgrid-io/runtime` — the SDK reads `RUNTIME_GATEWAY_URL` itself, so there is
  no env var to read (and none to set).
- **Ingest** (`POST /api/documents`): chunk the text (`lib/chunk.js`), `embed()`
  the chunks via `runtime.ai.embeddings({ text })` (batch: an array of vectors, so map each to its `.values`), store one
  `chunks` doc per chunk with its `embedding` array, mark the `documents` doc
  `ready`.
- **Retrieve** (`lib/retrieve.js`): embed the question, cosine-rank the Mongo
  `chunks`, return top-k `{ text, documentId, score }` — a pure function that swaps
  cleanly to a pgvector query (now available — #1545 shipped).
- **Answer** (`POST /api/ask`): retrieve top-k, prompt the model to answer ONLY
  from the provided context and to cite the chunks, `runtime.ai.chat({ model,
  system, messages })` via the AI Gateway (chat needs a model; it returns
  `{ text }`), return the answer plus source chunks so the UI shows **citations**.

## 6. Config / secrets

- The AI Gateway and Mongo need **no secrets** — they are injected by `needs:`. Do
  **NOT** set `RUNTIME_GATEWAY_URL`, `DATABASE_MONGODB_URL`, or legacy `MONGODB_URL`
  yourself; the grid injects them.
- Only if you add auth/payments: map the secret in the `vault:` block
  (`AUTH_PROVIDER_KEY` and/or `STRIPE_KEY`) and store the value with
  `grid secrets set <vault-item-key> …`. Non-secret public config → `grid env set`.

## 7. (Optional) Run locally

Mention the user can `grid dev` to run locally against the injected dev Mongo + AI
Gateway before deploying. Don't require it.

## 8. Deploy (async)

Deploy the folder with `grid_plug`. A **runtime deploy is ASYNC**: the first
response is `status: "building"`, NOT a live URL yet.
- Poll `grid_check_deploy` (or the returned poll_url) until the entity is live.
- Surface a liveness signal while it builds — never a bare silent wait.
- Only once it is live, return the deployed app URL (NOT the build/log link).

## 9. Return the live URL + iterate

Give the user the live app URL — the deliverable. To iterate, re-plug the SAME
entity so it updates the same URL. Keep it honest: this is a blueprint you built
from, the build is async, it runs on any edition, credentials are injected by the
grid (AI Gateway + Mongo via `needs`), and the blueprint stores embeddings in
Mongo (the pgvector store is available — #1545 shipped — but the shipped code
does not use it). To swap to pgvector, follow `AGENTS.md` §7.
