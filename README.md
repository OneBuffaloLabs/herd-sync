# HerdSync

A modular, local-first synchronization toolkit designed for static Next.js applications (`output: 'export'`). Persist application state locally in IndexedDB and synchronize across remote CouchDB servers, directly between browsers via WebRTC, or asynchronously using a zero-knowledge 15-minute Cloudflare drop-box.

---

## Workspace Packages

| Package                                                               | Version | Description                                                                                                |
| :-------------------------------------------------------------------- | :------ | :--------------------------------------------------------------------------------------------------------- |
| [`@onebuffalolabs/herd-sync`](./packages/core)                        | `0.2.1` | Core client-side database provider, reactive `useHerdDoc` hook, CouchDB sync adapter, and conflict engine. |
| [`@onebuffalolabs/adapter-cloudflare`](./packages/adapter-cloudflare) | `0.1.0` | Zero-knowledge 15-minute encrypted drop-box adapter with static QR codes, short codes, and PouchDB merge.  |
| [`@onebuffalolabs/adapter-webrtc`](./packages/adapter-webrtc)         | `0.3.0` | Zero-backend peer-to-peer sync adapter using WebRTC data channels and QR-code signaling.                   |
| [`@onebuffalolabs/sync-worker`](./packages/sync-worker)               | `0.1.0` | Shared Cloudflare Worker storing encrypted drops in KV with a strict 15-minute (`900s`) TTL.               |
| `playground`                                                          | `0.1.1` | Reference Next.js 15 playground verifying persistence, replication, and camera scanning.                   |

---

## Quick Start

Install the core package in your Next.js application:

```bash
pnpm add @onebuffalolabs/herd-sync

```

Wrap your application tree in `HerdSyncProvider` and read/write reactive documents using `useHerdDoc`:

```tsx
"use client";

import { HerdSyncProvider, useHerdDoc, type HerdDoc } from "@onebuffalolabs/herd-sync";

interface Note extends HerdDoc {
  body: string;
}

function NoteEditor() {
  const { doc, save } = useHerdDoc<Note>("daily_note", { body: "" });

  return <textarea value={doc?.body || ""} onChange={(e) => void save({ body: e.target.value })} />;
}

export default function App() {
  return (
    <HerdSyncProvider name="notes_db">
      <NoteEditor />
    </HerdSyncProvider>
  );
}
```

### Cloudflare Drop-Box Sync

For simple cross-device sync without live peer connections, install `@onebuffalolabs/adapter-cloudflare` and pair it with `CloudflareSyncModal`:

```tsx
"use client";

import { CloudflareAdapter, CloudflareSyncModal } from "@onebuffalolabs/adapter-cloudflare";
import { useHerdSync } from "@onebuffalolabs/herd-sync";

// Pass createPeerAdapter={(db) => new CloudflareAdapter(db, { workerUrl, appId })} to HerdSyncProvider
function SyncDialog({ onClose }: { onClose: () => void }) {
  const { peerAdapter } = useHerdSync();
  if (!(peerAdapter instanceof CloudflareAdapter)) return null;

  return <CloudflareSyncModal adapter={peerAdapter} onClose={onClose} />;
}
```

Everything is encrypted client-side with PBKDF2 and AES-GCM-256. The secret stays in the `#sync=` URL hash or short pairing code and is never sent to the worker. Received drops replicate through an ephemeral in-memory PouchDB so revision history and `onConflict` hooks work normally.

Detailed hook documentation and adapter guides can be found in each package directory:

- [Core Sync Engine Documentation](./packages/core/README.md)
- [WebRTC P2P Adapter Documentation](./packages/adapter-webrtc/README.md)

---

## Monorepo Development

HerdSync is built with Turborepo, pnpm workspaces, TypeScript, and Vitest.

```bash
# Install workspace dependencies
pnpm install

# Build all packages and the static Next.js playground
pnpm build

# Start local dev server in watch mode
pnpm dev

# Execute Vitest test suites (PouchDB lifecycle, backoff, WebRTC LWW)
pnpm test

# Run ESLint v9 Flat Config across packages
pnpm lint

# Check formatting
pnpm format:check

# Run full pre-publish verification gate
pnpm verify

```

---

## Releases and Deployment

Publishing to the public npm registry is scoped under the `@onebuffalolabs` organization.

### 1. Version Bumping

Run from the root directory to advance workspace versions:

```bash
# Patch release (e.g., 0.1.0 -> 0.1.1)
pnpm --filter @onebuffalolabs/herd-sync --filter @onebuffalolabs/adapter-cloudflare --filter @onebuffalolabs/adapter-webrtc exec npm version patch

# Minor release (e.g., 0.1.0 -> 0.2.0)
pnpm --filter @onebuffalolabs/herd-sync --filter @onebuffalolabs/adapter-cloudflare --filter @onebuffalolabs/adapter-webrtc exec npm version minor

```

### 2. Publishing to npm

The `pnpm release` script executes the complete verification suite (`format:check`, `lint`, `test`, `build`) before publishing:

```bash
# Log in to npm (must belong to onebuffalolabs organization)
npm login

# Run full verification pipeline and publish
pnpm release

```

### 3. Deploying the Drop-Box Worker

Create a Cloudflare KV namespace, set its ID in `packages/sync-worker/wrangler.toml`, and deploy:

```bash
cd packages/sync-worker
npx wrangler kv namespace create DROPS_KV
npx wrangler deploy
```

---

> HerdSync is an open-source initiative developed and maintained by [OneBuffaloLabs.com](https://onebuffalolabs.com).
