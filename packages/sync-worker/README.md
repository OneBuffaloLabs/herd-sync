# `@onebuffalolabs/sync-worker`

Zero-knowledge 15-minute encrypted drop-box Cloudflare Worker for `@onebuffalolabs/herd-sync`.

## What It Does

- Stores encrypted snapshots in Cloudflare KV under `drop:{appId}:{dropId}` with a strict 15-minute (`900s`) TTL.
- Enforces a 25 MB max payload size.
- Never decrypts payloads on the server.
- Allows CORS from `localhost`, `127.0.0.1`, `*.onebuffalolabs.com`, and any comma-separated origins in `ALLOWED_ORIGINS`.

## Endpoints

- `POST /v1/drops` &mdash; Accepts JSON `{ appId, payload }` (base64 or byte array) or `application/octet-stream` with `X-App-Id` / `?appId=`. Returns `{ dropId, expiresAt }`.
- `GET /v1/drops/:appId/:dropId` &mdash; Returns the encrypted bytes, or `404` if missing or expired.

## Setup &amp; Deployment

### 1. Log in to Cloudflare

```bash
cd packages/sync-worker
npx wrangler login
```

### 2. Create the KV namespace

```bash
npx wrangler kv namespace create DROPS_KV
```

Copy the `id` Wrangler prints.

### 3. Configure Wrangler

Choose one of these options:

- **Keep your KV ID out of git (recommended):** Copy `wrangler.toml` to `wrangler.local.toml` (already gitignored) and paste your `DROPS_KV` `id` there. The `dev` and `deploy` scripts automatically use `wrangler.local.toml` when it exists.
- **Commit the KV ID:** Paste your `DROPS_KV` `id` directly into `wrangler.toml`.

```toml
[[kv_namespaces]]
binding = "DROPS_KV"
id = "your-kv-namespace-id"
```

### 4. Deploy

```bash
pnpm --filter @onebuffalolabs/sync-worker run deploy
```

### 5. Attach a Custom Domain (Production only)

In the Cloudflare Dashboard, open **Workers &amp; Pages** &rarr; **herd-dropbox** &rarr; **Settings** &rarr; **Domains &amp; Routes** &rarr; **Add Custom Domain**, and bind `sync.onebuffalolabs.com` to **Production**.

### 6. Smoke Test

```bash
curl -s https://sync.onebuffalolabs.com/v1/drops/grit/000000
# {"error":"Drop not found or expired"}
```
