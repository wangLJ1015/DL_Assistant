// §12 購買試算：把作品分成幾筆訂單、每筆最多用一張券，找出最划算的組合。純函式，試算頁與 Web Worker 共用。
import { couponAppliesTo } from '../coupons/eligibility';
import { isoToMs } from '../dates';
import type { Coupon, PriceSnapshot } from '../models';
import { remainingUses } from './candidates';

/** F15：一次最多試算幾件。 */
export const MAX_PLAN_WORKS = 15;
/** §12.2 第 6 步：件數達到這個值時，要一次一次展開的券（定額的一次性券）只留最有用的 MAX_LIMITED 次。 */
export const TRUNCATE_FROM_WORKS = 13;
export const MAX_LIMITED = 8;

const DAY_MS = 86_400_000;

export interface PlanRequest {
  /** 要買的作品（查得到的，最多 MAX_PLAN_WORKS 件，編號不重複）。 */
  works: PriceSnapshot[];
  /** 可以用的券（已經過 selectCoupons()）。 */
  coupons: Coupon[];
  nowMs: number;
  /** 設定「我用特定付款方式」：同樣省錢時比較點數（§10.1 ⑥）。 */
  usePoints: boolean;
  /** 設定：券沒寫能不能用在特價中的作品時當成可以用。 */
  treatUnknownAsUsable: boolean;
}

export interface PlanOrder {
  workIds: string[];
  /** null：這一單不用券。 */
  couponKey: string | null;
  /** 折扣算在哪幾件上（這張券適用的作品）。 */
  discountedIds: string[];
  subtotal: number;
  discount: number;
  /** 可得點數；沒有勾選「我用特定付款方式」時是 0。 */
  points: number;
}

export interface PlanResult {
  /** 全部一起買、不用券。 */
  subtotal: number;
  basePoints: number;
  orders: PlanOrder[];
  discount: number;
  points: number;
  /** 全部一起買，只用效果最好的一張券；沒有任何券有效時是 null。 */
  single: PlanOrder | null;
  /** 件數與一次性券都多時，沒有考慮到的券（§12.2 第 6 步）。 */
  notConsidered: string[];
  /** 這次用不到的券。noWork：沒有適用的作品；threshold：全部放在一起也沒達到門檻；tooSmall：達到門檻，但折扣捨去後是 0。 */
  useless: { key: string; why: 'noWork' | 'threshold' | 'tooSmall' }[];
}

/** 用一次的券；cost 是保留分數的成本（§12.2 第 3 步），真正可重複使用的券是 0。 */
interface Use {
  coupon: Coupon;
  cost: number;
}

interface Prepared {
  /** 每一單都可以拿來選的券：沒有次數限制的，以及次數不可能用完的（見 usableOrders）。 */
  reusable: Use[];
  /** 要一張一張算的：一個元素是一次。 */
  limited: Use[];
  notConsidered: string[];
  useless: PlanResult['useless'];
}

// ---- 比較用的值（§12.2 第 3 步）----
// tuple (省下金額, 點數, 保留分數, −訂單數) 併成兩個可以直接相加的整數，先比 hi 再比 lo：
//   hi = 省下金額 × 2^24 + 點數（點數總和不超過 15 件 × 1,000,000 < 2^24）
//   lo = −(保留成本 × 16 + 訂單數)（訂單數最多 15）
const POINT_BASE = 2 ** 24;
const ORDER_BASE = 16;

/** 一張券在每個子集合的折扣與點數。`null` 代表不用券。 */
class Tables {
  readonly size: number;
  readonly discount: Int32Array;
  readonly points: Int32Array;
  private readonly count: Int32Array;
  private readonly base: Int32Array;
  private readonly rateSum: Int32Array;
  private readonly inPoints: Int32Array;
  private readonly outPoints: Int32Array;
  private readonly workPoints: number[];

  constructor(private readonly req: PlanRequest) {
    this.size = 1 << req.works.length;
    const arr = () => new Int32Array(this.size);
    [this.discount, this.points, this.count, this.base] = [arr(), arr(), arr(), arr()];
    [this.rateSum, this.inPoints, this.outPoints] = [arr(), arr(), arr()];
    this.workPoints = req.works.map((s) => (req.usePoints ? Math.floor((s.price * s.pointRate) / 100) : 0));
  }

  /** 這張券適用哪些作品（§12.2 的 E；payment 型是 B 的成員）。 */
  eligible(c: Coupon): boolean[] {
    return this.req.works.map((s) => couponAppliesTo(c, s, this.req.nowMs, this.req.treatUnknownAsUsable));
  }

  /** 填好 discount 與 points；門檻沒達到的子集合 discount 是 0。 */
  fill(c: Coupon | null): void {
    const { works, usePoints } = this.req;
    const { size, discount, points, count, base, rateSum, inPoints, outPoints, workPoints } = this;
    const eligible = c === null ? works.map(() => false) : this.eligible(c);
    // 折扣逐件捨去（§10.1），一律整數運算：先乘再除，不能寫 price * (pct / 100)
    const itemOff = works.map((s) => (c?.kind === 'rate' ? Math.floor((s.price * c.value) / 100) : 0));
    const itemPoints = works.map((s, i) =>
      usePoints && c?.kind === 'rate' && eligible[i] ? Math.floor(((s.price - itemOff[i]!) * s.pointRate) / 100) : workPoints[i]!,
    );
    for (let mask = 1; mask < size; mask++) {
      const i = 31 - Math.clz32(mask & -mask);
      const rest = mask & (mask - 1);
      const on = eligible[i]!;
      count[mask] = count[rest]! + (on ? 1 : 0);
      base[mask] = base[rest]! + (on ? works[i]!.price : 0);
      rateSum[mask] = rateSum[rest]! + (on ? itemOff[i]! : 0);
      inPoints[mask] = inPoints[rest]! + (on ? itemPoints[i]! : 0);
      outPoints[mask] = outPoints[rest]! + (on ? 0 : itemPoints[i]!);
      const b = base[mask]!;
      let off = 0;
      if (c !== null && count[mask]! >= c.minItems && b >= c.minSpend) off = c.kind === 'rate' ? rateSum[mask]! : Math.min(c.value, b);
      discount[mask] = off;
      // 定額券依適用作品的小計按比例扣掉點數（§10.2 g：DLsite 怎麼分攤還沒確認，只影響同樣省錢時的比較）
      const kept = c?.kind === 'price' && off > 0 ? Math.floor((inPoints[mask]! * (b - off)) / b) : inPoints[mask]!;
      points[mask] = kept + outPoints[mask]!;
    }
  }
}

const expiryOf = (c: Coupon) => isoToMs(c.expiresAt);
/** 效果完全相同的券（§12.2 第 6 步）：只差編號、名稱、期限。 */
const effectKey = (c: Coupon) =>
  JSON.stringify([
    c.kind,
    c.value,
    c.eligibility,
    c.minSpend,
    c.minItems,
    c.maxItemPrice ?? null,
    c.workFormats ?? null,
    c.appliesToDiscounted,
  ]);

/**
 * 這張券最多有可能用在幾單（§12.2 第 1 步）。剩餘次數不少於這個數字時，次數不構成限制，不必一次一次展開。
 * - 折扣率券是 1：折扣逐件計算、門檻隨作品增加只會更容易達到，所以兩單都用它，不會比合成一單省，還多花一次。
 * - 定額券：每一單都要有適用的作品，而且各自達到門檻。
 */
function usableOrders(c: Coupon, prices: readonly number[]): number {
  if (c.kind === 'rate') return 1;
  const base = prices.reduce((a, b) => a + b, 0);
  return Math.min(
    prices.filter((p) => p > 0).length,
    Math.floor(prices.length / c.minItems),
    c.minSpend > 0 ? Math.floor(base / c.minSpend) : Infinity,
  );
}

/** 定額券第 index 次（從 0 起算）大約還能省多少：用來決定名額給誰，不影響金額的計算。prices 由大到小。 */
function worthOf(c: Coupon, prices: readonly number[], index: number): number {
  const base = prices.reduce((a, b) => a + b, 0);
  return Math.min(c.value, Math.max(prices[index] ?? 0, base - index * c.value));
}

/** §12.2 第 1 步與第 6 步：分成可重複選用與一次性，去掉用不到的，一次性券太多時只留最有用的。 */
function prepare(req: PlanRequest, tables: Tables): Prepared {
  const all = tables.size - 1;
  const out: Prepared = { reusable: [], limited: [], notConsidered: [], useless: [] };
  // 同分時先到期的優先；順序固定，結果才不會隨 storage 的順序改變
  const coupons = [...req.coupons].sort((a, b) => expiryOf(a) - expiryOf(b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const kept = new Map<string, number>();
  const limited: (Use & { worth: number })[] = [];
  for (const coupon of coupons) {
    // 折扣隨作品增加只增不減：全部放在一起都沒有折扣，任何分法都用不到這張券
    tables.fill(coupon);
    const eligible = tables.eligible(coupon);
    const prices = req.works.flatMap((s, i) => (eligible[i] ? [s.price] : [])).sort((a, b) => b - a);
    if (tables.discount[all] === 0) {
      const reached = prices.length >= coupon.minItems && prices.reduce((a, b) => a + b, 0) >= coupon.minSpend;
      out.useless.push({ key: coupon.key, why: prices.length === 0 ? 'noWork' : reached ? 'tooSmall' : 'threshold' });
      continue;
    }
    const uses = remainingUses(coupon);
    const cost = uses === Infinity ? 0 : Math.max(0, Math.floor((expiryOf(coupon) - req.nowMs) / DAY_MS)) + 1;
    const orders = usableOrders(coupon, prices);
    const key = effectKey(coupon);
    if (uses >= orders) {
      out.reusable.push({ coupon, cost });
      kept.set(key, orders);
      continue;
    }
    // 相同的券合起來最多用在 orders 單，留到期最早的就夠（coupons 已經照到期日排好）
    const have = kept.get(key) ?? 0;
    const take = Math.min(uses, orders - have);
    kept.set(key, have + take);
    for (let i = 0; i < take; i++) limited.push({ coupon, cost, worth: worthOf(coupon, prices, have + i) });
  }
  if (req.works.length >= TRUNCATE_FROM_WORKS && limited.length > MAX_LIMITED) {
    limited.sort((a, b) => b.worth - a.worth || expiryOf(a.coupon) - expiryOf(b.coupon));
    out.notConsidered = [...new Set(limited.splice(MAX_LIMITED).map((u) => u.coupon.key))];
  }
  out.limited = limited;
  return out;
}

/** 大約要比較幾次（只會多估）；用來決定要不要放進 Web Worker（§12.2 第 6 步）。折扣率券不必一次一次展開。 */
export function estimateSteps(req: PlanRequest): number {
  const n = req.works.length;
  const limited = req.coupons.reduce((sum, c) => {
    const uses = remainingUses(c);
    return sum + (c.kind === 'rate' || uses >= n ? 0 : uses);
  }, 0);
  const used = n >= TRUNCATE_FROM_WORKS ? Math.min(limited, MAX_LIMITED) : limited;
  return (used + 1) * 3 ** n + req.coupons.length * 2 ** n;
}

export function optimize(req: PlanRequest): PlanResult {
  const { works } = req;
  const n = works.length;
  if (n > MAX_PLAN_WORKS) throw new Error(`optimize: at most ${MAX_PLAN_WORKS} works`);
  const tables = new Tables(req);
  const { size } = tables;
  const all = size - 1;
  const { reusable, limited, notConsidered, useless } = prepare(req, tables);

  const orderOf = (mask: number, coupon: Coupon | null): PlanOrder => {
    tables.fill(coupon);
    const eligible = coupon === null ? [] : tables.eligible(coupon);
    const members = works.flatMap((s, i) => (mask & (1 << i) ? [{ s, on: eligible[i] === true }] : []));
    return {
      workIds: members.map((m) => m.s.id),
      couponKey: coupon?.key ?? null,
      discountedIds: members.flatMap((m) => (m.on ? [m.s.id] : [])),
      subtotal: members.reduce((sum, m) => sum + m.s.price, 0),
      discount: tables.discount[mask]!,
      points: tables.points[mask]!,
    };
  };

  const none = orderOf(all, null);
  const result: PlanResult = {
    subtotal: none.subtotal,
    basePoints: none.points,
    orders: [],
    discount: 0,
    points: 0,
    single: null,
    notConsidered,
    useless,
  };
  if (n === 0) return result;

  // ---- 每個子集合當成一單：不用券，或用一張 reusable 的券（§12.2 第 4 步的 bestR）----
  const bestHi = new Float64Array(size);
  const bestLo = new Float64Array(size).fill(-1);
  const bestCoupon = new Int32Array(size).fill(-1);
  tables.fill(null);
  for (let mask = 1; mask < size; mask++) bestHi[mask] = tables.points[mask]!;

  let single: { hi: number; lo: number; coupon: Coupon } | undefined;
  const considerSingle = ({ coupon, cost }: Use) => {
    if (tables.discount[all] === 0) return;
    const hi = tables.discount[all]! * POINT_BASE + tables.points[all]!;
    const lo = -(cost * ORDER_BASE + 1);
    if (!single || hi > single.hi || (hi === single.hi && lo > single.lo)) single = { hi, lo, coupon };
  };

  reusable.forEach((use, index) => {
    tables.fill(use.coupon);
    considerSingle(use);
    const lo = -(use.cost * ORDER_BASE + 1);
    for (let mask = 1; mask < size; mask++) {
      const off = tables.discount[mask]!;
      if (off === 0) continue;
      const hi = off * POINT_BASE + tables.points[mask]!;
      if (hi > bestHi[mask]! || (hi === bestHi[mask]! && lo > bestLo[mask]!)) {
        bestHi[mask] = hi;
        bestLo[mask] = lo;
        bestCoupon[mask] = index;
      }
    }
  });

  // ---- 只用可重複使用的券的分組 DP（第 4 步的 g）。sub 一定含 mask 的最低位，同一種分法只算一次 ----
  const hi = new Float64Array(size);
  const lo = new Float64Array(size);
  const firstOrder = new Int32Array(size);
  for (let mask = 1; mask < size; mask++) {
    const low = mask & -mask;
    const rest = mask ^ low;
    let topHi = -1;
    let topLo = 0;
    let top = 0;
    for (let s = rest; ; s = (s - 1) & rest) {
      const sub = s | low;
      const h = bestHi[sub]! + hi[mask ^ sub]!;
      if (h >= topHi) {
        const l = bestLo[sub]! + lo[mask ^ sub]!;
        if (h > topHi || l > topLo) {
          topHi = h;
          topLo = l;
          top = sub;
        }
      }
      if (s === 0) break;
    }
    hi[mask] = topHi;
    lo[mask] = topLo;
    firstOrder[mask] = top;
  }

  // ---- 一張一張加上一次性的券（第 5 步的 f）。mask 由大到小：用到的 mask \ sub 都還是上一輪的值，可以就地更新 ----
  const picks = limited.map((use) => {
    const pick = new Int32Array(size);
    tables.fill(use.coupon);
    considerSingle(use);
    const { discount, points } = tables;
    const useLo = -(use.cost * ORDER_BASE + 1);
    for (let mask = all; mask > 0; mask--) {
      if (discount[mask] === 0) continue; // 這裡面怎麼選都沒有折扣
      let topHi = hi[mask]!;
      let topLo = lo[mask]!;
      let top = 0;
      for (let sub = mask; sub > 0; sub = (sub - 1) & mask) {
        const off = discount[sub]!;
        if (off === 0) continue;
        const h = off * POINT_BASE + points[sub]! + hi[mask ^ sub]!;
        if (h < topHi) continue;
        const l = useLo + lo[mask ^ sub]!;
        if (h > topHi || l > topLo) {
          topHi = h;
          topLo = l;
          top = sub;
        }
      }
      hi[mask] = topHi;
      lo[mask] = topLo;
      pick[mask] = top;
    }
    return pick;
  });

  // ---- 回溯 ----
  let left = all;
  for (let i = limited.length - 1; i >= 0; i--) {
    const sub = picks[i]![left]!;
    if (sub === 0) continue;
    result.orders.push(orderOf(sub, limited[i]!.coupon));
    left ^= sub;
  }
  while (left > 0) {
    const sub = firstOrder[left]!;
    const index = bestCoupon[sub]!;
    result.orders.push(orderOf(sub, index < 0 ? null : reusable[index]!.coupon));
    left ^= sub;
  }
  // 折扣多的排前面，不用券的那一單排最後
  result.orders.sort((a, b) => Number(a.couponKey === null) - Number(b.couponKey === null) || b.discount - a.discount);
  for (const o of result.orders) {
    result.discount += o.discount;
    result.points += o.points;
  }
  if (single) result.single = orderOf(all, single.coupon);
  return result;
}
