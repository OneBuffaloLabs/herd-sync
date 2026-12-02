// --- Vendor ---
import type PouchDB from "pouchdb-browser";

// --- HerdSync ---
import type { HerdDoc, PouchDBCtor } from "@onebuffalolabs/herd-sync";

// --- Types ---
import type { DropReceiveResult, PouchSnapshotBundle } from "@/types";

let memoryPluginRegistered = false;

async function createEphemeralMemoryDb<T extends HerdDoc>(): Promise<PouchDB.Database<T>> {
  const PouchDBModule = await import("pouchdb-browser");
  const Ctor = (PouchDBModule.default || PouchDBModule) as unknown as PouchDBCtor<T> & {
    plugin: (plugin: unknown) => void;
  };

  if (!memoryPluginRegistered) {
    const MemoryAdapterModule = await import("pouchdb-adapter-memory");
    const memoryPlugin = MemoryAdapterModule.default || MemoryAdapterModule;
    Ctor.plugin(memoryPlugin);
    memoryPluginRegistered = true;
  }

  const ephemeralName = `herd-dropbox-ephemeral-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return new Ctor(ephemeralName, { adapter: "memory" });
}

/**
 * Exports all documents (including `_revisions` history and inline `_attachments`)
 * from a local PouchDB instance into a compact UTF-8 JSON snapshot.
 */
export async function exportDatabaseSnapshot<T extends HerdDoc>(
  db: PouchDB.Database<T>
): Promise<{ bytes: Uint8Array; docCount: number }> {
  const list = await db.allDocs({ include_docs: false });
  const docs: PouchSnapshotBundle<T>["docs"] = [];

  for (const row of list.rows) {
    try {
      const fullDoc = (await db.get(row.id, {
        revs: true,
        attachments: true,
        binary: false
      })) as PouchSnapshotBundle<T>["docs"][number];
      docs.push(fullDoc);
    } catch {
      // Skip documents that were removed concurrently during export
    }
  }

  const bundle: PouchSnapshotBundle<T> = {
    version: 1,
    exportedAt: new Date().toISOString(),
    docs
  };

  const json = JSON.stringify(bundle);
  return {
    bytes: new TextEncoder().encode(json),
    docCount: docs.length
  };
}

/**
 * Decodes a snapshot bundle, loads it into an ephemeral in-memory PouchDB with `new_edits: false`
 * to preserve revision history, and runs `targetDb.replicate.from(ephemeralDb)` so PouchDB
 * merges non-conflicting documents automatically and surfaces true conflicts.
 */
export async function mergeDatabaseSnapshot<T extends HerdDoc>(
  targetDb: PouchDB.Database<T>,
  snapshotBytes: Uint8Array,
  dropId: string
): Promise<DropReceiveResult> {
  const json = new TextDecoder().decode(snapshotBytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("Decrypted drop payload is not valid JSON");
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as { version?: unknown }).version !== 1 ||
    !Array.isArray((parsed as { docs?: unknown }).docs)
  ) {
    throw new Error("Unsupported snapshot bundle format");
  }

  const bundle = parsed as PouchSnapshotBundle<T>;
  const ephemeralDb = await createEphemeralMemoryDb<T>();

  try {
    if (bundle.docs.length > 0) {
      await ephemeralDb.bulkDocs(bundle.docs, { new_edits: false });
    }

    const replication = await targetDb.replicate.from(ephemeralDb);

    return {
      dropId,
      docsRead: replication.docs_read ?? bundle.docs.length,
      docsWritten: replication.docs_written ?? 0,
      docWriteFailures: replication.doc_write_failures ?? 0
    };
  } finally {
    await ephemeralDb.destroy();
  }
}
