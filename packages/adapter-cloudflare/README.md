# `@onebuffalolabs/adapter-cloudflare`

Zero-knowledge 15-minute encrypted drop-box sync adapter for `@onebuffalolabs/herd-sync`.

## Features

- **Client-side encryption:** Derives an `AES-GCM` 256-bit key from a short pairing secret via `PBKDF2` (100,000 iterations, SHA-256) with a random 16-byte salt and 12-byte IV. The server never receives the key.
- **Real PouchDB merge:** Loads decrypted snapshots into an ephemeral `pouchdb-adapter-memory` database and runs `db.replicate.from(ephemeralDb)` so revision history is preserved and conflicts surface through `herd-sync`&apos;s `onConflict` and `conflicts` hooks.
- **Drop-in React modal:** `CloudflareSyncModal` provides a static phone-camera QR code, Copy Link / Share button, short pairing code, 15-minute countdown, and automatic `#sync=` URL hash detection.

## Usage

```tsx
"use client";

import { CloudflareAdapter, CloudflareSyncModal } from "@onebuffalolabs/adapter-cloudflare";
import { HerdSyncProvider, useHerdSync } from "@onebuffalolabs/herd-sync";

function SyncButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen}>
      Sync Devices
    </button>
  );
}

export function AppSync({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { peerAdapter } = useHerdSync();
  if (!isOpen || !(peerAdapter instanceof CloudflareAdapter)) return null;

  return <CloudflareSyncModal adapter={peerAdapter} onClose={onClose} />;
}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <HerdSyncProvider
      name="my_app_db"
      createPeerAdapter={(db) =>
        new CloudflareAdapter(db, {
          workerUrl: "https://dropbox.onebuffalolabs.com",
          appId: "my-app"
        })
      }
    >
      {children}
    </HerdSyncProvider>
  );
}
```
