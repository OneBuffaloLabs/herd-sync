import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PouchDB from "pouchdb-browser";
import {
  processDatabaseConflicts,
  type HerdDoc,
  type PouchDBCtor
} from "@onebuffalolabs/herd-sync";
import { CloudflareAdapter } from "@/CloudflareAdapter";

interface NoteDoc extends HerdDoc {
  title: string;
  body?: string;
}

/**
 * In-memory mock of the herd-dropbox Cloudflare Worker HTTP API.
 * Enforces zero-knowledge binary storage, appId isolation, and expiry.
 */
function createMockWorkerFetch() {
  const drops = new Map<string, { bytes: Uint8Array; expiresAtMs: number }>();
  let counter = 100_000;

  const fetchMock: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const method = init?.method ?? "GET";

    if (method === "POST" && url.pathname === "/v1/drops") {
      const headers = new Headers(init?.headers);
      const appId = headers.get("X-App-Id") ?? "default";
      const dropId = String(counter++);
      const bodyBuffer =
        init?.body instanceof ArrayBuffer
          ? init.body
          : new Uint8Array(init?.body as unknown as ArrayBuffer).buffer;
      const expiresAtMs = Date.now() + 900_000;

      drops.set(`${appId}:${dropId}`, {
        bytes: new Uint8Array(bodyBuffer.slice(0)),
        expiresAtMs
      });

      return new Response(
        JSON.stringify({
          dropId,
          expiresAt: new Date(expiresAtMs).toISOString()
        }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      );
    }

    if (method === "GET" && url.pathname.startsWith("/v1/drops/")) {
      const parts = url.pathname.slice("/v1/drops/".length).split("/");
      const appId = parts[0] ?? "";
      const dropId = parts[1] ?? "";
      const entry = drops.get(`${appId}:${dropId}`);

      if (!entry || Date.now() >= entry.expiresAtMs) {
        return new Response(JSON.stringify({ error: "Drop not found or expired" }), {
          status: 404,
          headers: { "Content-Type": "application/json" }
        });
      }

      return new Response(entry.bytes.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/octet-stream" }
      });
    }

    return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
  };

  return { fetchMock, drops };
}

describe("CloudflareAdapter", () => {
  let dbA: PouchDB.Database<NoteDoc>;
  let dbB: PouchDB.Database<NoteDoc>;

  beforeEach(() => {
    const Ctor = PouchDB as unknown as PouchDBCtor<NoteDoc>;
    dbA = new Ctor(`cf_test_a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    dbB = new Ctor(`cf_test_b_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  });

  afterEach(async () => {
    await dbA.destroy();
    await dbB.destroy();
  });

  it("uploads an encrypted drop and merges non-conflicting docs into another PouchDB", async () => {
    const { fetchMock, drops } = createMockWorkerFetch();

    await dbA.put({ _id: "doc-a", title: "From Device A", updatedAt: "2026-12-02T10:00:00.000Z" });
    await dbB.put({ _id: "doc-b", title: "From Device B", updatedAt: "2026-12-02T10:01:00.000Z" });

    const adapterA = new CloudflareAdapter(dbA, {
      workerUrl: "https://dropbox.onebuffalolabs.com",
      appId: "grit",
      shareBaseUrl: "https://grit.onebuffalolabs.com",
      fetchFn: fetchMock
    });
    const adapterB = new CloudflareAdapter(dbB, {
      workerUrl: "https://dropbox.onebuffalolabs.com",
      appId: "grit",
      fetchFn: fetchMock
    });

    const created = await adapterA.createDrop();
    expect(created.code).toMatch(/^\d{6}-[A-Z0-9]{6}$/);
    expect(created.shareUrl).toBe(`https://grit.onebuffalolabs.com#sync=${created.code}`);

    // Verify server only holds ciphertext (plaintext title must not appear in stored bytes)
    const stored = drops.get(`grit:${created.dropId}`);
    expect(stored).toBeDefined();
    const storedText = new TextDecoder().decode(stored?.bytes);
    expect(storedText).not.toContain("From Device A");

    const received = await adapterB.receiveDrop(created.shareUrl);
    expect(received.docsWritten).toBe(1);

    const docFromA = await dbB.get("doc-a");
    const docFromB = await dbB.get("doc-b");
    expect(docFromA.title).toBe("From Device A");
    expect(docFromB.title).toBe("From Device B");
  });

  it("throws a clear error and transitions to error state on expired or 404 drops", async () => {
    const { fetchMock, drops } = createMockWorkerFetch();

    const adapterA = new CloudflareAdapter(dbA, {
      workerUrl: "https://dropbox.onebuffalolabs.com",
      appId: "grit",
      fetchFn: fetchMock
    });
    const adapterB = new CloudflareAdapter(dbB, {
      workerUrl: "https://dropbox.onebuffalolabs.com",
      appId: "grit",
      fetchFn: fetchMock
    });

    const created = await adapterA.createDrop();
    // Expire the drop on the server
    const entry = drops.get(`grit:${created.dropId}`);
    if (entry) {
      entry.expiresAtMs = Date.now() - 1000;
    }

    await expect(adapterB.receiveDrop(created.code)).rejects.toThrow(/not found or expired/i);
    expect(adapterB.getStatus().state).toBe("error");
    expect(adapterB.getStatus().error).toMatch(/not found or expired/i);

    await expect(adapterB.receiveDrop("999999-ABCDEF")).rejects.toThrow(/not found or expired/i);
  });

  it("preserves revision history on merge and triggers herd-sync onConflict for divergent edits", async () => {
    const { fetchMock } = createMockWorkerFetch();

    // 1. Seed a shared root document on Device A and sync it to Device B
    await dbA.put({
      _id: "shared-note",
      title: "Root Title",
      body: "Initial",
      updatedAt: "2026-12-02T10:00:00.000Z"
    });

    const adapterA = new CloudflareAdapter(dbA, {
      workerUrl: "https://dropbox.onebuffalolabs.com",
      appId: "grit",
      fetchFn: fetchMock
    });
    const adapterB = new CloudflareAdapter(dbB, {
      workerUrl: "https://dropbox.onebuffalolabs.com",
      appId: "grit",
      fetchFn: fetchMock
    });

    const initialDrop = await adapterA.createDrop();
    await adapterB.receiveDrop(initialDrop.code);

    // 2. Edit the same document independently on both devices while offline
    const docOnA = await dbA.get("shared-note");
    await dbA.put({
      ...docOnA,
      title: "Edited on A",
      updatedAt: "2026-12-02T10:05:00.000Z"
    });

    const docOnB = await dbB.get("shared-note");
    await dbB.put({
      ...docOnB,
      title: "Edited on B",
      updatedAt: "2026-12-02T10:06:00.000Z"
    });

    // 3. Device A sends a drop, Device B receives it -> real PouchDB conflict!
    const conflictDrop = await adapterA.createDrop();
    await adapterB.receiveDrop(conflictDrop.code);

    const docWithConflicts = (await dbB.get("shared-note", { conflicts: true })) as NoteDoc & {
      _conflicts?: string[];
    };
    expect(docWithConflicts._conflicts?.length).toBe(1);

    // 4. Verify herd-sync conflict processor invokes onConflict and resolves the branch
    const onConflict = vi.fn(async ({ localDoc, remoteDoc }) => ({
      ...localDoc,
      title: `${localDoc.title} + ${remoteDoc.title}`
    }));

    const remaining = await processDatabaseConflicts<NoteDoc>(dbB, {
      docIds: ["shared-note"],
      onConflict
    });

    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(remaining).toHaveLength(0);

    const resolved = await dbB.get("shared-note", { conflicts: true });
    expect(resolved.title).toContain("Edited on");
    expect((resolved as NoteDoc & { _conflicts?: string[] })._conflicts).toBeUndefined();
  });
});
