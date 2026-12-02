// Stocks race 24h bot — "Vol-scaled trend + fade" (written fresh for this bounty).
//
// Design (from the dev window's own data, 2026-12-01 04:00 UTC -> 2026-12-02 04:00 UTC):
//   - NVDAX is the mover (1-min sd ~9.4 bps, day range 580 bps, 14 swings >= 100 bps).
//     Its 60-min return predicts the next 30-60 min (corr ~+0.2), so ride strong
//     60-min trends with a wide trailing stop and a hard stop-loss, and add once
//     when the trend confirms.
//   - TSLAX / QQQX / SPYX mean-revert after sharp 15-min drops (a >= 40 bps 15-min
//     drop in QQQX reverts ~32 bps over the next 30 min on average; TSLAX the same
//     at >= 40 bps), so fade those drops with a quick take-profit and tight stop.
//   - QQQX / SPYX barely move (day ranges 184 / 86 bps), so they only get small
//     fade trades; most capital works on NVDAX.
//   - A full round trip costs ~42 bps (10 fee + 5 slippage + ~6-27 impact), so every
//     trigger needs a move well above that. Small 5-min wiggles are noise and are
//     never traded.
//
// All signals are computed from closes only, in bps, with plain doubles; no clock,
// no network, no randomness, no files. Two runs on the same bars give the same orders.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Sym = (typeof SYMS)[number];

interface Cfg {
  kind: 'mom' | 'fade';
  tAbs: number; // entry threshold in bps (absolute part)
  tVol: number; // entry threshold in multiples of the 60-min vol
  r15Min: number; // momentum entries also need r15 >= this
  tpAbs: number; tpVol: number; // take profit: max(tpAbs, tpVol * v60) bps
  trailAbs: number; trailVol: number; // trailing stop from the peak gain
  slAbs: number; slVol: number; // hard stop-loss from the entry
  hold: number; // max bars to hold
  size1: number; // first buy, bps of equity
  add: number; // add-on buy, bps of equity (0 = none)
  addGain: number; // add-on needs at least this gain in bps
}

const CFG: Record<Sym, Cfg> = {
  NVDAX: {
    kind: 'mom', tAbs: 60, tVol: 1.0, r15Min: -5,
    tpAbs: 150, tpVol: 2.0, trailAbs: 60, trailVol: 0.7,
    slAbs: 60, slVol: 0.7, hold: 360,
    size1: 2500, add: 2000, addGain: 60,
  },
  TSLAX: {
    kind: 'fade', tAbs: 35, tVol: 0, r15Min: -5,
    tpAbs: 60, tpVol: 0, trailAbs: 1e9, trailVol: 0,
    slAbs: 30, slVol: 0, hold: 30,
    size1: 2500, add: 0, addGain: 1e9,
  },
  QQQX: {
    kind: 'fade', tAbs: 40, tVol: 0, r15Min: -5,
    tpAbs: 80, tpVol: 0, trailAbs: 1e9, trailVol: 0,
    slAbs: 40, slVol: 0, hold: 45,
    size1: 2500, add: 0, addGain: 1e9,
  },
  SPYX: {
    kind: 'fade', tAbs: 20, tVol: 0, r15Min: -5,
    tpAbs: 80, tpVol: 0, trailAbs: 1e9, trailVol: 0,
    slAbs: 40, slVol: 0, hold: 45,
    size1: 2000, add: 0, addGain: 1e9,
  },
};

const MIN_HISTORY = 62; // need r60 plus a 60-bar vol window
const COOLDOWN_BARS = 5; // bars to wait after an exit before re-entering a symbol
const NO_ENTRY_AFTER_SEQ = 1349; // window is 1440 bars: stop opening in the last 90
const MAX_SLIPPAGE_BPS = 300; // 1-min moves stay far below this; rejects almost never
const MIN_NOTIONAL = 1000000n; // 1 USDC, in quote units
const MAX_WEIGHT_BPS = 5000n; // 50% of equity per position (harness cap)

interface Pos {
  entry: number; // entry close, raw price units
  peak: number; // best gain since entry, bps
  bar: number; // entry batch seq
  adds: number; // add-on buys so far
}

const closes: Record<Sym, number[]> = { NVDAX: [], QQQX: [], SPYX: [], TSLAX: [] };
const logRets: Record<Sym, number[]> = { NVDAX: [], QQQX: [], SPYX: [], TSLAX: [] };
const ema21: Record<Sym, number | null> = { NVDAX: null, QQQX: null, SPYX: null, TSLAX: null };
const pos: Record<Sym, Pos | null> = { NVDAX: null, QQQX: null, SPYX: null, TSLAX: null };
const coolUntil: Record<Sym, number> = { NVDAX: -1, QQQX: -1, SPYX: -1, TSLAX: -1 };

function retBps(h: number[], n: number): number {
  const c = h[h.length - 1];
  const p = h[h.length - 1 - n];
  return ((c - p) / p) * 10000;
}

/** Rolling 60-min realised vol in bps: population sd of 1-min log returns x sqrt(60). */
function vol60(s: Sym): number {
  const w = logRets[s].slice(-60);
  if (w.length < 30) return 40;
  const m = w.reduce((a, b) => a + b, 0) / w.length;
  let ss = 0;
  for (const x of w) ss += (x - m) * (x - m);
  return Math.max(Math.sqrt(ss / w.length) * Math.sqrt(60), 8);
}

function buySize(state: BarsState, s: Sym, bps: number): bigint {
  let size = (state.equity * BigInt(bps)) / 10000n;
  const room = state.weightRoom(s);
  if (size > room) size = room;
  if (size > state.cash) size = state.cash;
  // also respect the 50% weight cap against equity, as the harness checks it
  const cap = (MAX_WEIGHT_BPS * state.equity) / 10000n;
  if (size > cap) size = cap;
  return size;
}

function onBatch(state: BarsState, _batch: Batch): OrderInput[] {
  // Fold this batch's bars in first: every signal below uses closes through now.
  for (const b of _batch.bars) {
    const s = b.symbol as Sym;
    if (!SYMS.includes(s)) continue;
    const c = Number(b.c);
    const h = closes[s];
    if (h.length > 0) logRets[s].push(Math.log(c / h[h.length - 1]) * 10000);
    h.push(c);
    const a = 2 / 22;
    ema21[s] = ema21[s] === null ? c : c * a + (ema21[s] as number) * (1 - a);
  }
  if (state.warmingUp) return [];
  if (state.seq < MIN_HISTORY - 1) return [];

  const orders: OrderInput[] = [];
  for (const s of SYMS) {
    const cfg = CFG[s];
    const h = closes[s];
    if (h.length < MIN_HISTORY) continue;
    const c = h[h.length - 1];
    const r15 = retBps(h, 15);
    const r60 = retBps(h, 60);
    const v = vol60(s);
    const held = state.positions.get(s);
    const heldQty = held === undefined ? 0n : held.qty;

    // ---- exits for a held position ----
    if (pos[s] !== null && heldQty > 0n) {
      const p = pos[s] as Pos;
      const gain = ((c - p.entry) / p.entry) * 10000;
      if (gain > p.peak) p.peak = gain;
      const sl = Math.max(cfg.slAbs, cfg.slVol * v);
      const tp = Math.max(cfg.tpAbs, cfg.tpVol * v);
      const trail = Math.max(cfg.trailAbs, cfg.trailVol * v);
      let done = false;
      if (gain <= -sl) done = true;
      else if (gain >= tp) done = true;
      else if (gain <= p.peak - trail) done = true;
      else if (state.seq - p.bar >= cfg.hold) done = true;
      if (done) {
        orders.push({ side: 'sell', symbol: s, qty: heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        pos[s] = null;
        coolUntil[s] = state.seq + COOLDOWN_BARS;
        continue;
      }
      // add-on: trend confirmed further, position still under 45% of equity
      if (cfg.add > 0 && p.adds === 0 && gain >= cfg.addGain &&
          r60 >= Math.max(cfg.tAbs, cfg.tVol * v)) {
        const pv = state.value(s, heldQty);
        if (pv * 10000n < 4500n * state.equity) {
          const add = buySize(state, s, cfg.add);
          if (add >= MIN_NOTIONAL) {
            orders.push({ side: 'buy', symbol: s, notional_quote_units: add, max_slippage_bps: MAX_SLIPPAGE_BPS });
            p.adds += 1;
          }
        }
      }
      continue;
    }

    // ---- entries ----
    if (pos[s] !== null || heldQty !== 0n) continue;
    if (state.seq < coolUntil[s]) continue;
    if (state.seq > NO_ENTRY_AFTER_SEQ) continue;
    let trig = false;
    if (cfg.kind === 'mom') {
      trig = r60 >= Math.max(cfg.tAbs, cfg.tVol * v) &&
        c > (ema21[s] as number) && r15 >= cfg.r15Min;
    } else {
      trig = r15 <= -Math.max(cfg.tAbs, cfg.tVol * v);
    }
    if (!trig) continue;
    const size = buySize(state, s, cfg.size1);
    if (size < MIN_NOTIONAL) continue;
    orders.push({ side: 'buy', symbol: s, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS });
    pos[s] = { entry: c, peak: 0, bar: state.seq, adds: 0 };
  }
  return orders;
}

await runBars({ onBatch });
