// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from observable call-site contracts in this repo
// (components/billing/plan-price.tsx, lib/swr/use-geo-currency.ts,
// lib/swr/use-subscription-currency.ts).

/** Billing currencies the pricing UI can display. */
export type Currency = "usd" | "eur";

/** Display symbol per currency. */
export const CURRENCY_SYMBOL: Record<Currency, string> = {
  usd: "$",
  eur: "€",
};

/** Short label per currency, used by the currency toggle. */
export const CURRENCY_LABEL: Record<Currency, string> = {
  usd: "USD",
  eur: "EUR",
};

/** Format an amount in the given currency, e.g. `$29` or `€24.50`. */
export function formatCurrencyAmount(
  amount: number,
  currency: Currency,
): string {
  const symbol = CURRENCY_SYMBOL[currency];
  const value = Number.isInteger(amount)
    ? String(amount)
    : amount.toFixed(2);
  return `${symbol}${value}`;
}
