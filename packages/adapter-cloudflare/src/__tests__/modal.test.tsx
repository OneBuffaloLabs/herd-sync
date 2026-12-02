import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudflareAdapter } from "@/CloudflareAdapter";
import { CloudflareSyncModal } from "@/components/CloudflareSyncModal";

describe("CloudflareSyncModal", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("offers a one-tap 'Send merged snapshot back' button after receiving a drop", async () => {
    const receiveDrop = vi.fn(async () => ({
      dropId: "482910",
      docsRead: 3,
      docsWritten: 2,
      docWriteFailures: 0
    }));
    const createDrop = vi.fn(async () => ({
      dropId: "551234",
      secret: "M8P4Q9",
      code: "551234-M8P4Q9",
      shareUrl: "https://grit.onebuffalolabs.com#sync=551234-M8P4Q9",
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      docCount: 5
    }));

    const adapter = {
      receiveDrop,
      createDrop
    } as unknown as CloudflareAdapter;

    await act(async () => {
      root.render(
        <CloudflareSyncModal
          adapter={adapter}
          initialCode="482910-X7K9Q2"
          onClose={() => undefined}
        />
      );
    });

    const form = container.querySelector("form");
    expect(form).not.toBeNull();

    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(receiveDrop).toHaveBeenCalledWith("482910-X7K9Q2");
    expect(container.textContent).toContain("Merged 2 updated docs (3 read).");

    const sendBackBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Send merged snapshot back")
    );
    expect(sendBackBtn).toBeDefined();

    await act(async () => {
      sendBackBtn?.click();
    });

    expect(createDrop).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("551234-M8P4Q9");
  });
});
