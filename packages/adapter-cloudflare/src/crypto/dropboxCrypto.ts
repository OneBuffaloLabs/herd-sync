const SECRET_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const PAYLOAD_VERSION = 1;
const HEADER_BYTES = 1 + SALT_BYTES + IV_BYTES;

const DROP_CODE_REGEX = /^(\d{6})-([A-Za-z0-9]{4,32})$/;

/**
 * Generates an unambiguous uppercase alphanumeric pairing secret.
 */
export function generatePairingSecret(length = 6): string {
  const randomBytes = new Uint8Array(length);
  crypto.getRandomValues(randomBytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    const byte = randomBytes[i] ?? 0;
    out += SECRET_ALPHABET[byte % SECRET_ALPHABET.length] ?? "X";
  }
  return out;
}

/**
 * Extracts a `{dropId}-{secret}` pairing code from a URL hash such as `#sync=482910-X7K9Q2`.
 */
export function extractPairingCodeFromHash(hash: string): string | null {
  if (!hash) return null;
  const cleaned = hash.startsWith("#") ? hash.slice(1) : hash;
  const params = new URLSearchParams(cleaned);
  const syncValue = params.get("sync");
  if (!syncValue) return null;
  const normalized = syncValue.trim().toUpperCase();
  return DROP_CODE_REGEX.test(normalized) ? normalized : null;
}

/**
 * Parses a pairing code, `#sync=` hash, or full share URL into `{ dropId, secret }`.
 */
export function parsePairingCode(input: string): { dropId: string; secret: string } {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("Pairing code is required");
  }

  let candidate = trimmed;
  const hashIndex = trimmed.indexOf("#");
  if (hashIndex !== -1) {
    const extracted = extractPairingCodeFromHash(trimmed.slice(hashIndex));
    if (!extracted) {
      throw new Error("Invalid sync link format");
    }
    candidate = extracted;
  } else if (trimmed.toLowerCase().startsWith("sync=")) {
    const extracted = extractPairingCodeFromHash(trimmed);
    if (!extracted) {
      throw new Error("Invalid sync code format");
    }
    candidate = extracted;
  }

  const normalized = candidate.toUpperCase();
  const match = DROP_CODE_REGEX.exec(normalized);
  if (!match || !match[1] || !match[2]) {
    throw new Error("Invalid pairing code. Expected format like 482910-X7K9Q2");
  }

  return { dropId: match[1], secret: match[2] };
}

async function deriveAesKey(
  secret: string,
  salt: Uint8Array,
  usage: KeyUsage[]
): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret.toUpperCase()),
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: salt.buffer.slice(salt.byteOffset, salt.byteOffset + salt.byteLength) as ArrayBuffer,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256"
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    usage
  );
}

/**
 * Encrypts plaintext bytes client-side with PBKDF2 + AES-GCM-256 and a random 12-byte IV.
 * Output wire format: `[1-byte version][16-byte salt][12-byte iv][ciphertext]`.
 */
export async function encryptDropPayload(
  plaintext: Uint8Array,
  secret: string
): Promise<Uint8Array> {
  const salt = new Uint8Array(SALT_BYTES);
  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(salt);
  crypto.getRandomValues(iv);

  const key = await deriveAesKey(secret, salt, ["encrypt"]);
  const plainBuffer = plaintext.buffer.slice(
    plaintext.byteOffset,
    plaintext.byteOffset + plaintext.byteLength
  ) as ArrayBuffer;
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plainBuffer);

  const cipherBytes = new Uint8Array(ciphertext);
  const packed = new Uint8Array(HEADER_BYTES + cipherBytes.byteLength);
  packed[0] = PAYLOAD_VERSION;
  packed.set(salt, 1);
  packed.set(iv, 1 + SALT_BYTES);
  packed.set(cipherBytes, HEADER_BYTES);
  return packed;
}

/**
 * Decrypts a drop payload produced by `encryptDropPayload` using the pairing secret.
 */
export async function decryptDropPayload(packed: Uint8Array, secret: string): Promise<Uint8Array> {
  if (packed.byteLength <= HEADER_BYTES) {
    throw new Error("Encrypted payload is truncated or empty");
  }
  if (packed[0] !== PAYLOAD_VERSION) {
    throw new Error(`Unsupported encrypted payload version: ${String(packed[0])}`);
  }

  const salt = packed.slice(1, 1 + SALT_BYTES);
  const iv = packed.slice(1 + SALT_BYTES, HEADER_BYTES);
  const ciphertext = packed.slice(HEADER_BYTES);

  const key = await deriveAesKey(secret, salt, ["decrypt"]);
  try {
    const plainBuffer = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
    return new Uint8Array(plainBuffer);
  } catch {
    throw new Error("Decryption failed. Check that the pairing code is correct.");
  }
}
