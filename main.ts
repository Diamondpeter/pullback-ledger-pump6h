// Pullback Ledger — pump.fun 6h paper trading, agent-fun/replay/v2.
// hello / batch / orders / slot are the wire words this bot lives by.
//
// Idea (fresh for this sprint): do not chase the first vertical print.
// A coin earns attention when many distinct buyers have pushed its price
// well above the first print and real SOL reserve is meaningful. We only
// buy after price has pulled back measurably from its local peak while
// recent buyer flow is still net positive — buying the dip inside proven
// demand, not buying strength. Stakes stay small (a fraction of the 1%
// reserve cap), exits are mechanical: take profit, trailing stop once
// green, hard stop, and a short time exit. A late fallback clears the
// 20 distinct-coin round-trip guardrail at minimum size if needed.
import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const LAM = 1_000_000_000;
const MIN_BUY = 10_000_000n; // 0.01 SOL guardrail minimum

interface Coin {
  mint: string;
  firstPrice: number;
  peakPrice: number;
  lastPrice: number;
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  recentBuy: number;
  recentSell: number;
  trades: number;
  firstSlot: number;
  lastSlot: number;
  realSol: number;
  entered: boolean;
  done: boolean;
}
interface Held { entryPrice: number; peak: number; entrySlot: number; cost: number; }

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const pendingBuy = new Set<string>();
const pendingSell = new Set<string>();
const completed = new Set<string>();
let startSlot = -1;
let lastSlot = -1;

// Tunables (first pass; iterated against grade-local dev window).
const P = {
  minBuyers: 35,
  minRealSol: 10,
  minRise: 3.0,
  pullbackLo: 0.7,
  pullbackHi: 0.88,
  stakeFracOfCap: 0.9,
  maxStakeSol: 0.12,
  takeProfit: 1.6,
  trailArm: 1.25,
  trailGive: 0.8,
  stopLoss: 0.8,
  timeExitSlots: 2000,
  flowMin: 0.75,
  maxEntries: 100,
  buyGapSlots: 100,
};
let entriesMade = 0;
let lastBuySlot = -1e9;

function priceOf(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    if (startSlot < 0) startSlot = batch.slot;
    lastSlot = batch.slot;
    const elapsed = batch.slot - startSlot;

    // Fold fills: remember completed round trips, clear pendings.
    for (const f of batch.fills) {
      pendingBuy.delete(f.mint);
      pendingSell.delete(f.mint);
      if (f.status === 'filled' && f.side === 'sell') {
        completed.add(f.mint);
        held.delete(f.mint);
        const c = coins.get(f.mint);
        if (c) c.done = true;
      }
      if (f.status === 'filled' && f.side === 'buy') {
        const c = coins.get(f.mint);
        held.set(f.mint, {
          entryPrice: c ? c.lastPrice : 0,
          peak: c ? c.lastPrice : 0,
          entrySlot: batch.slot,
          cost: Number(BigInt(f.quote_lamports)) / LAM,
        });
      }
    }

    // Track every coin in this batch.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!coins.has(e.mint)) {
          const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          coins.set(e.mint, {
            mint: e.mint, firstPrice: p, peakPrice: p, lastPrice: p,
            buyers: new Set(), buySol: 0, sellSol: 0, recentBuy: 0, recentSell: 0,
            trades: 0, firstSlot: e.slot, lastSlot: e.slot, realSol: 0,
            entered: false, done: false,
          });
        }
      } else if (e.event === 'TradeEvent') {
        let c = coins.get(e.mint);
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (!c) {
          c = {
            mint: e.mint, firstPrice: p, peakPrice: p, lastPrice: p,
            buyers: new Set(), buySol: 0, sellSol: 0, recentBuy: 0, recentSell: 0,
            trades: 0, firstSlot: e.slot, lastSlot: e.slot, realSol: 0,
            entered: false, done: false,
          };
          coins.set(e.mint, c);
        }
        const sol = Number(BigInt(e.quote_amount)) / LAM;
        c.lastPrice = p;
        if (p > c.peakPrice) c.peakPrice = p;
        c.realSol = Number(BigInt(e.real_quote_reserves)) / LAM;
        c.trades++;
        c.lastSlot = e.slot;
        // decay recent flow a touch each trade on this coin
        c.recentBuy *= 0.97; c.recentSell *= 0.97;
        if (e.is_buy) { c.buyers.add(e.user); c.buySol += sol; c.recentBuy += sol; }
        else { c.sellSol += sol; c.recentSell += sol; }
      } else if (e.event === 'CompleteEvent') {
        const c = coins.get(e.mint);
        if (c) c.done = true;
      }
    }

    // ---- Exits first: mechanical, every batch. ----
    for (const [mint, pos] of state.positions) {
      if (pendingSell.has(mint)) continue;
      const c = coins.get(mint);
      const h = held.get(mint);
      if (!c || !h || h.entryPrice <= 0 || c.lastPrice <= 0) continue;
      if (c.lastPrice > h.peak) h.peak = c.lastPrice;
      const ratio = c.lastPrice / h.entryPrice;
      const peakRatio = h.peak / h.entryPrice;
      const age = batch.slot - h.entrySlot;
      const flow = c.recentBuy + c.recentSell > 0 ? c.recentBuy / (c.recentBuy + c.recentSell) : 0.5;
      let exit = false;
      if (ratio >= P.takeProfit) exit = true;
      else if (peakRatio >= P.trailArm && c.lastPrice <= h.peak * P.trailGive) exit = true;
      else if (ratio <= P.stopLoss) exit = true;
      else if (age >= P.timeExitSlots) exit = true;
      else if (age > 500 && ratio < 1.0 && flow < 0.35) exit = true;
      if (exit && orders.length < 16) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 900 });
        pendingSell.add(mint);
      }
    }

    // ---- Entries: pullback inside proven demand. ----
    const committed = state.committedPositionCount() + pendingSell.size * 0;
    let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (entriesMade >= P.maxEntries || batch.slot - lastBuySlot < P.buyGapSlots) slotsFree = 0;
    if (slotsFree > 0 && orders.length < 16) {
      const cands: { c: Coin; score: number }[] = [];
      for (const c of coins.values()) {
        if (c.done || c.entered || completed.has(c.mint)) continue;
        if (state.positions.has(c.mint) || pendingBuy.has(c.mint)) continue;
        if (c.firstPrice <= 0 || c.peakPrice <= 0) continue;
        if (batch.slot - c.lastSlot > 400) continue; // stale
        const rise = c.peakPrice / c.firstPrice;
        const pull = c.lastPrice / c.peakPrice;
        const flow = c.recentBuy + c.recentSell > 0 ? c.recentBuy / (c.recentBuy + c.recentSell) : 0;
        if (c.buyers.size < P.minBuyers) continue;
        if (c.realSol < P.minRealSol) continue;
        if (rise < P.minRise) continue;
        if (pull < P.pullbackLo || pull > P.pullbackHi) continue;
        if (flow < P.flowMin) continue;
        const score = c.buyers.size * Math.log(rise) * flow * Math.min(c.realSol, 40);
        cands.push({ c, score });
      }
      cands.sort((a, b) => b.score - a.score || (a.c.mint < b.c.mint ? -1 : 1));
      for (const { c } of cands) {
        if (slotsFree <= 0 || orders.length >= 16) break;
        const cap = state.maxBuyLamports(c.mint);
        if (cap < MIN_BUY) continue;
        let stake = BigInt(Math.floor(Number(cap) * P.stakeFracOfCap));
        const maxStake = BigInt(Math.floor(P.maxStakeSol * LAM));
        if (stake > maxStake) stake = maxStake;
        if (stake < MIN_BUY) stake = MIN_BUY;
        if (stake > cap) continue;
        if (stake + state.txFeeLamports() > state.freeCashLamports()) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: stake, max_slippage_bps: 700 });
        pendingBuy.add(c.mint);
        c.entered = true;
        entriesMade++; lastBuySlot = batch.slot;
        slotsFree--;
      }
    }

    // ---- Late fallback: clear 20 distinct round trips. ----
    // 6h window is roughly 54k slots; start topping up in the last third
    // if completed + open + pending is short of a safe margin over 20.
    const projected = completed.size + state.positions.size + pendingBuy.size;
    if (elapsed > 30000 && projected < 26 && orders.length < 16) {
      let free = state.hello.caps.max_open_positions - state.committedPositionCount();
      if (free > 0) {
        const rest = [...coins.values()]
          .filter((c) => !c.done && !c.entered && !completed.has(c.mint)
            && !state.positions.has(c.mint) && !pendingBuy.has(c.mint)
            && c.realSol >= 1.2 && batch.slot - c.lastSlot <= 600 && c.buyers.size >= 6)
          .sort((a, b) => b.buyers.size * b.realSol - a.buyers.size * a.realSol
            || (a.mint < b.mint ? -1 : 1));
        for (const c of rest) {
          if (free <= 0 || orders.length >= 16) break;
          const cap = state.maxBuyLamports(c.mint);
          if (cap < MIN_BUY) continue;
          const stake = MIN_BUY + 2_000_000n; // 0.012 SOL, just over guardrail
          if (stake > cap) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: stake, max_slippage_bps: 900 });
          pendingBuy.add(c.mint);
          c.entered = true;
          free--;
        }
      }
    }
    void committed;
    return orders;
  },
});
