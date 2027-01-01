// §12 購買試算：把作品分成幾筆訂單、每筆最多用一張券，找出最划算的組合。純函式，試算頁與 Web Worker 共用。
import { couponAppliesTo } from '../coupons/eligibility';
import { isoToMs } from '../dates';
import type { Coupon, PriceSnapshot } from '../models';
import { remainingUses } from './candidates';

/** F15：一次最多試算幾件。 */
export const MAX_PLAN_WORKS = 15;
/** §12.2 第 6 步：件數達到這個值時，要一次一次展開的券（次數有限，見 usableOrders）只留最有用的 MAX_LIMITED 次。 */
export const TRUNCATE_FROM_WORKS = 13;
export const MAX_LIMITED = 8;

const DAY_MS = 86_400_000;

/** 進行中的合購活動（v0.44，§12.2 第 2 步）。一筆訂單裡有 `minItems` 件以上才成立。 */
export interface PlanBundle {
  key: string;
  minItems: number;
  discountRate: number;
  workIds: string[];
}

/** 合購價：原價打折，折扣捨去（§10.2 q）。 */
export const bundlePrice = (s: PriceSnapshot, b: PlanBundle): number =>
  s.officialPrice - Math.floor((s.officialPrice * b.discountRate) / 100);

/** 合購成立時的作品：價格是合購價，而且當成「打折中」，寫明不能用在打折作品的券就不適用（§10.2 r）。 */
export function atBundlePrice(s: PriceSnapshot, b: PlanBundle): PriceSnapshot {
  const { discountEnd: _end, discountEndStale: _stale, ...rest } = s;
  return { ...rest, price: bundlePrice(s, b), isDiscount: true, discountRate: b.discountRate };
}

/** 券的提醒用：加上可能成立的合購裡、換成合購價的作品（沒有單件特價的作品，這時也算打折中）。 */
export const worksWithBundles = (works: readonly PriceSnapshot[], bundles: readonly PlanBundle[]): PriceSnapshot[] => [
  ...works,
  ...bundles.flatMap((b) => {
    const list = works.filter((s) => b.workIds.includes(s.id));
    return list.length >= b.minItems ? list.map((s) => atBundlePrice(s, b)) : [];
  }),
];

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
  /** 一件作品最多屬於一個活動。 */
  bundles?: PlanBundle[];
}

export interface PlanOrder {
  workIds: string[];
  /** null：這一單不用券。 */
  couponKey: string | null;
  /** 折扣算在哪幾件上（這張券適用的作品）。 */
  discountedIds: string[];
  /** 用合購價買的作品與價格；合購沒有成立時是空的。 */
  bundled: { id: string; price: number }[];
  /** 現價的合計。 */
  subtotal: number;
  /** 比現價少付多少，合購與券加起來。合購價比特價高時可能是負的（只會出現在「全部一起買」）。 */
  discount: number;
  /** 可得點數；沒有勾選「我用特定付款方式」時是 0。 */
  points: number;
}

export interface PlanResult {
  /** 全部一起買、不用券；合購達到件數就會成立。 */
  none: PlanOrder;
  /** 現價的合計。 */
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

/**
 * 合購在每個子集合的效果（§12.2 第 2 步）。成立時自動取代單件的折扣，券再從合購價折。
 * `priced[S]` 是 S 裡用合購價的作品，`off[S]` 是比現價少多少（合購價比特價高時是負的）。
 */
class Bundles {
  readonly priced: Int32Array;
  readonly off: Int32Array;
  /** 每件作品在合購成立時的樣子；不在任何活動裡的就是原本的。 */
  readonly works: PriceSnapshot[];
  /** 有沒有任何一種分法會讓合購成立。 */
  readonly any: boolean;
  /** 件數夠、有可能成立的活動裡，各有哪幾件（works 的位置）。 */
  private readonly groups: number[][] = [];

  constructor(private readonly req: PlanRequest) {
    const size = 1 << req.works.length;
    [this.priced, this.off] = [new Int32Array(size), new Int32Array(size)];
    this.works = [...req.works];
    let any = false;
    for (const bundle of req.bundles ?? []) {
      const members = req.works.flatMap((s, i) => (bundle.workIds.includes(s.id) ? [i] : []));
      if (members.length < bundle.minItems) continue;
      any = true;
      this.groups.push(members);
      for (const i of members) this.works[i] = atBundlePrice(req.works[i]!, bundle);
      const all = members.reduce((m, i) => m | (1 << i), 0);
      for (let set = 1; set < size; set++) {
        let count = 0;
        for (let m = set & all; m !== 0; m &= m - 1) count++;
        if (count >= bundle.minItems) this.priced[set]! |= set & all;
      }
    }
    this.any = any;
    if (!any) return;
    const sum = new Int32Array(size);
    for (let set = 1; set < size; set++) {
      const i = 31 - Math.clz32(set & -set);
      sum[set] = sum[set & (set - 1)]! + req.works[i]!.price - this.works[i]!.price;
    }
    for (let set = 1; set < size; set++) this.off[set] = sum[this.priced[set]!]!;
  }

  pricesIn(set: number): { id: string; price: number }[] {
    return this.works.flatMap((s, i) => (this.priced[set]! & (1 << i) ? [{ id: s.id, price: s.price }] : []));
  }

  /**
   * 把用同一張券的兩單合成一單，會不會變差（§12.2 第 1 步）。只有含適用作品的活動會影響這張券：
   * 合購價比現價高、券不能用在合購的作品，或小計變少到可能達不到門檻（兩單合起來至少有 2 倍門檻，少掉的不超過 1 倍就沒關係）。
   * 其他活動的作品可以留在原本那一單，不必跟著合併（v0.45）。
   */
  mayHurt(c: Coupon, eligible: readonly boolean[], eligibleAtBundle: readonly boolean[]): boolean {
    let drop = 0;
    for (const members of this.groups) {
      if (!members.some((i) => eligible[i] || eligibleAtBundle[i])) continue;
      for (const i of members) {
        const off = this.req.works[i]!.price - this.works[i]!.price;
        if (off < 0 || (eligible[i] && !eligibleAtBundle[i])) return true;
        if (eligible[i]) drop += off;
      }
    }
    return c.minSpend > 0 && drop > c.minSpend;
  }
}

/** 一組作品價格（現價，或合購價）在每個子集合的加總。 */
class Sums {
  readonly count: Int32Array;
  readonly base: Int32Array;
  readonly rate: Int32Array;
  readonly inPoints: Int32Array;
  readonly outPoints: Int32Array;
  eligible: boolean[] = [];

  constructor(
    private readonly works: PriceSnapshot[],
    private readonly req: PlanRequest,
  ) {
    const arr = () => new Int32Array(1 << works.length);
    [this.count, this.base, this.rate, this.inPoints, this.outPoints] = [arr(), arr(), arr(), arr(), arr()];
  }

  fill(c: Coupon | null): void {
    const { works, count, base, rate, inPoints, outPoints } = this;
    const { usePoints, nowMs, treatUnknownAsUsable } = this.req;
    const eligible = works.map((s) => c !== null && couponAppliesTo(c, s, nowMs, treatUnknownAsUsable));
    this.eligible = eligible;
    // 折扣逐件捨去（§10.1），一律整數運算：先乘再除，不能寫 price * (pct / 100)
    const itemOff = works.map((s, i) => (c?.kind === 'rate' && eligible[i] ? Math.floor((s.price * c.value) / 100) : 0));
    const itemPoints = works.map((s, i) => (usePoints ? Math.floor(((s.price - itemOff[i]!) * s.pointRate) / 100) : 0));
    for (let mask = 1; mask < count.length; mask++) {
      const i = 31 - Math.clz32(mask & -mask);
      const rest = mask & (mask - 1);
      const on = eligible[i]!;
      count[mask] = count[rest]! + (on ? 1 : 0);
      base[mask] = base[rest]! + (on ? works[i]!.price : 0);
      rate[mask] = rate[rest]! + itemOff[i]!;
      inPoints[mask] = inPoints[rest]! + (on ? itemPoints[i]! : 0);
      outPoints[mask] = outPoints[rest]! + (on ? 0 : itemPoints[i]!);
    }
  }
}

/** 一張券在每個子集合的折扣與點數。`null` 代表不用券。 */
class Tables {
  readonly size: number;
  /** 券折掉多少，不含合購。 */
  readonly discount: Int32Array;
  readonly points: Int32Array;
  /** 這個子集合裡，有沒有哪一種選法用得到這張券（合購成立時折扣不是只增不減，不能只看 discount）。 */
  readonly usable: Uint8Array;
  /** 有沒有哪一種選法達到門檻。 */
  reached = false;
  private readonly normal: Sums;
  private readonly bundled: Sums;

  constructor(
    req: PlanRequest,
    private readonly bundles: Bundles,
  ) {
    this.size = 1 << req.works.length;
    [this.discount, this.points, this.usable] = [new Int32Array(this.size), new Int32Array(this.size), new Uint8Array(this.size)];
    this.normal = new Sums(req.works, req);
    this.bundled = bundles.any ? new Sums(bundles.works, req) : this.normal;
  }

  /** 目前這張券適用哪些作品（§12.2 的 E；payment 型是 B 的成員）：現價時、合購成立時。 */
  get eligible(): boolean[] {
    return this.normal.eligible;
  }
  get eligibleAtBundle(): boolean[] {
    return this.bundled.eligible;
  }

  /** 填好 discount 與 points；門檻沒達到的子集合 discount 是 0。 */
  fill(c: Coupon | null): void {
    const { size, discount, points, usable, normal: a, bundled: b, bundles } = this;
    a.fill(c);
    if (bundles.any) b.fill(c);
    this.reached = false;
    for (let mask = 1; mask < size; mask++) {
      // 合購成立的作品看合購價的那一組，其他的看現價的那一組
      const y = bundles.priced[mask]!;
      const x = mask ^ y;
      const base = a.base[x]! + b.base[y]!;
      const count = a.count[x]! + b.count[y]!;
      let off = 0;
      if (c !== null && count > 0 && count >= c.minItems && base >= c.minSpend) {
        this.reached = true;
        off = c.kind === 'rate' ? a.rate[x]! + b.rate[y]! : Math.min(c.value, base);
      }
      discount[mask] = off;
      const inPoints = a.inPoints[x]! + b.inPoints[y]!;
      // 定額券依適用作品的小計按比例扣掉點數（§10.2 g：DLsite 怎麼分攤還沒確認，只影響同樣省錢時的比較）；
      // 折扣率券沒達到門檻時 discount 是 0，用不到這裡的點數
      const kept = c?.kind === 'price' && off > 0 ? Math.floor((inPoints * (base - off)) / base) : inPoints;
      points[mask] = kept + a.outPoints[x]! + b.outPoints[y]!;
      usable[mask] = off > 0 ? 1 : 0;
      if (bundles.any) for (let m = mask; m !== 0 && usable[mask] === 0; m &= m - 1) usable[mask] = usable[mask ^ (m & -m)]!;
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
 * - 合併之後合購成立、反而比較差時（`splits`，見 Bundles.mayHurt），折扣率券也照定額券的算法。
 */
function usableOrders(c: Coupon, prices: readonly number[], splits: boolean): number {
  if (c.kind === 'rate' && !splits) return 1;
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
  // 折扣率券（只有合購可能讓它變差時才會展開）：第一次大約全部、第二次一半……
  if (c.kind === 'rate') return Math.floor((base * c.value) / 100 / (index + 1));
  return Math.min(c.value, Math.max(prices[index] ?? 0, base - index * c.value));
}

/** §12.2 第 1 步與第 6 步：分成可重複選用與一次性，去掉用不到的，一次性券太多時只留最有用的。 */
function prepare(req: PlanRequest, tables: Tables, bundles: Bundles): Prepared {
  const all = tables.size - 1;
  const out: Prepared = { reusable: [], limited: [], notConsidered: [], useless: [] };
  // 同分時先到期的優先；順序固定，結果才不會隨 storage 的順序改變
  const coupons = [...req.coupons].sort((a, b) => expiryOf(a) - expiryOf(b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const kept = new Map<string, number>();
  const limited: (Use & { worth: number })[] = [];
  for (const coupon of coupons) {
    tables.fill(coupon);
    const { eligible, eligibleAtBundle } = tables;
    // 現價與合購價取高的：只用來估計最多能用幾次，多估沒有關係
    const prices = req.works
      .flatMap((s, i) => {
        const list = [...(eligible[i] ? [s.price] : []), ...(eligibleAtBundle[i] ? [bundles.works[i]!.price] : [])];
        return list.length > 0 ? [Math.max(...list)] : [];
      })
      .sort((a, b) => b - a);
    if (tables.usable[all] === 0) {
      out.useless.push({ key: coupon.key, why: prices.length === 0 ? 'noWork' : tables.reached ? 'tooSmall' : 'threshold' });
      continue;
    }
    const uses = remainingUses(coupon);
    const cost = uses === Infinity ? 0 : Math.max(0, Math.floor((expiryOf(coupon) - req.nowMs) / DAY_MS)) + 1;
    const orders = usableOrders(coupon, prices, bundles.mayHurt(coupon, eligible, eligibleAtBundle));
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
    return sum + ((c.kind === 'rate' && !req.bundles?.length) || uses >= n ? 0 : uses);
  }, 0);
  const used = n >= TRUNCATE_FROM_WORKS ? Math.min(limited, MAX_LIMITED) : limited;
  return (used + 1) * 3 ** n + req.coupons.length * 2 ** n;
}

export function optimize(req: PlanRequest): PlanResult {
  const { works } = req;
  const n = works.length;
  if (n > MAX_PLAN_WORKS) throw new Error(`optimize: at most ${MAX_PLAN_WORKS} works`);
  const bundles = new Bundles(req);
  const tables = new Tables(req, bundles);
  const { size } = tables;
  const all = size - 1;
  const { reusable, limited, notConsidered, useless } = prepare(req, tables, bundles);
  const { off: setOff } = bundles;

  const orderOf = (mask: number, coupon: Coupon | null): PlanOrder => {
    tables.fill(coupon);
    const priced = bundles.priced[mask]!;
    const members = works.flatMap((s, i) => {
      const { eligible } = priced & (1 << i) ? { eligible: tables.eligibleAtBundle } : tables;
      return mask & (1 << i) ? [{ s, on: eligible[i]! }] : [];
    });
    return {
      workIds: members.map((m) => m.s.id),
      couponKey: coupon?.key ?? null,
      discountedIds: members.flatMap((m) => (m.on ? [m.s.id] : [])),
      subtotal: members.reduce((sum, m) => sum + m.s.price, 0),
      bundled: bundles.pricesIn(mask),
      discount: setOff[mask]! + tables.discount[mask]!,
      points: tables.points[mask]!,
    };
  };

  const none = orderOf(all, null);
  const result: PlanResult = {
    none,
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
  for (let mask = 1; mask < size; mask++) bestHi[mask] = setOff[mask]! * POINT_BASE + tables.points[mask]!;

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
      const hi = (setOff[mask]! + off) * POINT_BASE + tables.points[mask]!;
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
    let topHi = -Infinity;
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
    const { discount, points, usable } = tables;
    const useLo = -(use.cost * ORDER_BASE + 1);
    for (let mask = all; mask > 0; mask--) {
      if (usable[mask] === 0) continue; // 這裡面怎麼選都沒有折扣
      let topHi = hi[mask]!;
      let topLo = lo[mask]!;
      let top = 0;
      for (let sub = mask; sub > 0; sub = (sub - 1) & mask) {
        const off = discount[sub]!;
        if (off === 0) continue;
        const h = (setOff[sub]! + off) * POINT_BASE + points[sub]! + hi[mask ^ sub]!;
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
  // 折扣多的排前面，沒有券也沒有合購的那一單排最後
  const plain = (o: PlanOrder) => Number(o.couponKey === null && o.bundled.length === 0);
  result.orders.sort((a, b) => plain(a) - plain(b) || b.discount - a.discount);
  for (const o of result.orders) {
    result.discount += o.discount;
    result.points += o.points;
  }
  if (single) result.single = orderOf(all, single.coupon);
  return result;
}
