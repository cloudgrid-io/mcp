# AGENTS.md — semantic-search template (CloudGrid wiring guide)

This template is a **runnable app**, not a blueprint — it ships real FastAPI +
React code. Read this guide, adapt the naming/metadata to the user's domain, wire
the secrets, and deploy. The four "baked-in learnings" (health-without-secrets,
startup index, `$text` guard, no `needs: vector`) are already in the code — do not
regress them.

---

## 1. File tree

Every service's code lives under `services/<name>/` — `path:` in `cloudgrid.yaml`
is the URL mount, NOT the filesystem path. Files at the repo root fail with
`Error: Service directory not found: …/services/<name>`.

```
cloudgrid.yaml                          # name + services(web,backend,refresh) + needs:{database:true}
services/web/                           # React + Vite static frontend, served at /
  package.json  vite.config.js  index.html
  src/main.jsx  App.jsx  api.js  styles.css
  src/components/SearchView.jsx ManagerLogin.jsx Settings.jsx Dashboard.jsx
services/backend/                       # FastAPI, mounted at /backend
  requirements.txt
  src/main.py                           # uvicorn app.main:app (reads PORT)
  src/app/
    main.py       config.py   db.py      search.py   indexing.py
    source.py     embeddings.py  answer.py  auth.py  passwords.py
services/refresh/                       # type: cron, run: job — scheduled reindex (§8)
  requirements.txt  README.md
  src/main.py                           # calls app.indexing.run_sync(triggered_by="cron")
  src/app/                              # VENDORED copies of the backend modules run_sync needs:
    config.py  db.py  source.py  embeddings.py  indexing.py  __init__.py
```

---

## 2. Mongo collections + fields

The grid provisions one MongoDB database (`needs: { database: true }`). Two
primary collections (`_id` is the Mongo ObjectId on every doc):

**`documents`** — one row per source document
- `title` (string), `collection` (string, free-form grouping tag, nullable),
  `date` (ISO date string, nullable) — the metadata filters.
- `source_filename` (string, unique), `source_rev` (string — content hash / rev
  for incremental sync), `file_path` (string, source-internal, never exposed).
- `has_media` (bool), `word_count` (int), `indexed_at` (Date).

**`chunks`** — one embeddable passage per document (the retrieval unit)
- `document_id` (ObjectId → documents), `chunk_index` (int),
- `content` (string — indexed by the `$text` index, returned as the passage),
- `embedding` (float[] — the semantic vector; `null` if embeddings unconfigured).

Support collections: `settings` (feature flags, synonyms, `catalog.last_refresh`),
`usage_events`, `index_reports`, `sessions`.

**Adapt the metadata to the domain:** rename/extend `collection` and `date` in
`indexing.py::_parse_metadata`, and mirror the field names in `search.py`,
`main.py`, and the web `SearchView`.

---

## 3. How CloudGrid injects the datastore

You never provision infra or set a connection string by hand. `needs:{database:
true}` provisions Mongo and injects it as an env var at `grid dev` (local) and at
runtime (after `grid plug`):

| What | Declared in cloudgrid.yaml | Injected env var(s) | Read in code |
|------|----------------------------|---------------------|--------------|
| MongoDB | `needs: { database: true }` | `DATABASE_MONGODB_URL` (+ legacy `MONGODB_URL`) | `app/db.py::get_client` (lazy) |

Read it LAZILY — `os.environ.get("DATABASE_MONGODB_URL") or
os.environ.get("MONGODB_URL")` inside `get_client()`, never at module top level.
`requires:` is the deprecated v1 alias; never author it and never set `needs:` and
`requires:` together (the validator rejects the combination).

**No `needs: vector`.** The ideal embedding store is pgvector
(`needs: { vector: pgvector }` → `VECTOR_PGVECTOR_URL`), and it is **now
available** — #1545 shipped (verified live 2026-07-16). This template still keeps
embeddings in the Mongo `chunks.embedding` float array and cosine-ranks in-app
(`search.py::_cosine`). To swap, move the vectors to pgvector and replace the
in-app cosine block with an `ORDER BY embedding <=> $q LIMIT k` query — the rest
of the pipeline is unchanged.

---

## 4. Pluggable document source (SOURCE_TYPE)

The source is where raw documents live, not the query DB. `SOURCE_TYPE` selects
the adapter in `app/source.py`; all creds are gated in `app/config.py` and read
lazily:

- **`dropbox`** (default) — read-only, offline refresh-token flow. Secrets:
  `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`, `DROPBOX_REFRESH_TOKEN`,
  `DROPBOX_FOLDER_PATH` (optional).
- **`local`** — a directory on the container filesystem. Set `LOCAL_SOURCE_PATH`
  (or add `needs: { disk: true }` and it defaults to the injected `DISK_PATH`).
- **`url`** — a manifest of document URLs. Set `URL_SOURCE_MANIFEST` to a
  newline- or comma-separated list.

**Add your own adapter:** subclass `Source` (implement `list_files()` returning
`SourceFile[]` and `download(path) -> bytes`), gate its config in
`config.py::source_configured`, and return it from `get_source()`. Text
extraction for txt/md/pdf/docx is shared in `source.extract_text`.

---

## 5. Embeddings (one config point)

`app/embeddings.py` is the single provider seam — OpenAI-compatible by default.
Secrets/config (all gated, read lazily):

- `EMBEDDINGS_API_KEY` — the key (semantic search + generated answers degrade
  gracefully to lexical/extractive when unset).
- `EMBEDDINGS_MODEL` (default `text-embedding-3-small`) — changing it changes
  vector dimensions and requires a full reindex.
- `EMBEDDINGS_BASE_URL` (default `https://api.openai.com/v1`) — point at any
  OpenAI-compatible endpoint.
- `ANSWER_MODEL` (default `gpt-4o-mini`) — the grounded-answer chat model.

This template is Python, which the Runtime SDK does not cover, so it calls the
provider directly with the customer's key from a grid secret: a supported
pattern where permitted. Keep it that way; never swap in a Cloudgrid-funded key.
These embeddings and answer calls are outside Cloudgrid AI token metering and AI
usage analytics. In newer Runtime SDK releases,
`grid recipes ai-integration-selection` prints the full selection rule.

---

## 6. Secrets via `grid secrets set`

Store secrets with the CLI; never commit them, never read them at import time:

```bash
grid secrets set EMBEDDINGS_API_KEY=sk-...
grid secrets set SOURCE_TYPE=dropbox
grid secrets set DROPBOX_APP_KEY=... DROPBOX_APP_SECRET=... DROPBOX_REFRESH_TOKEN=...
grid secrets set MANAGER_PASSWORD_HASH="$(python3 services/backend/src/app/passwords.py)"
```

`MANAGER_PASSWORD_HASH` is an scrypt hash of the manager password
(`scrypt:<n>:<r>:<p>:<salt>:<hash>`), produced by `passwords.py` (stdlib only;
it prompts for the password, so it never lands in shell history) and verified
server-side in `auth.py`. A plain sha256 hex from older versions of this
template is refused with a message to regenerate. The in-app "Change password" screen returns a new hash
to store the same way. Non-secret public config can also go via `grid env`.

---

## 7. The baked-in learnings (do NOT regress)

1. **Startup index.** `main.py` has `@app.on_event("startup")` →
   `db.ensure_indexes()`, which creates the chunks `$text` index (plus the
   documents metadata indexes) at boot. Without it, `$text` raises
   `IndexNotFound` (a 500) on an empty catalog. `ensure_indexes()` is safe to call
   repeatedly and never blocks startup if Mongo is briefly unavailable.
2. **`$text` guard.** The lexical query in `search.py` is wrapped in
   `except OperationFailure` so a missing index degrades to "lexical contributes
   nothing", never a 500 — belt-and-suspenders on top of the startup index.
3. **Health without secrets.** No secret is read at import time; every secret is
   gated inside a function (`config.py`). `GET /backend/health` needs only Mongo.
   Search/indexing degrade gracefully (empty results + a clear note) when the
   source or embeddings are unconfigured. `GET /backend/status` reports capability
   **booleans** (`source_configured`, `embeddings_configured`, …), never secret
   values.
4. **No `needs: vector`.** `needs:` is `database` only — the pgvector need is
   available (#1545 shipped), but this template's code uses Mongo embeddings (§3
   for the swap). (The scheduled cron refresh IS active — see §8.)

---

## 8. Refresh: on-demand endpoint + scheduled cron

Two refresh paths, both running the same incremental pipeline
(`indexing.run_sync`):

1. **On-demand** — the manager-only endpoint `POST /backend/admin/refresh` (wired
   to the "Refresh now" button in Settings). `triggered_by="manager"`.
2. **Scheduled** — a `type: cron`, `run: job` Python service (`services/refresh/`)
   that runs daily at `0 3 * * *` UTC and calls
   `app.indexing.run_sync(triggered_by="cron")`. This is ACTIVE — Python `type:
   cron` now validates, deploys, and fires on CLI 0.14.0 (platform #1585 fixed).

**How the cron reuses the pipeline (and the drift note).** Each CloudGrid service
builds in its own isolated container from its own folder, so a cross-folder import
of `services/backend/src/app` will not resolve. The reuse mechanism is a
**vendored copy**: the backend modules `run_sync` transitively needs —
`config.py db.py source.py embeddings.py indexing.py __init__.py` — are copied
verbatim into `services/refresh/src/app/`. The cron connects directly to the
grid-injected `DATABASE_MONGODB_URL` (no HTTP hop to the backend, no self-URL
dependency). If you change the pipeline, chunking, source adapters, embeddings, or
the schema in the backend, **re-copy the changed module(s)** into
`services/refresh/src/app/` so the scheduled run matches the endpoint. See
`services/refresh/README.md`.

**Secrets the cron needs:** the same ones as the backend, read lazily — `SOURCE_TYPE`
+ its source creds (`DROPBOX_*` / `LOCAL_SOURCE_PATH` / `URL_SOURCE_MANIFEST`) and
`EMBEDDINGS_API_KEY` (+ `EMBEDDINGS_MODEL`, `EMBEDDINGS_BASE_URL`). With none set,
the scheduled run is a clean no-op (`status: skipped`, 0 documents, exit 0), never a
crash. Its outcome lands in the same `index_reports` collection, visible via the
manager index-report and in `grid logs` as a `cron refresh: status=… files=…` line.

---

## 9. Deploy + edition note

This is a built + deployed multi-service app. Every edition can build it: hosted
through `grid_plug` with the files inline as `artifact_files`; local (Claude
Desktop / Claude Code) also through a folder `path`, or the CLI. The steps below
are the CLI path.

1. Put the code under `services/web/` and `services/backend/`; set `cloudgrid.yaml`
   to the active fields (web static+build, backend python, `needs:{database:true}`).
2. `grid plug --no-deploy` — registers the entity from the manifest (honors its
   `name:`) and writes `.cloudgrid/link.json`, without building yet.
3. `grid secrets set …` for embeddings + source + `MANAGER_PASSWORD_HASH` (§6).
4. (Optional) `grid dev` to run locally against injected dev Mongo.
5. **Build the frontend first:** `(cd services/web && npm install && npm run build)`.
   CloudGrid validates that a `type: static` service carrying a `build:` block
   already has `services/web/dist/index.html` on disk at plug time — plug fails
   validation otherwise.
6. `grid plug` — a runtime deploy is **ASYNC**: the first response is
   `status: building`, not a live URL. Poll `grid status` (surface a liveness
   signal, never a bare wait) until Ready.
7. Sign in as manager, hit "Refresh now" to index the source, then search.
   Re-plug the same entity to update the same URL.
