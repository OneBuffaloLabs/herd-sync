import { describe, expect, it } from "vitest";
import {
  decryptDropPayload,
  encryptDropPayload,
  extractPairingCodeFromHash,
  generatePairingSecret,
  parsePairingCode
} from "@/crypto/dropboxCrypto";

describe("dropboxCrypto", () => {
  it("encrypts and decrypts payloads round-trip using PBKDF2 + AES-GCM-256", async () => {
    const secret = generatePairingSecret(6);
    const plaintext = new TextEncoder().encode(
      JSON.stringify({ version: 1, docs: [{ _id: "note-1", title: "Hello" }] })
    );

    const encrypted = await encryptDropPayload(plaintext, secret);
    expect(encrypted.byteLength).toBeGreaterThan(plaintext.byteLength + 28);

    const decrypted = await decryptDropPayload(encrypted, secret);
    expect(new TextDecoder().decode(decrypted)).toBe(new TextDecoder().decode(plaintext));
  });

  it("rejects decryption with an incorrect secret", async () => {
    const plaintext = new TextEncoder().encode("sensitive-local-data");
    const encrypted = await encryptDropPayload(plaintext, "X7K9Q2");

    await expect(decryptDropPayload(encrypted, "WRONG1")).rejects.toThrow(/Decryption failed/);
  });

  it("parses pairing codes from raw codes, hash fragments, and full URLs", () => {
    expect(parsePairingCode("482910-x7k9q2")).toEqual({
      dropId: "482910",
      secret: "X7K9Q2"
    });
    expect(parsePairingCode("#sync=482910-X7K9Q2")).toEqual({
      dropId: "482910",
      secret: "X7K9Q2"
    });
    expect(parsePairingCode("https://grit.onebuffalolabs.com/app#sync=482910-X7K9Q2")).toEqual({
      dropId: "482910",
      secret: "X7K9Q2"
    });
    expect(() => parsePairingCode("invalid")).toThrow(/Invalid pairing code/);
  });

  it("extracts #sync= pairing code from window.location.hash", () => {
    expect(extractPairingCodeFromHash("#sync=482910-X7K9Q2")).toBe("482910-X7K9Q2");
    expect(extractPairingCodeFromHash("#other=123")).toBeNull();
    expect(extractPairingCodeFromHash("")).toBeNull();
  });
});
