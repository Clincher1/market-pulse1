const ALLOWED_SYMBOLS = new Set(["XAG", "XPT", "XPD"]);
const UPSTREAM = "https://api.gold-api.com/price/";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "method_not_allowed" });
  }

  const symbol = String(req.query?.symbol ?? "").toUpperCase();
  if (!ALLOWED_SYMBOLS.has(symbol)) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(400).json({ error: "unsupported_symbol" });
  }

  try {
    const upstream = await fetch(`${UPSTREAM}${symbol}`, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": "MarketPulseBot/0.4" },
      signal: AbortSignal.timeout(8000),
    });
    if (!upstream.ok) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(502).json({ error: "upstream_unavailable", upstream_status: upstream.status });
    }

    const quote = await upstream.json();
    if (!quote || quote.symbol !== symbol || quote.currency !== "USD" ||
        typeof quote.price !== "number" || !Number.isFinite(quote.price) || quote.price <= 0 ||
        typeof quote.updatedAt !== "string" || !Number.isFinite(Date.parse(quote.updatedAt))) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(502).json({ error: "invalid_upstream_quote" });
    }

    res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=30");
    return res.status(200).json(quote);
  } catch {
    res.setHeader("Cache-Control", "no-store");
    return res.status(502).json({ error: "upstream_unavailable" });
  }
}
