// --- Vendor ---
import type PouchDB from "pouchdb-browser";

// --- HerdSync ---
import type { HerdDoc, HerdSyncStatus, SyncAdapter } from "@onebuffalolabs/herd-sync";

// --- Crypto & Snapshot ---
import {
  decryptDropPayload,
  encryptDropPayload,
  generatePairingSecret,
  parsePairingCode
} from "@/crypto/dropboxCrypto";
import { exportDatabaseSnapshot, mergeDatabaseSnapshot } from "@/snapshot/pouchSnapshot";

// --- Types ---
import type { CloudflareAdapterOptions, DropCreateResult, DropReceiveResult } from "@/types";

/**
 * Zero-knowledge 15-minute encrypted drop-box SyncAdapter for HerdSync.
 * Exports local PouchDB snapshots, encrypts them client-side with AES-GCM-256,
 * and merges received drops through an ephemeral in-memory PouchDB replication.
 */
export class CloudflareAdapter<T extends HerdDoc = HerdDoc> implements SyncAdapter {
  private readonly db: PouchDB.Database<T>;
  private readonly workerUrl: string;
  private readonly appId: string;
  private readonly shareBaseUrl?: string;
  private readonly fetchFn: typeof fetch;

  private status: HerdSyncStatus = {
    state: "idle",
    lastSyncedAt: null,
    pendingPushes: 0,
    error: null,
    disconnectReason: null
  };

  private readonly subscribers = new Set<(status: HerdSyncStatus) => void>();

  constructor(db: PouchDB.Database<T>, options: CloudflareAdapterOptions) {
    this.db = db;
    this.workerUrl = options.workerUrl.replace(/\/+$/, "");
    this.appId = options.appId;
    this.shareBaseUrl = options.shareBaseUrl;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  }

  start(): void {
    this.updateStatus({
      state: "idle",
      error: null,
      disconnectReason: null
    });
  }

  async stop(): Promise<void> {
    this.updateStatus({
      state: "disconnected",
      disconnectReason: "manual"
    });
  }

  getStatus(): HerdSyncStatus {
    return { ...this.status };
  }

  subscribe(callback: (status: HerdSyncStatus) => void): () => void {
    this.subscribers.add(callback);
    callback(this.getStatus());
    return () => {
      this.subscribers.delete(callback);
    };
  }

  /**
   * Exports the local PouchDB database, encrypts it client-side with a fresh pairing secret,
   * and uploads the ciphertext to the Cloudflare Worker drop-box (15-minute TTL).
   */
  async createDrop(): Promise<DropCreateResult> {
    this.updateStatus({ state: "syncing", error: null, disconnectReason: null });

    try {
      const { bytes, docCount } = await exportDatabaseSnapshot(this.db);
      const secret = generatePairingSecret(6);
      const encrypted = await encryptDropPayload(bytes, secret);

      const response = await this.fetchFn(`${this.workerUrl}/v1/drops`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-App-Id": this.appId
        },
        body: encrypted.buffer.slice(
          encrypted.byteOffset,
          encrypted.byteOffset + encrypted.byteLength
        ) as ArrayBuffer
      });

      if (!response.ok) {
        const message = await this.readErrorMessage(response, "Failed to create sync drop");
        throw new Error(message);
      }

      const data = (await response.json()) as { dropId: string; expiresAt: string };
      const code = `${data.dropId}-${secret}`;
      const shareUrl = this.buildShareUrl(code);

      this.updateStatus({
        state: "connected",
        lastSyncedAt: new Date().toISOString(),
        error: null
      });

      return {
        dropId: data.dropId,
        secret,
        code,
        shareUrl,
        expiresAt: data.expiresAt,
        docCount
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to create sync drop";
      this.updateStatus({ state: "error", error: message });
      throw err instanceof Error ? err : new Error(message);
    }
  }

  /**
   * Downloads an encrypted drop by `{dropId}-{secret}` (or full `#sync=` URL),
   * decrypts it locally, and replicates it into the host PouchDB via an ephemeral in-memory DB.
   */
  async receiveDrop(codeOrUrl: string): Promise<DropReceiveResult> {
    const { dropId, secret } = parsePairingCode(codeOrUrl);
    this.updateStatus({ state: "syncing", error: null, disconnectReason: null });

    try {
      const url = `${this.workerUrl}/v1/drops/${encodeURIComponent(this.appId)}/${encodeURIComponent(dropId)}`;
      const response = await this.fetchFn(url, { method: "GET" });

      if (response.status === 404) {
        throw new Error("Drop not found or expired (drops expire after 15 minutes).");
      }
      if (!response.ok) {
        const message = await this.readErrorMessage(response, "Failed to fetch sync drop");
        throw new Error(message);
      }

      const encryptedBytes = new Uint8Array(await response.arrayBuffer());
      const plaintextBytes = await decryptDropPayload(encryptedBytes, secret);
      const result = await mergeDatabaseSnapshot(this.db, plaintextBytes, dropId);

      this.updateStatus({
        state: "connected",
        lastSyncedAt: new Date().toISOString(),
        error: null
      });

      return result;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to receive sync drop";
      this.updateStatus({ state: "error", error: message });
      throw err instanceof Error ? err : new Error(message);
    }
  }

  private buildShareUrl(code: string): string {
    if (this.shareBaseUrl) {
      const cleanBase = this.shareBaseUrl.split("#")[0] ?? this.shareBaseUrl;
      return `${cleanBase}#sync=${code}`;
    }
    if (typeof window !== "undefined") {
      return `${window.location.origin}${window.location.pathname}#sync=${code}`;
    }
    return `#sync=${code}`;
  }

  private async readErrorMessage(response: Response, fallback: string): Promise<string> {
    try {
      const data = (await response.json()) as { error?: unknown };
      if (typeof data.error === "string" && data.error.trim().length > 0) {
        return data.error;
      }
    } catch {
      // Ignore non-JSON error bodies
    }
    return `${fallback} (HTTP ${response.status})`;
  }

  private updateStatus(partial: Partial<HerdSyncStatus>): void {
    this.status = { ...this.status, ...partial };
    const snapshot = this.getStatus();
    for (const listener of this.subscribers) {
      listener(snapshot);
    }
  }
}
