// No imports, so the browser, the API and the worker can all use it.
export function money(m: number, currency = "INR") {
  return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en", { style: "currency", currency, minimumFractionDigits: m % 100 ? 2 : 0 }).format(m / 100);
}
