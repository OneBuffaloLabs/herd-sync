/**
 * Minimal Cloudflare KV binding interface used by the drop-box worker.
 */
export interface DropsKVNamespace {
  get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null>;
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    options?: { expirationTtl?: number }
  ): Promise<void>;
}

/**
 * Worker environment bindings.
 */
export interface Env {
  DROPS_KV: DropsKVNamespace;
  ALLOWED_ORIGINS?: string;
}

/**
 * Strict 15-minute TTL in seconds for all stored drops.
 */
export const DROP_TTL_SECONDS = 900;

/**
 * Maximum encrypted payload size (25 MiB, matching Cloudflare KV value limits).
 */
export const MAX_DROP_BYTES = 25 * 1024 * 1024;

const APP_ID_REGEX = /^[a-zA-Z0-9._-]{1,64}$/;
const DROP_ID_REGEX = /^\d{6}$/;

/**
 * Checks whether a request origin is allowed by default (`localhost`, `127.0.0.1`,
 * `onebuffalolabs.com`, `*.onebuffalolabs.com`) or listed in `ALLOWED_ORIGINS`.
 */
export function isAllowedOrigin(origin: string | null, extraOrigins?: string): boolean {
  if (!origin) return false;

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  const { protocol, hostname } = parsed;
  if (protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1")) {
    return true;
  }
  if (protocol === "https:" && (hostname === "localhost" || hostname === "127.0.0.1")) {
    return true;
  }
  if (
    protocol === "https:" &&
    (hostname === "onebuffalolabs.com" || hostname.endsWith(".onebuffalolabs.com"))
  ) {
    return true;
  }

  if (extraOrigins) {
    const allowedList = extraOrigins
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (allowedList.includes(origin)) {
      return true;
    }
  }

  return false;
}

function buildCorsHeaders(origin: string | null, extraOrigins?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-App-Id",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin"
  };

  if (origin && isAllowedOrigin(origin, extraOrigins)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }

  return headers;
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...corsHeaders
    }
  });
}

function generateSixDigitId(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const value = (buf[0] ?? 0) % 1_000_000;
  return value.toString().padStart(6, "0");
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const normalized = base64.replace(/\s+/g, "");
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function buildKvKey(appId: string, dropId: string): string {
  return `drop:${appId}:${dropId}`;
}

async function parsePostBody(
  request: Request
): Promise<{ appId: string; bytes: Uint8Array } | { error: string; status: number }> {
  const contentType = request.headers.get("Content-Type") ?? "";

  if (contentType.includes("application/octet-stream")) {
    const url = new URL(request.url);
    const appId = request.headers.get("X-App-Id") ?? url.searchParams.get("appId") ?? "";
    if (!APP_ID_REGEX.test(appId)) {
      return { error: "Invalid or missing appId", status: 400 };
    }
    const buf = await request.arrayBuffer();
    if (buf.byteLength === 0) {
      return { error: "Payload cannot be empty", status: 400 };
    }
    if (buf.byteLength > MAX_DROP_BYTES) {
      return { error: "Payload exceeds 25MB limit", status: 413 };
    }
    return { appId, bytes: new Uint8Array(buf) };
  }

  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return { error: "Invalid JSON body", status: 400 };
  }

  if (typeof parsed !== "object" || parsed === null) {
    return { error: "Request body must be a JSON object", status: 400 };
  }

  const record = parsed as Record<string, unknown>;
  const appId = typeof record.appId === "string" ? record.appId : "";
  if (!APP_ID_REGEX.test(appId)) {
    return { error: "Invalid or missing appId", status: 400 };
  }

  let bytes: Uint8Array;
  if (typeof record.payload === "string") {
    try {
      bytes = decodeBase64ToBytes(record.payload);
    } catch {
      return { error: "Invalid base64 payload", status: 400 };
    }
  } else if (Array.isArray(record.payload)) {
    bytes = new Uint8Array(record.payload as number[]);
  } else {
    return { error: "Payload must be a base64 string or byte array", status: 400 };
  }

  if (bytes.byteLength === 0) {
    return { error: "Payload cannot be empty", status: 400 };
  }
  if (bytes.byteLength > MAX_DROP_BYTES) {
    return { error: "Payload exceeds 25MB limit", status: 413 };
  }

  return { appId, bytes };
}

async function handleCreateDrop(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>
): Promise<Response> {
  const parsed = await parsePostBody(request);
  if ("error" in parsed) {
    return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
  }

  const { appId, bytes } = parsed;

  let dropId = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateSixDigitId();
    const existing = await env.DROPS_KV.get(buildKvKey(appId, candidate), "arrayBuffer");
    if (existing === null) {
      dropId = candidate;
      break;
    }
  }

  if (!dropId) {
    return jsonResponse({ error: "Failed to allocate unique dropId" }, 503, corsHeaders);
  }

  const key = buildKvKey(appId, dropId);
  await env.DROPS_KV.put(key, bytes, { expirationTtl: DROP_TTL_SECONDS });

  const expiresAt = new Date(Date.now() + DROP_TTL_SECONDS * 1000).toISOString();
  return jsonResponse({ dropId, expiresAt }, 201, corsHeaders);
}

async function handleGetDrop(
  appId: string,
  dropId: string,
  env: Env,
  corsHeaders: Record<string, string>
): Promise<Response> {
  if (!APP_ID_REGEX.test(appId) || !DROP_ID_REGEX.test(dropId)) {
    return jsonResponse({ error: "Invalid appId or dropId" }, 400, corsHeaders);
  }

  const payload = await env.DROPS_KV.get(buildKvKey(appId, dropId), "arrayBuffer");
  if (payload === null) {
    return jsonResponse({ error: "Drop not found or expired" }, 404, corsHeaders);
  }

  return new Response(payload, {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-store",
      ...corsHeaders
    }
  });
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get("Origin");
    const corsHeaders = buildCorsHeaders(origin, env.ALLOWED_ORIGINS);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;

    if (request.method === "POST" && pathname === "/v1/drops") {
      return handleCreateDrop(request, env, corsHeaders);
    }

    if (request.method === "GET" && pathname.startsWith("/v1/drops/")) {
      const segments = pathname.slice("/v1/drops/".length).split("/");
      if (segments.length === 2 && segments[0] && segments[1]) {
        return handleGetDrop(segments[0], segments[1], env, corsHeaders);
      }
      return jsonResponse({ error: "Invalid drop path" }, 400, corsHeaders);
    }

    return jsonResponse({ error: "Not found" }, 404, corsHeaders);
  }
};

export default worker;
