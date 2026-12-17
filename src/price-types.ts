/**
 * One model's per-token rates, in USD per 1,000,000 tokens — the unit the
 * official pricing page publishes in.
 */
export interface CommandCodeModelRates {
  /** Uncached (billed) input tokens. */
  inputCost: number
  /** Completion tokens. */
  outputCost: number
  /** Input tokens served from the provider's cache. */
  cacheReadCost: number
  /**
   * Input tokens written into the provider's cache. Present for a minority of
   * models — the page publishes no cache-write rate for the rest, whose
   * cache-write tokens are therefore UNPRICED. Do not substitute a multiple of
   * the input rate for a missing value.
   */
  cacheWriteCost?: number
}

/** One whole-request context band; maxContext is inclusive, absent on the last band. */
export interface CommandCodeContextTier extends CommandCodeModelRates {
  maxContext?: number
}

/** One model's rates plus the peak-hour override for time-of-day models. */
export interface CommandCodeModelPrice extends CommandCodeModelRates {
  /**
   * Lookup key: the catalog model id when a catalog model maps to this row,
   * otherwise the pricing page's own slug. A session reports catalog ids, so
   * this is the primary key the browser looks up by.
   */
  id: string
  /** The pricing page's slug for this row — the secondary lookup key. */
  slug: string
  /**
   * Rates charged inside the peak windows. The row's own top-level rates are
   * the off-peak rates, so a row WITH this block is time-of-day priced and a
   * row without it is flat-priced.
   */
  peak?: CommandCodeModelRates
  contextTiers?: CommandCodeContextTier[]
  /**
   * Whether the model costs nothing on every plan right now (a free deal or a
   * `:free` catalog variant). Served explicitly at zero rates so a surface can
   * say "free" rather than showing nothing.
   */
  free?: boolean
}

/** The price-table Remote result: every known model's rates. */
export interface CommandCodePriceTable {
  /**
   * Every priced model, keyed by {@link CommandCodeModelPrice.id} (catalog id
   * first, pricing slug as the fallback) and carrying its slug as a second
   * lookup key. A model absent from this list has no known price and must
   * render no cost at all rather than a guess.
   */
  models: CommandCodeModelPrice[]
  /**
   * Peak-pricing windows as `[startHour, endHour)` in UTC, end-exclusive,
   * applying Monday–Friday only. Shipped with the table so the browser prices
   * against the Host snapshot's schedule instead of restating it.
   */
  peakHours: Array<[number, number]>
}
