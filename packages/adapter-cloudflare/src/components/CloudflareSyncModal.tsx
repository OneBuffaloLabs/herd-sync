"use client";

// --- React ---
import React, { useCallback, useEffect, useState } from "react";

// --- Vendor ---
import { QRCodeSVG } from "qrcode.react";

// --- Adapter & Crypto ---
import type { CloudflareAdapter } from "@/CloudflareAdapter";
import { extractPairingCodeFromHash } from "@/crypto/dropboxCrypto";

// --- Types ---
import type {
  DropCreateResult,
  DropReceiveResult,
  SyncModalClassNames,
  SyncModalColors
} from "@/types";

export interface CloudflareSyncModalProps {
  adapter: CloudflareAdapter;
  onClose: () => void;
  initialCode?: string | null;
  classNames?: SyncModalClassNames;
  colors?: SyncModalColors;
}

type ModalTab = "send" | "receive";

function formatCountdown(remainingMs: number): string {
  if (remainingMs <= 0) return "00:00";
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Modal for zero-knowledge 15-minute encrypted drop-box sync via static QR code,
 * shareable `#sync=` link, or short pairing code.
 */
export function CloudflareSyncModal({
  adapter,
  onClose,
  initialCode,
  classNames,
  colors
}: CloudflareSyncModalProps) {
  const detectedHashCode =
    initialCode ??
    (typeof window !== "undefined" ? extractPairingCodeFromHash(window.location.hash) : null);

  const [activeTab, setActiveTab] = useState<ModalTab>(detectedHashCode ? "receive" : "send");
  const [drop, setDrop] = useState<DropCreateResult | null>(null);
  const [isCreating, setIsCreating] = useState<boolean>(false);
  const [remainingMs, setRemainingMs] = useState<number>(0);
  const [copiedLabel, setCopiedLabel] = useState<"link" | "code" | null>(null);

  const [codeInput, setCodeInput] = useState<string>(detectedHashCode ?? "");
  const [isReceiving, setIsReceiving] = useState<boolean>(false);
  const [receiveResult, setReceiveResult] = useState<DropReceiveResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCreateDrop = useCallback(async () => {
    setIsCreating(true);
    setError(null);
    setCopiedLabel(null);
    try {
      const created = await adapter.createDrop();
      setDrop(created);
      setRemainingMs(Math.max(0, Date.parse(created.expiresAt) - Date.now()));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to create sync drop");
    } finally {
      setIsCreating(false);
    }
  }, [adapter]);

  useEffect(() => {
    if (activeTab === "send" && !drop && !isCreating && !error) {
      void handleCreateDrop();
    }
  }, [activeTab, drop, isCreating, error, handleCreateDrop]);

  useEffect(() => {
    if (!drop) return;
    const expiresAtMs = Date.parse(drop.expiresAt);
    const tick = () => {
      setRemainingMs(Math.max(0, expiresAtMs - Date.now()));
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [drop]);

  const handleCopy = async (text: string, label: "link" | "code") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLabel(label);
      setTimeout(() => setCopiedLabel(null), 2000);
    } catch {
      setError("Could not copy to clipboard");
    }
  };

  const handleShare = async () => {
    if (!drop) return;
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: "Sync Data",
          text: `Use code ${drop.code} to sync your data`,
          url: drop.shareUrl
        });
        return;
      } catch {
        // Fall back to clipboard copy if user cancels or share fails
      }
    }
    await handleCopy(drop.shareUrl, "link");
  };

  const handleReceiveSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsReceiving(true);
    setError(null);
    setReceiveResult(null);
    try {
      const result = await adapter.receiveDrop(codeInput);
      setReceiveResult(result);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to receive sync drop");
    } finally {
      setIsReceiving(false);
    }
  };

  const canNativeShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const isExpired = drop !== null && remainingMs <= 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Encrypted Drop-Box Sync"
      className={
        classNames?.overlay ?? "fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      }
      style={colors?.overlay ? { backgroundColor: colors.overlay } : undefined}
    >
      <div
        className={
          classNames?.dialog ??
          "w-full max-w-md rounded-2xl border border-neutral-200 bg-white p-6 shadow-xl"
        }
        style={{
          backgroundColor: colors?.background,
          color: colors?.text,
          borderColor: colors?.border
        }}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className={classNames?.heading ?? "text-lg font-semibold"}>Sync Devices</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sync modal"
            className={
              classNames?.closeButton ??
              "rounded-lg px-2 py-1 text-lg leading-none opacity-70 hover:opacity-100"
            }
          >
            &times;
          </button>
        </div>

        <div className="mb-5 grid grid-cols-2 gap-2 rounded-xl bg-neutral-100 p-1">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setActiveTab("send");
            }}
            className={
              activeTab === "send"
                ? (classNames?.primaryButton ??
                  "rounded-lg bg-neutral-900 px-3 py-2 text-sm font-medium text-white")
                : (classNames?.secondaryButton ??
                  "rounded-lg px-3 py-2 text-sm font-medium text-neutral-700")
            }
            style={
              activeTab === "send" && colors?.primary
                ? { backgroundColor: colors.primary, color: colors.primaryText }
                : undefined
            }
          >
            Send
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setActiveTab("receive");
            }}
            className={
              activeTab === "receive"
                ? (classNames?.primaryButton ??
                  "rounded-lg bg-neutral-900 px-3 py-2 text-sm font-medium text-white")
                : (classNames?.secondaryButton ??
                  "rounded-lg px-3 py-2 text-sm font-medium text-neutral-700")
            }
            style={
              activeTab === "receive" && colors?.primary
                ? { backgroundColor: colors.primary, color: colors.primaryText }
                : undefined
            }
          >
            Receive
          </button>
        </div>

        {error && (
          <p
            role="alert"
            className={
              classNames?.errorText ?? "mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-700"
            }
            style={colors?.error ? { color: colors.error } : undefined}
          >
            {error}
          </p>
        )}

        {activeTab === "send" ? (
          <div className="flex flex-col items-center gap-4 text-center">
            {isCreating && (
              <p className={classNames?.text ?? "py-8 text-sm text-neutral-600"}>
                Encrypting and uploading snapshot...
              </p>
            )}

            {!isCreating && drop && (
              <>
                <div
                  className={
                    classNames?.qrContainer ?? "rounded-xl border border-neutral-200 bg-white p-4"
                  }
                  style={{ backgroundColor: colors?.qrBackground ?? "#ffffff" }}
                >
                  <QRCodeSVG
                    value={drop.shareUrl}
                    size={192}
                    level="L"
                    bgColor={colors?.qrBackground ?? "#ffffff"}
                    fgColor={colors?.qrForeground ?? "#000000"}
                  />
                </div>

                <p className={classNames?.text ?? "text-xs text-neutral-600"}>
                  Scan with your phone camera, or enter this code on your other device:
                </p>

                <div className="flex items-center gap-2">
                  <code className="rounded-lg bg-neutral-100 px-3 py-1.5 font-mono text-lg font-semibold tracking-wider text-neutral-900">
                    {drop.code}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy(drop.code, "code")}
                    className={
                      classNames?.secondaryButton ??
                      "rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium"
                    }
                  >
                    {copiedLabel === "code" ? "Copied" : "Copy"}
                  </button>
                </div>

                <div className="flex w-full gap-2">
                  <button
                    type="button"
                    onClick={() => void handleShare()}
                    className={
                      classNames?.primaryButton ??
                      "flex-1 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white"
                    }
                    style={
                      colors?.primary
                        ? { backgroundColor: colors.primary, color: colors.primaryText }
                        : undefined
                    }
                  >
                    {copiedLabel === "link"
                      ? "Link Copied"
                      : canNativeShare
                        ? "Share Link"
                        : "Copy Link"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCreateDrop()}
                    className={
                      classNames?.secondaryButton ??
                      "rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium"
                    }
                    style={
                      colors?.secondary
                        ? { backgroundColor: colors.secondary, color: colors.secondaryText }
                        : undefined
                    }
                  >
                    New Code
                  </button>
                </div>

                <p className={classNames?.text ?? "text-xs text-neutral-500"}>
                  {isExpired
                    ? "Drop expired. Generate a new code to sync."
                    : `Expires in ${formatCountdown(remainingMs)} (${drop.docCount} docs)`}
                </p>
              </>
            )}

            {!isCreating && !drop && (
              <button
                type="button"
                onClick={() => void handleCreateDrop()}
                className={
                  classNames?.primaryButton ??
                  "w-full rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white"
                }
                style={
                  colors?.primary
                    ? { backgroundColor: colors.primary, color: colors.primaryText }
                    : undefined
                }
              >
                Create Sync Drop
              </button>
            )}
          </div>
        ) : (
          <form onSubmit={(e) => void handleReceiveSubmit(e)} className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Pairing code or sync link
              <input
                type="text"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                placeholder="482910-X7K9Q2"
                autoComplete="off"
                className={
                  classNames?.input ??
                  "rounded-lg border border-neutral-300 px-3 py-2 font-mono text-sm uppercase"
                }
                style={
                  colors?.inputBackground ? { backgroundColor: colors.inputBackground } : undefined
                }
              />
            </label>

            <button
              type="submit"
              disabled={isReceiving || codeInput.trim().length === 0}
              className={
                classNames?.primaryButton ??
                "rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              }
              style={
                colors?.primary
                  ? { backgroundColor: colors.primary, color: colors.primaryText }
                  : undefined
              }
            >
              {isReceiving ? "Decrypting & Merging..." : "Receive & Merge"}
            </button>

            {receiveResult && (
              <div className="flex flex-col gap-3">
                <div
                  className={
                    classNames?.successHeading ??
                    "rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800"
                  }
                  style={colors?.success ? { color: colors.success } : undefined}
                >
                  Merged {receiveResult.docsWritten} updated docs ({receiveResult.docsRead} read).
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setReceiveResult(null);
                    setActiveTab("send");
                    void handleCreateDrop();
                  }}
                  className={
                    classNames?.secondaryButton ??
                    "rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium"
                  }
                  style={
                    colors?.secondary
                      ? { backgroundColor: colors.secondary, color: colors.secondaryText }
                      : undefined
                  }
                >
                  Send merged snapshot back
                </button>
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
