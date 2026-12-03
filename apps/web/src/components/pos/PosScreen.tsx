"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { formatETB } from "@tapserve/core";
import type { Dictionary } from "@tapserve/i18n";
import type { Menu, MenuItem, MenuVariant } from "@tapserve/db";
import { submitOrderAction, type SubmitOrderPayload } from "@/app/[locale]/(app)/pos/actions";
import { OutboxPanel } from "./OutboxPanel";
import { useOutbox } from "./useOutbox";

type Locale = "am" | "en";

interface CartLine {
  key: string;
  item: MenuItem;
  variant: MenuVariant;
  quantity: number;
  notes: string;
  modifierIds: string[];
}

interface Props {
  locale: Locale;
  t: Pick<Dictionary, "pos" | "menu" | "domain" | "errors" | "offline" | "bill">;
  menu: Menu;
  tables: { id: string; name: string; status: string }[];
  initialTableId: string | null;
  existingOrder: { id: string; orderNo: number; tableName: string | null } | null;
  /** Cafés and coffee houses: sell at the counter by default. */
  counterFirst: boolean;
  /** Ways to pay at the counter, for sales taken while offline (empty if this user cannot take payment). */
  paymentMethods: { code: string; name_am: string; name_en: string; needsReference: boolean }[];
}

type OrderType = "dine_in" | "takeaway" | "delivery" | "counter";

const pick = (locale: Locale, am: string, en: string) => (locale === "am" ? am || en : en || am);

function newUuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
    (Number(c) ^ (Math.random() * 16) >> (Number(c) / 4)).toString(16));
}

export function PosScreen({ locale, t, menu, tables, initialTableId, existingOrder, counterFirst, paymentMethods }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [categoryId, setCategoryId] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [fastingOnly, setFastingOnly] = useState(false);
  const [cart, setCart] = useState<CartLine[]>([]);
  const types: OrderType[] = counterFirst ? ["counter", "takeaway", "delivery", "dine_in"] : ["dine_in", "takeaway", "delivery", "counter"];
  const [type, setType] = useState<OrderType>(initialTableId ? "dine_in" : types[0]!);
  const [tableId, setTableId] = useState<string>(initialTableId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** A counter sale that could not reach the server: the cashier takes payment and it is saved as paid. */
  const [offlineSale, setOfflineSale] = useState<SubmitOrderPayload | null>(null);
  const payTitleRef = useRef<HTMLHeadingElement>(null);
  const salePending = offlineSale !== null;
  useEffect(() => {
    // When the offline payment sheet opens, take keyboard and screen-reader focus to it.
    if (salePending) payTitleRef.current?.focus();
  }, [salePending]);
  const [method, setMethod] = useState(paymentMethods[0]?.code ?? "");
  const [reference, setReference] = useState("");
  const [tendered, setTendered] = useState("");
  const outbox = useOutbox();

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return menu.categories
      .filter((c) => categoryId === "all" || c.id === categoryId)
      .flatMap((c) => c.items)
      .filter((i) => !fastingOnly || i.is_fasting)
      .filter((i) => !q || i.name_am.toLowerCase().includes(q) || i.name_en.toLowerCase().includes(q));
  }, [menu, categoryId, query, fastingOnly]);

  const modifierGroups = useMemo(() => new Map(menu.modifierGroups.map((g) => [g.id, g])), [menu]);
  const modifierPrice = (ids: string[]) =>
    menu.modifierGroups.flatMap((g) => g.modifiers).filter((m) => ids.includes(m.id)).reduce((s, m) => s + m.price_delta_santim, 0);
  const total = cart.reduce((s, l) => s + (l.variant.price_santim + modifierPrice(l.modifierIds)) * l.quantity, 0);

  function add(item: MenuItem, variant: MenuVariant) {
    if (!item.is_available) return;
    setCart((lines) => {
      const same = lines.find((l) => l.variant.id === variant.id && !l.notes && l.modifierIds.length === 0);
      if (same) return lines.map((l) => (l === same ? { ...l, quantity: l.quantity + 1 } : l));
      return [...lines, { key: newUuid(), item, variant, quantity: 1, notes: "", modifierIds: [] }];
    });
  }

  function update(key: string, patch: Partial<CartLine>) {
    setCart((lines) => lines.map((l) => (l.key === key ? { ...l, ...patch } : l)).filter((l) => l.quantity > 0));
  }

  function submit() {
    setError(null);
    setNotice(null);
    if (!existingOrder && type === "dine_in" && !tableId) {
      setError(t.domain.table_required);
      return;
    }
    const payload: SubmitOrderPayload = {
      locale,
      clientUuid: newUuid(),
      orderId: existingOrder?.id,
      type,
      tableId: type === "dine_in" ? tableId : null,
      items: cart.map((l) => ({
        variantId: l.variant.id,
        quantity: l.quantity,
        notes: l.notes || undefined,
        modifierIds: l.modifierIds.length ? l.modifierIds : undefined,
      })),
    };
    const canPayHere = !existingOrder && type === "counter" && paymentMethods.length > 0;
    const keepOffline = async () => {
      if (canPayHere) {
        setOfflineSale(payload);
        setReference("");
        setTendered("");
        return;
      }
      // Keep the order on this device; the outbox sends it when the line is back.
      await outbox.save(payload);
      setCart([]);
      setNotice(t.offline.savedOffline);
    };
    startTransition(async () => {
      if (!navigator.onLine) return keepOffline();
      try {
        const res = await submitOrderAction(payload);
        if (res.ok) {
          setCart([]);
          router.push(`/${locale}/orders/${res.orderId}`);
        } else {
          setError((t.domain as Record<string, string>)[res.error] ?? t.errors.unknown);
        }
      } catch {
        await keepOffline(); // network failure
      }
    });
  }

  const chosen = paymentMethods.find((m) => m.code === method);
  const itemCount = cart.reduce((n, l) => n + l.quantity, 0);
  const tenderedSantim = Math.round(Number(tendered.replace(",", ".")) * 100) || 0;

  async function saveOfflineSale(paid: boolean) {
    if (!offlineSale) return;
    if (paid && chosen?.needsReference && !reference.trim()) {
      setError(t.domain.reference_required);
      return;
    }
    await outbox.save(paid
      ? { ...offlineSale, payment: { methodCode: method, reference: reference.trim() || undefined, expectedTotalSantim: total } }
      : offlineSale);
    setOfflineSale(null);
    setCart([]);
    setError(null);
    setNotice(paid ? t.offline.savedPaid.replace("{method}", chosen ? pick(locale, chosen.name_am, chosen.name_en) : method) : t.offline.savedOffline);
  }

  const variantPrice = new Map(menu.categories.flatMap((c) => c.items).flatMap((i) => i.variants.map((v) => [v.id, { item: i, price: v.price_santim }] as const)));
  function describeEntry(p: SubmitOrderPayload) {
    const names = p.items.map((l) => {
      const v = variantPrice.get(l.variantId);
      return `${l.quantity}× ${v ? pick(locale, v.item.name_am, v.item.name_en) : "?"}`;
    });
    const table = tables.find((x) => x.id === p.tableId)?.name;
    const paidWith = p.payment && paymentMethods.find((m) => m.code === p.payment!.methodCode);
    return {
      title: [table ?? t.pos.types[p.type], names.join(", "),
        p.payment ? t.offline.paidOffline.replace("{method}", paidWith ? pick(locale, paidWith.name_am, paidWith.name_en) : p.payment.methodCode) : ""]
        .filter(Boolean).join(" · "),
      total: p.items.reduce((s, l) => s + (variantPrice.get(l.variantId)?.price ?? 0) * l.quantity, 0),
    };
  }

  const freeTables = tables.filter((x) => x.status === "free" || x.id === initialTableId);

  return (
    <div className="flex min-h-[calc(100dvh-3.5rem)] flex-col md:h-full md:min-h-0 md:flex-row">
      <section className="flex min-h-0 flex-1 flex-col p-4">
        <div className="mb-3 flex flex-wrap gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.menu.search}
            aria-label={t.menu.search}
            className="input min-w-40 flex-1 py-2"
          />
          <button
            type="button"
            onClick={() => setFastingOnly((f) => !f)}
            aria-pressed={fastingOnly}
            className={`rounded-xl border px-3 text-sm font-medium ${fastingOnly ? "border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-700/20 dark:text-brand-100" : "border-stone-300 dark:border-stone-700"}`}
          >
            {t.menu.fastingOnly}
          </button>
        </div>
        <div className="mb-3 flex gap-2 overflow-x-auto pb-1" role="tablist">
          {[{ id: "all", label: t.menu.all }, ...menu.categories.map((c) => ({ id: c.id, label: pick(locale, c.name_am, c.name_en) }))].map((c) => (
            <button
              key={c.id}
              role="tab"
              aria-selected={categoryId === c.id}
              onClick={() => setCategoryId(c.id)}
              className={`shrink-0 rounded-full px-4 py-2 text-sm font-medium ${categoryId === c.id ? "bg-brand-600 text-white" : "bg-stone-200 dark:bg-stone-800"}`}
            >
              {c.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3 xl:grid-cols-4">
          {items.flatMap((item) =>
            item.variants.map((variant) => (
              <button
                key={variant.id}
                onClick={() => add(item, variant)}
                disabled={!item.is_available}
                className="flex min-h-20 flex-col justify-between rounded-2xl border border-stone-200 bg-white p-3 text-left active:scale-[0.98] disabled:opacity-40 dark:border-stone-700 dark:bg-stone-900"
              >
                <span className="font-medium leading-tight">
                  {pick(locale, item.name_am, item.name_en)}
                  {(variant.name_am || variant.name_en) && <span className="text-stone-500"> · {pick(locale, variant.name_am, variant.name_en)}</span>}
                </span>
                <span className="mt-2 flex items-center justify-between text-sm">
                  <span className="tabular-nums text-stone-600 dark:text-stone-300">{formatETB(variant.price_santim, locale)}</span>
                  {item.is_fasting && <span className="rounded-full bg-brand-50 px-2 text-xs text-brand-700 dark:bg-brand-700/20 dark:text-brand-100">ፆም</span>}
                  {!item.is_available && <span className="text-xs">{t.menu.soldOut}</span>}
                </span>
              </button>
            )),
          )}
        </div>
      </section>

      {cart.length > 0 && !offlineSale && (
        // Phones show the menu above the order, so keep the count and total in reach while tapping items.
        <a href="#pos-cart" className="fixed inset-x-3 bottom-[4.75rem] z-10 flex items-center justify-between rounded-xl bg-brand-700 px-4 py-3 text-white shadow-lg md:hidden">
          <span className="text-sm">{itemCount === 1 ? t.pos.itemOne : t.pos.itemCount.replace("{n}", String(itemCount))} · <strong className="tabular-nums">{formatETB(total, locale)}</strong></span>
          <span className="text-sm font-semibold">{t.pos.viewOrder} <span aria-hidden>↓</span></span>
        </a>
      )}
      <aside id="pos-cart" tabIndex={-1} className={`flex scroll-mt-4 flex-col outline-none md:overflow-y-auto border-t border-stone-200 bg-white p-4 ${cart.length && !offlineSale ? "pb-20 md:pb-4" : ""} md:w-96 md:border-l md:border-t-0 dark:border-stone-800 dark:bg-stone-900`}>
        <h2 className="mb-3 text-lg font-semibold">
          {existingOrder ? t.pos.addToOrder.replace("{no}", String(existingOrder.orderNo)) : t.pos.cart}
        </h2>
        <OutboxPanel
          locale={locale}
          t={t}
          failed={outbox.failed}
          onRetry={(entry, fix) => void outbox.retry(entry,
            fix === "append" ? { appendIfTableBusy: true }
            : fix === "acceptTotal" && entry.payload.payment ? { payment: { ...entry.payload.payment, acceptServerTotal: true } }
            : {})}
          onDiscard={(entry) => void outbox.discard(entry)}
          describe={(entry) => describeEntry(entry.payload)}
        />

        {!existingOrder && (
          <div className="mb-3 space-y-2">
            <div className="flex gap-1 rounded-xl bg-stone-100 p-1 dark:bg-stone-800" role="radiogroup" aria-label={t.pos.type}>
              {types.map((x) => (
                <button key={x} type="button" role="radio" aria-checked={type === x} onClick={() => setType(x)}
                  tabIndex={type === x ? 0 : -1} onKeyDown={(e) => moveInRadioGroup(e, types, type, setType)}
                  className={`min-h-11 flex-1 rounded-lg py-2 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${type === x ? "bg-white shadow-sm dark:bg-stone-700" : "text-stone-600 dark:text-stone-300"}`}>
                  {t.pos.types[x]}
                </button>
              ))}
            </div>
            {type === "dine_in" && (
              <select value={tableId} onChange={(e) => setTableId(e.target.value)} className="input py-2" aria-label={t.pos.table}>
                <option value="">{t.pos.chooseTable}</option>
                {freeTables.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            )}
          </div>
        )}

        <ul className={`space-y-2 overflow-y-auto ${offlineSale ? "max-h-40 flex-none" : "min-h-24 flex-1"}`}>
          {cart.length === 0 && <li className="py-6 text-center text-sm text-stone-500">{t.pos.cartEmpty}</li>}
          {cart.map((line) => (
            <li key={line.key} className="rounded-xl border border-stone-200 p-2 dark:border-stone-700">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{pick(locale, line.item.name_am, line.item.name_en)}</p>
                  <p className="text-sm tabular-nums text-stone-500">
                    {formatETB((line.variant.price_santim + modifierPrice(line.modifierIds)) * line.quantity, locale)}
                  </p>
                </div>
                <button aria-label={t.pos.oneLess.replace("{item}", pick(locale, line.item.name_am, line.item.name_en))} onClick={() => update(line.key, { quantity: line.quantity - 1 })} className="h-11 w-11 rounded-lg bg-stone-100 text-xl dark:bg-stone-800">−</button>
                <span className="w-6 text-center tabular-nums" aria-live="polite">{line.quantity}</span>
                <button aria-label={t.pos.oneMore.replace("{item}", pick(locale, line.item.name_am, line.item.name_en))} onClick={() => update(line.key, { quantity: line.quantity + 1 })} className="h-11 w-11 rounded-lg bg-stone-100 text-xl dark:bg-stone-800">+</button>
              </div>
              {line.item.modifier_group_ids.map((gid) => modifierGroups.get(gid)).filter(Boolean).map((group) => (
                <div key={group!.id} className="mt-2 flex flex-wrap gap-1">
                  {group!.modifiers.map((m) => {
                    const on = line.modifierIds.includes(m.id);
                    return (
                      <button key={m.id} aria-pressed={on}
                        onClick={() => update(line.key, { modifierIds: on ? line.modifierIds.filter((x) => x !== m.id) : [...line.modifierIds, m.id] })}
                        className={`rounded-full border px-2.5 py-1 text-xs ${on ? "border-brand-500 bg-brand-50 dark:bg-brand-700/20" : "border-stone-300 dark:border-stone-700"}`}>
                        {pick(locale, m.name_am, m.name_en)}
                      </button>
                    );
                  })}
                </div>
              ))}
              <input value={line.notes} onChange={(e) => update(line.key, { notes: e.target.value })}
                placeholder={t.pos.notePlaceholder} aria-label={t.pos.note} maxLength={300}
                className="mt-2 w-full rounded-lg border border-stone-200 bg-transparent px-2 py-1.5 text-sm dark:border-stone-700" />
            </li>
          ))}
        </ul>

        {error && <p role="alert" className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}
        {notice && <p role="status" className="mt-3 rounded-xl bg-brand-50 px-3 py-2 text-sm text-brand-800 dark:bg-brand-700/20 dark:text-brand-100"><span aria-hidden>✓ </span>{notice}</p>}
        <div className="mt-3 flex items-center justify-between text-lg font-semibold">
          <span>{t.pos.total}</span>
          <span className="tabular-nums">{formatETB(total, locale)}</span>
        </div>
        {offlineSale ? (
          <section aria-labelledby="offline-pay" className="mt-3 scroll-mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/40">
            {/* Focus moves here when the sheet opens, so keyboard and screen-reader users land on it. */}
            <h3 id="offline-pay" ref={payTitleRef} tabIndex={-1} className="font-semibold outline-none">{t.offline.payTitle}</h3>
            <p className="mt-0.5 text-sm text-stone-600 dark:text-stone-300">{t.offline.payHint}</p>
            <div className="mt-3 grid grid-cols-2 gap-2" role="radiogroup" aria-label={t.bill.method}>
              {paymentMethods.map((m) => (
                <button key={m.code} type="button" role="radio" aria-checked={method === m.code} onClick={() => setMethod(m.code)}
                  tabIndex={method === m.code ? 0 : -1}
                  onKeyDown={(e) => moveInRadioGroup(e, paymentMethods.map((x) => x.code), method, setMethod)}
                  className={`min-h-11 rounded-lg border px-3 py-2.5 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${method === m.code ? "border-brand-600 bg-white ring-2 ring-brand-600 dark:bg-stone-800" : "border-stone-500 bg-white/60 dark:border-stone-500 dark:bg-stone-900"}`}>
                  {pick(locale, m.name_am, m.name_en)}
                </button>
              ))}
            </div>
            {chosen?.needsReference ? (
              <div className="mt-3">
                <label htmlFor="offline-ref" className="label">{t.bill.reference}</label>
                <input id="offline-ref" value={reference} onChange={(e) => setReference(e.target.value)} className="input" maxLength={100} autoComplete="off"
                  aria-required="true" aria-invalid={error === t.domain.reference_required || undefined} />
              </div>
            ) : chosen?.code === "cash" ? (
              <div className="mt-3 flex items-end gap-3">
                <div className="flex-1">
                  <label htmlFor="offline-tendered" className="label">{t.bill.tendered}</label>
                  <input id="offline-tendered" value={tendered} onChange={(e) => setTendered(e.target.value)} className="input" inputMode="decimal" />
                </div>
                {tenderedSantim >= total && total > 0 && (
                  <p className="pb-3 text-sm" aria-live="polite">{t.bill.change}: <strong className="tabular-nums">{formatETB(tenderedSantim - total, locale)}</strong></p>
                )}
              </div>
            ) : null}
            <button type="button" onClick={() => void saveOfflineSale(true)} className="btn mt-3">{t.offline.paidSave.replace("{total}", formatETB(total, locale))}</button>
            <div className="mt-2 flex justify-between gap-2 text-sm">
              <button type="button" onClick={() => void saveOfflineSale(false)} className="min-h-11 rounded-lg px-2 py-2 font-medium text-brand-700 underline underline-offset-2 dark:text-brand-100">{t.offline.notPaid}</button>
              <button type="button" onClick={() => setOfflineSale(null)} className="min-h-11 rounded-lg px-2 py-2 text-stone-600 dark:text-stone-300">{t.offline.back}</button>
            </div>
          </section>
        ) : (
          <button onClick={submit} disabled={!cart.length || pending} className="btn mt-3 disabled:opacity-50">
            {pending ? "…" : !existingOrder && type === "counter" ? t.pos.charge : t.pos.send}
          </button>
        )}
      </aside>
    </div>
  );
}

/** Arrow keys move the choice within a radio group and focus the new option, like native radio buttons. */
function moveInRadioGroup<T>(e: React.KeyboardEvent<HTMLElement>, values: readonly T[], current: T, choose: (v: T) => void) {
  const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  e.preventDefault();
  const i = (values.indexOf(current) + step + values.length) % values.length;
  choose(values[i]!);
  (e.currentTarget.parentElement?.children[i] as HTMLElement | undefined)?.focus();
}
