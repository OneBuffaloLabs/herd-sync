import { describe, expect, it } from "vitest";
import worker, { DROP_TTL_SECONDS, type DropsKVNamespace, type Env, MAX_DROP_BYTES } from "@/index";

interface StoredEntry {
  value: ArrayBuffer;
  expirationTtl?: number;
  storedAt: number;
}

class MemoryDropsKV implements DropsKVNamespace {
  readonly store = new Map<string, StoredEntry>();
  nowMs = 1_700_000_000_000;

  async get(key: string, _type: "arrayBuffer"): Promise<ArrayBuffer | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expirationTtl !== undefined) {
      const expiresAtMs = entry.storedAt + entry.expirationTtl * 1000;
      if (this.nowMs >= expiresAtMs) {
        this.store.delete(key);
        return null;
      }
    }
    return entry.value;
  }

  async put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    options?: { expirationTtl?: number }
  ): Promise<void> {
    let buffer: ArrayBuffer;
    if (typeof value === "string") {
      buffer = new TextEncoder().encode(value).buffer;
    } else if (value instanceof Uint8Array) {
      buffer = value.slice().buffer;
    } else {
      buffer = value.slice(0);
    }

    this.store.set(key, {
      value: buffer,
      expirationTtl: options?.expirationTtl,
      storedAt: this.nowMs
    });
  }
}

function createEnv(kv: DropsKVNamespace, extraOrigins?: string): Env {
  return {
    DROPS_KV: kv,
    ALLOWED_ORIGINS: extraOrigins
  };
}

describe("herd-dropbox Cloudflare Worker", () => {
  it("stores encrypted base64 payload with 900s TTL and retrieves it by appId and dropId", async () => {
    const kv = new MemoryDropsKV();
    const env = createEnv(kv);
    const plainBytes = new Uint8Array([10, 20, 30, 40, 50]);
    const base64Payload = Buffer.from(plainBytes).toString("base64");

    const postRes = await worker.fetch(
      new Request("https://dropbox.onebuffalolabs.com/v1/drops", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://grit.onebuffalolabs.com"
        },
        body: JSON.stringify({ appId: "grit", payload: base64Payload })
      }),
      env
    );

    expect(postRes.status).toBe(201);
    expect(postRes.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://grit.onebuffalolabs.com"
    );

    const created = (await postRes.json()) as { dropId: string; expiresAt: string };
    expect(created.dropId).toMatch(/^\d{6}$/);
    expect(Date.parse(created.expiresAt)).toBeGreaterThan(Date.now());

    const stored = kv.store.get(`drop:grit:${created.dropId}`);
    expect(stored).toBeDefined();
    expect(stored?.expirationTtl).toBe(DROP_TTL_SECONDS);

    const getRes = await worker.fetch(
      new Request(`https://dropbox.onebuffalolabs.com/v1/drops/grit/${created.dropId}`, {
        method: "GET",
        headers: { Origin: "http://localhost:3000" }
      }),
      env
    );

    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:3000");
    const receivedBytes = new Uint8Array(await getRes.arrayBuffer());
    expect(Array.from(receivedBytes)).toEqual([10, 20, 30, 40, 50]);
  });

  it("supports raw application/octet-stream uploads", async () => {
    const kv = new MemoryDropsKV();
    const env = createEnv(kv);
    const binary = new Uint8Array([1, 2, 3, 4]);

    const postRes = await worker.fetch(
      new Request("https://dropbox.onebuffalolabs.com/v1/drops", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-App-Id": "notes"
        },
        body: binary
      }),
      env
    );

    expect(postRes.status).toBe(201);
    const { dropId } = (await postRes.json()) as { dropId: string };

    const getRes = await worker.fetch(
      new Request(`https://dropbox.onebuffalolabs.com/v1/drops/notes/${dropId}`, {
        method: "GET"
      }),
      env
    );

    expect(getRes.status).toBe(200);
    expect(Array.from(new Uint8Array(await getRes.arrayBuffer()))).toEqual([1, 2, 3, 4]);
  });

  it("isolates drops by appId namespace", async () => {
    const kv = new MemoryDropsKV();
    const env = createEnv(kv);

    const postRes = await worker.fetch(
      new Request("https://dropbox.onebuffalolabs.com/v1/drops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appId: "app-alpha",
          payload: Buffer.from("secret-blob").toString("base64")
        })
      }),
      env
    );

    const { dropId } = (await postRes.json()) as { dropId: string };

    const wrongAppRes = await worker.fetch(
      new Request(`https://dropbox.onebuffalolabs.com/v1/drops/app-beta/${dropId}`, {
        method: "GET"
      }),
      env
    );

    expect(wrongAppRes.status).toBe(404);
  });

  it("returns 404 for missing or expired drops after 15 minutes", async () => {
    const kv = new MemoryDropsKV();
    const env = createEnv(kv);

    const postRes = await worker.fetch(
      new Request("https://dropbox.onebuffalolabs.com/v1/drops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appId: "grit",
          payload: Buffer.from("ephemeral").toString("base64")
        })
      }),
      env
    );

    const { dropId } = (await postRes.json()) as { dropId: string };

    // Advance clock by 15 minutes (900 seconds)
    kv.nowMs += DROP_TTL_SECONDS * 1000;

    const expiredRes = await worker.fetch(
      new Request(`https://dropbox.onebuffalolabs.com/v1/drops/grit/${dropId}`, {
        method: "GET"
      }),
      env
    );

    expect(expiredRes.status).toBe(404);

    const missingRes = await worker.fetch(
      new Request("https://dropbox.onebuffalolabs.com/v1/drops/grit/999999", {
        method: "GET"
      }),
      env
    );

    expect(missingRes.status).toBe(404);
  });

  it("rejects payloads exceeding 25MB with 413", async () => {
    const kv = new MemoryDropsKV();
    const env = createEnv(kv);
    const oversized = new Uint8Array(MAX_DROP_BYTES + 1);

    const postRes = await worker.fetch(
      new Request("https://dropbox.onebuffalolabs.com/v1/drops", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-App-Id": "grit"
        },
        body: oversized
      }),
      env
    );

    expect(postRes.status).toBe(413);
  });

  it("omits Access-Control-Allow-Origin for disallowed origins and handles OPTIONS preflight", async () => {
    const kv = new MemoryDropsKV();
    const env = createEnv(kv);

    const disallowedRes = await worker.fetch(
      new Request("https://dropbox.onebuffalolabs.com/v1/drops/grit/123456", {
        method: "OPTIONS",
        headers: { Origin: "https://evil.example.com" }
      }),
      env
    );

    expect(disallowedRes.status).toBe(204);
    expect(disallowedRes.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const allowedRes = await worker.fetch(
      new Request("https://dropbox.onebuffalolabs.com/v1/drops/grit/123456", {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:5173" }
      }),
      env
    );

    expect(allowedRes.status).toBe(204);
    expect(allowedRes.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
  });
});
