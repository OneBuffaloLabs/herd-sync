// --- Vendor ---
import type PouchDB from "pouchdb-browser";

// --- Types ---
import type { HerdDoc } from "@onebuffalolabs/herd-sync";

/**
 * Configuration options for CloudflareAdapter.
 */
export interface CloudflareAdapterOptions {
  /** Base URL of the deployed herd-dropbox Cloudflare Worker (e.g. "https://dropbox.onebuffalolabs.com"). */
  workerUrl: string;
  /** Namespace identifier for the host application (e.g. "grit"). */
  appId: string;
  /** Optional base URL used when generating shareable QR links (defaults to window.location.origin + window.location.pathname). */
  shareBaseUrl?: string;
  /** Optional custom fetch implementation (useful for testing). */
  fetchFn?: typeof fetch;
}

/**
 * Result returned after creating and uploading an encrypted drop.
 */
export interface DropCreateResult {
  dropId: string;
  secret: string;
  /** Combined pairing code in `{dropId}-{secret}` format (e.g. "482910-X7K9Q2"). */
  code: string;
  /** Full shareable URL with `#sync={dropId}-{secret}` hash fragment. */
  shareUrl: string;
  expiresAt: string;
  docCount: number;
}

/**
 * Summary returned after downloading, decrypting, and merging a drop.
 */
export interface DropReceiveResult {
  dropId: string;
  docsRead: number;
  docsWritten: number;
  docWriteFailures: number;
}

/**
 * Serialized PouchDB snapshot envelope stored inside an encrypted drop.
 */
export interface PouchSnapshotBundle<T extends HerdDoc = HerdDoc> {
  version: 1;
  exportedAt: string;
  docs: Array<
    T & {
      _revisions?: {
        start: number;
        ids: string[];
      };
      _attachments?: PouchDB.Core.Attachments;
    }
  >;
}

/**
 * Optional className overrides for CloudflareSyncModal, matching adapter-webrtc theming.
 */
export interface SyncModalClassNames {
  overlay?: string;
  dialog?: string;
  heading?: string;
  text?: string;
  primaryButton?: string;
  secondaryButton?: string;
  input?: string;
  qrContainer?: string;
  closeButton?: string;
  errorText?: string;
  successHeading?: string;
  floatingWidget?: string;
}

/**
 * Optional color overrides for CloudflareSyncModal, matching adapter-webrtc theming.
 */
export interface SyncModalColors {
  overlay?: string;
  background?: string;
  text?: string;
  border?: string;
  primary?: string;
  primaryText?: string;
  secondary?: string;
  secondaryText?: string;
  inputBackground?: string;
  qrBackground?: string;
  qrForeground?: string;
  success?: string;
  error?: string;
}
