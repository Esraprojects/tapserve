"use client";

import { useCallback, useEffect, useState } from "react";
import { submitOrderAction, type SubmitOrderPayload } from "@/app/[locale]/(app)/pos/actions";
import { enqueue, listOutbox, type OutboxEntry, put, remove, RETRYABLE } from "./outbox";

const SYNC_EVERY_MS = 30_000;
const CHANGED = "tapserve:outbox";

/** One sender per tab, shared by every screen that shows the outbox, so a sale is never sent twice at once. */
let busy = false;

const announce = () => window.dispatchEvent(new Event(CHANGED));

async function flushOnce(): Promise<void> {
  if (busy) return;
  busy = true;
  announce();
  try {
    for (const entry of await listOutbox()) {
      if (entry.status !== "pending") continue;
      if (!navigator.onLine) break;
      let res;
      try {
        res = await submitOrderAction(entry.payload);
      } catch {
        break; // still unreachable; try again on the next trigger
      }
      if (res.ok) await remove(entry.clientUuid);
      else if (RETRYABLE.has(res.error)) await put({ ...entry, attempts: entry.attempts + 1 });
      else await put({ ...entry, status: "failed", error: res.error, orderId: res.orderId, serverTotalSantim: res.totalSantim });
      announce();
    }
  } catch {
    // IndexedDB unavailable (private mode on some phones): nothing queued to send.
  } finally {
    busy = false;
    announce();
  }
}

/**
 * The device's outbox of orders and sales saved while offline. Sends on load, on reconnect, when the
 * tab returns and every 30 s, from whichever screen is open (the app layout mounts it on every page).
 */
export function useOutbox() {
  const [entries, setEntries] = useState<OutboxEntry[]>([]);
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const refresh = useCallback(async () => {
    setOnline(navigator.onLine);
    setSyncing(busy);
    try {
      setEntries(await listOutbox());
    } catch {
      setEntries([]);
    }
  }, []);

  const flush = useCallback(async () => {
    setOnline(navigator.onLine);
    await flushOnce();
  }, []);

  useEffect(() => {
    void refresh();
    void flush();
    const onVisible = () => document.visibilityState === "visible" && void flush();
    const onChanged = () => void refresh();
    window.addEventListener("online", flush);
    window.addEventListener("offline", onChanged);
    window.addEventListener(CHANGED, onChanged);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(flush, SYNC_EVERY_MS);
    return () => {
      window.removeEventListener("online", flush);
      window.removeEventListener("offline", onChanged);
      window.removeEventListener(CHANGED, onChanged);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [flush, refresh]);

  return {
    entries,
    online,
    syncing,
    pending: entries.filter((e) => e.status === "pending").length,
    failed: entries.filter((e) => e.status === "failed"),
    async save(payload: SubmitOrderPayload) {
      await enqueue(payload);
      announce();
    },
    async retry(entry: OutboxEntry, patch: Partial<SubmitOrderPayload> = {}) {
      await put({ ...entry, payload: { ...entry.payload, ...patch }, status: "pending", error: undefined, serverTotalSantim: undefined });
      announce();
      await flush();
    },
    async discard(entry: OutboxEntry) {
      await remove(entry.clientUuid);
      announce();
    },
  };
}
