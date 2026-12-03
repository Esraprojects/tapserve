"use client";

import Link from "next/link";
import type { Dictionary } from "@tapserve/i18n";
import { useOutbox } from "./pos/useOutbox";

/**
 * Shown on every screen: says when the device is offline, how many orders and sales are saved on it,
 * and when they are being sent. Mounting it here also keeps the outbox sending from any page.
 */
export function OfflineStatus({ locale, t }: { locale: "am" | "en"; t: Dictionary["offline"] }) {
  const { online, pending, failed, syncing } = useOutbox();
  const n = (s: string) => s.replace("{n}", String(pending));
  if (online && !pending && !failed.length) return null;
  return (
    <div role="status" aria-live="polite" className="shrink-0">
      {!online ? (
        <p className="bg-stone-800 px-4 py-2 text-sm text-white dark:bg-stone-700">
          <span aria-hidden className="mr-1.5 inline-block h-2 w-2 rounded-full bg-amber-400 align-middle" />
          {t.banner} {pending > 0 && <strong className="font-semibold">{n(t.bannerQueued)}</strong>}
        </p>
      ) : pending > 0 ? (
        <p className="bg-brand-700 px-4 py-2 text-sm text-white"><span aria-hidden>⟳ </span>{syncing ? n(t.sendingSaved) : n(t.queued)}</p>
      ) : null}
      {failed.length > 0 && (
        <p className="bg-red-50 px-4 py-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
          {t.needsAttention}: {failed.length} ·{" "}
          <Link href={`/${locale}/pos`} className="font-semibold underline underline-offset-2">{t.retry}</Link>
        </p>
      )}
    </div>
  );
}
