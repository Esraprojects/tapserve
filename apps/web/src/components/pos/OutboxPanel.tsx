"use client";

import { useState } from "react";
import { formatETB } from "@tapserve/core";
import type { Dictionary } from "@tapserve/i18n";
import type { OutboxEntry } from "./outbox";

type Locale = "am" | "en";

/**
 * Orders and sales from this device that need a person's decision before they can be sent.
 * (Offline status and the waiting count are shown on every screen by OfflineStatus.)
 */
export function OutboxPanel({ locale, t, failed, onRetry, onDiscard, describe }: {
  locale: Locale;
  t: Pick<Dictionary, "offline" | "pos" | "domain" | "errors">;
  failed: OutboxEntry[];
  onRetry: (entry: OutboxEntry, fix?: "append" | "acceptTotal") => void;
  onDiscard: (entry: OutboxEntry) => void;
  describe: (entry: OutboxEntry) => { title: string; total: number };
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  if (!failed.length) return null;
  // Only offer to charge an amount the cashier can see.
  const repriced = (e: OutboxEntry) => e.error === "price_changed" && e.payload.payment != null && e.serverTotalSantim != null;
  const reason = (code?: string) => (code && (t.domain as Record<string, string>)[code]) || t.errors.unknown;

  return (
    <div className="mb-3 space-y-2" aria-live="polite">
      {failed.map((entry) => {
        const d = describe(entry);
        return (
          <div key={entry.clientUuid} className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm dark:border-red-900 dark:bg-red-950/40">
            <p className="font-semibold text-red-800 dark:text-red-200">{t.offline.needsAttention}</p>
            <p className="mt-0.5">{d.title} · <span className="tabular-nums">{formatETB(d.total, locale)}</span></p>
            <p className="mt-0.5 text-red-700 dark:text-red-300">{reason(entry.error)}</p>
            {repriced(entry) && (
              <p className="mt-0.5 font-medium tabular-nums">
                {t.offline.priceWas
                  .replace("{old}", formatETB(entry.payload.payment!.expectedTotalSantim, locale))
                  .replace("{new}", formatETB(entry.serverTotalSantim!, locale))}
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              {entry.error === "table_occupied" && (
                <button type="button" onClick={() => onRetry(entry, "append")} className="rounded-lg bg-brand-600 min-h-11 px-3 py-1.5 font-medium text-white">
                  {t.offline.addToOpen}
                </button>
              )}
              {repriced(entry) && (
                <button type="button" onClick={() => onRetry(entry, "acceptTotal")} className="rounded-lg bg-brand-600 min-h-11 px-3 py-1.5 font-medium text-white">
                  {t.offline.chargeNewTotal.replace("{total}", formatETB(entry.serverTotalSantim!, locale))}
                </button>
              )}
              {entry.orderId && (
                <a href={`/${locale}/orders/${entry.orderId}`} className="inline-flex items-center rounded-lg border border-stone-300 min-h-11 px-3 py-1.5 dark:border-stone-600">
                  {t.offline.openOrder}
                </a>
              )}
              {!repriced(entry) && (
                <button type="button" onClick={() => onRetry(entry)} className="rounded-lg border border-stone-300 min-h-11 px-3 py-1.5 dark:border-stone-600">
                  {t.offline.retry}
                </button>
              )}
              {confirming === entry.clientUuid ? (
                <button type="button" onClick={() => onDiscard(entry)} className="rounded-lg bg-red-600 min-h-11 px-3 py-1.5 text-white">
                  {entry.orderId ? t.offline.orderKept : t.offline.discardConfirm}
                </button>
              ) : (
                <button type="button" onClick={() => setConfirming(entry.clientUuid)} className="min-h-11 px-2 py-1.5 text-red-700 underline dark:text-red-300">
                  {t.offline.discard}
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
