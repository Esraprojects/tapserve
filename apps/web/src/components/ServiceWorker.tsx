"use client";

import { useEffect } from "react";

/**
 * Registers the offline service worker in production builds, then asks it to save the screens this
 * user works in, so they open even if the internet drops before they were ever visited.
 */
export function ServiceWorker({ warm = [] }: { warm?: string[] }) {
  const key = warm.join("|");
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Not fatal: the app still works online, and the outbox still queues orders.
    });
    if (!key || !navigator.onLine) return;
    const urls = key.split("|");
    // Wait until the page itself has finished loading, so saving screens never slows it down.
    const timer = window.setTimeout(() => {
      void navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage({ type: "warm", urls }));
    }, 3_000);
    return () => window.clearTimeout(timer);
  }, [key]);
  return null;
}
