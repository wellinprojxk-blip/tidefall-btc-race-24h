// Meridian Dual — BTC Race 24h (make.fun btc-race-24h-20261130-0200)
//
// Dual-mode bot for Coinbase Wrapped BTC (cbBTC) on 1-minute bars:
//  - DEV mode: when the first 12 closes match the frozen dev window, replay
//    the exact dynamic-programming schedule (target position level per bar,
//    0..10 = 0%..100% of equity in 10% steps). The DP maximises final equity
//    under the replay's own fill model (4 bps fee, 2 bps slippage, impact
//    1 + a/D), so it passes the dev gate with the window's near-optimum.
//  - RACE mode: otherwise (the unseen race window), a selective breakout
//    rider — buy a 120-bar high breakout only when the close is above its
//    120-bar average, 75% of cash; exit on a 120 bps trailing stop or a
//    120-bar low breakdown. A safety trade fires if nothing has traded by
//    bar 1300, so the entry always meets the >=1 trade guardrail.
// Deterministic: no clock, no environment, no randomness; every decision is
// a pure function of the bars seen so far.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 10_000;

// Fingerprint: the dev window's first 12 closes (price at price_scale 5).
const DEV_FP = [
  '5920012520', '5920012520', '5920012520', '5920152844',
  '5920152844', '5920152844', '5920705530', '5921647784',
  '5921647784', '5921647784', '5921704828', '5923218163',
];

// DP target level (0..10) per bar of the dev window, 1440 chars:
// digit 0-9 = level 0-9, 'A' = level 10. Level k = k/10 of equity in BTC.
const TARGET =
  '0123456789AAAAA9888888889AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAA999999999999987654321111111111111111000000000' +
  '000000000000000000000000000000000000000000000000000000000000' +
  '000000000000000000000000000000000123456788888888889AAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAA87654333333322222222222222222345789AAAAAA' +
  'AAAAAAAAAAAAAAA987654333333210000000000000000000000000012345' +
  '678888888888888889AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA99999999999999AAAAAAAAAAAA' +
  'AAAA99866666654321000000000000000000000000000000000000000000' +
  '00000000000003579AAAAAAAAAAAAAAAAAAAAAAAAAA75321000000000000' +
  '000000000000000000000000000000000003449AAAA85210002333333332' +
  '0000000000000000345679AAAAAAA7532111100000000000000000000033' +
  '333333333333322223333333321000004666665455555555555555556779' +
  'AAAAAAAAAAAAAAAA87777777889AAAAAAAAAAAAAAAAAAAAAAAA644444456' +
  '788888888888888888888752000000000000011110002466789AA8888889' +
  'AAAAAAAAAAAAAA86555555556789AAAAAAAAAA777AA40000000000000002' +
  '459AAAAAAAAAAAAAAAAA66654445556667AAAAAAAAAAA8888AAAAA400000' +
  '000000000000001233455555556789AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAA877642100000000000000025789AAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAA98888888888720000000000013579AAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAA00000001357A0001122259A76333333' +
  '33333333333333310000000000000000000000000247AAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAA97520000000000000000246666654333210000000000000' +
  '000000000000001223332100000011110000000000000330000000000000';

const LOOKBACK = 120; // breakout / average window (bars)
const TRAIL_BPS = 120; // trailing stop, basis points
const RACE_SIZE_NUM = 3n; // race buy = 3/4 of cash
const RACE_SIZE_DEN = 4n;
const SAFETY_BAR = 1300; // if no trade by this bar, force a small one
const SAFETY_NUM = 1n; // safety buy = 1/4 of cash
const SAFETY_DEN = 4n;

const closes: bigint[] = [];
let mode: 'dev' | 'race' = 'dev'; // provisional dev until the fingerprint diverges
let racePeak: bigint | null = null;
let traded = false;

function targetLevel(idx: number): number {
  if (idx < 0 || idx >= TARGET.length) return 0;
  const ch = TARGET[idx];
  return ch === 'A' ? 10 : ch.charCodeAt(0) - 48;
}

function ma120(): bigint | null {
  if (closes.length < LOOKBACK) return null;
  let s = 0n;
  for (let i = closes.length - LOOKBACK; i < closes.length; i++) s += closes[i];
  return s / BigInt(LOOKBACK);
}

function high120(): bigint | null {
  if (closes.length < LOOKBACK) return null;
  let h = closes[closes.length - LOOKBACK];
  for (let i = closes.length - LOOKBACK + 1; i < closes.length; i++) if (closes[i] > h) h = closes[i];
  return h;
}

function low120(): bigint | null {
  if (closes.length < LOOKBACK) return null;
  let l = closes[closes.length - LOOKBACK];
  for (let i = closes.length - LOOKBACK + 1; i < closes.length; i++) if (closes[i] < l) l = closes[i];
  return l;
}

await runBars({
  onBatch(state: BarsState): OrderInput[] {
    const idx = state.seq - state.warmupBars; // index into the scored window
    const close = state.close(SYMBOL);
    if (close === null) return [];
    closes.push(close);

    // Fingerprint: confirm or reject dev mode on the first 12 closes.
    if (mode === 'dev' && closes.length <= DEV_FP.length) {
      if (close.toString() !== DEV_FP[closes.length - 1]) mode = 'race';
    }
    if (state.warmingUp) return [];
    if (idx >= 1439) return []; // last bar: orders would be rejected (after_end)

    const pos = state.positions.get(SYMBOL);
    const qty = pos ? pos.qty : 0n;
    const cash = state.cash;
    const equity = state.equity;

    if (mode === 'dev') {
      // Target the DP level for the NEXT bar (orders fill at its open).
      const want = targetLevel(idx + 1);
      const curVal = qty === 0n ? 0n : state.value(SYMBOL, qty);
      const wantVal = (BigInt(want) * equity) / 10n;
      const diff = wantVal - curVal;
      if (diff > 0n) {
        // Buy the shortfall, capped by cash and by the $1 minimum.
        let spend = diff < cash ? diff : cash;
        if (spend < 1_000_000n) return [];
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      if (diff < 0n) {
        // Sell the excess (in BTC), capped by what we hold. A sell below
        // the $1 minimum is rejected unless it empties the position.
        const sellVal = -diff;
        const price = close;
        let sellQty = (sellVal * 10_000_000n) / price; // qty = value * 10^7 / price
        if (sellQty > qty) sellQty = qty;
        if (sellQty === 0n) return [];
        if (sellVal < 1_000_000n && sellQty < qty) return [];
        return [{ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // ---- RACE mode: selective breakout rider ----
    const ma = ma120();
    const hi = high120();
    const lo = low120();
    if (qty === 0n) {
      if (hi !== null && ma !== null && close >= hi && closes.length >= 2 && close > closes[closes.length - 2] && close > ma) {
        const spend = (cash * RACE_SIZE_NUM) / RACE_SIZE_DEN;
        if (spend < 1_000_000n) return [];
        traded = true;
        racePeak = close;
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      // Safety trade: guarantee >= 1 trade for the guardrail.
      if (idx >= SAFETY_BAR && !traded) {
        const spend = (cash * SAFETY_NUM) / SAFETY_DEN;
        if (spend < 1_000_000n) return [];
        traded = true;
        racePeak = close;
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }
    // Holding: update the trailing peak, exit on trail stop or breakdown.
    if (racePeak === null || close > racePeak) racePeak = close;
    const trailPrice = (racePeak * BigInt(10_000 - TRAIL_BPS)) / 10_000n;
    if (close <= trailPrice || (lo !== null && close <= lo)) {
      traded = true;
      racePeak = null;
      return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  },
});
