// §12 購買試算。標準答案是照 docs/planner.md §12.1、§12.2 另外寫的暴力窮舉，不呼叫 lib/planner 的計算函式。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCouponList } from '../src/lib/coupons/parse';
import type { Coupon, CouponInput, PriceSnapshot } from '../src/lib/models';
import { nextChangeAt, remainingUses, selectCoupons, unknownDiscountedCoupons } from '../src/lib/planner/candidates';
import { bundlePrice, MAX_PLAN_WORKS, optimize, type PlanRequest, type PlanResult } from '../src/lib/planner/optimize';
import { needsWorker } from '../src/lib/planner/run';

const NOW = Date.parse('2026-12-25T03:00:00.000Z');
const DAY = 86_400_000;
const at = (ms: number) => new Date(NOW + ms).toISOString();
/** 剩餘天數剛好是 d 天。 */
const inDays = (d: number) => at(d * DAY + 1000);

let seq = 0;
const work = (price: number, over: Partial<PriceSnapshot> & { genres?: string[]; site?: string } = {}): PriceSnapshot => {
  const { genres = [], site = 'home', ...rest } = over;
  return {
    id: `RJ${String(1_000_000 + seq++).padStart(8, '0')}`,
    available: true,
    price,
    officialPrice: price,
    isDiscount: false,
    discountRate: 0,
    pointRate: 0,
    couponFacts: { siteId: site, workType: 'SOU', customGenres: genres, noReduction: false },
    checkedAt: at(-3_600_000),
    ...rest,
  };
};
const sale = { isDiscount: true, discountRate: 50 };

const coupon = (key: string, over: Partial<Coupon> = {}): Coupon => ({
  key,
  id: key,
  name: key,
  kind: 'rate',
  value: 10,
  multiUse: true,
  eligibility: { type: 'site_ids', siteIds: ['home'] },
  affectsPayment: false,
  minSpend: 0,
  minItems: 1,
  appliesToDiscounted: true,
  floors: { doujin: true, books: false, pc: false, app: false, ai: false, female: false, adult: false },
  startsAt: at(-10 * DAY),
  expiresAt: inDays(30),
  conditionText: '',
  plannerUsable: true,
  syncedAt: at(-3_600_000),
  ...over,
});
const genre = (...genres: string[]): Coupon['eligibility'] => ({ type: 'custom_genre', genres });
const payment = (...siteIds: string[]): Coupon['eligibility'] => ({ type: 'payment', siteIds });

const req = (works: PriceSnapshot[], coupons: Coupon[], over: Partial<PlanRequest> = {}): PlanRequest => ({
  works,
  coupons,
  nowMs: NOW,
  usePoints: false,
  treatUnknownAsUsable: false,
  ...over,
});

// ---- 標準答案 ----

type Tuple = [saved: number, points: number, reserve: number, orders: number];
const better = (a: Tuple, b: Tuple) => {
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
};
const add = (a: Tuple, b: Tuple): Tuple => [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]];

function oracleEligible(c: Coupon, s: PriceSnapshot, r: PlanRequest): boolean {
  const f = s.couponFacts;
  const inRange =
    c.eligibility.type === 'custom_genre'
      ? c.eligibility.genres.filter((g) => f.customGenres.includes(g)).length > 0
      : c.eligibility.type !== 'unknown' && c.eligibility.siteIds.includes(f.siteId);
  const formatOk = c.workFormats === undefined || c.workFormats.includes(f.workType);
  // §10.1：單價上限只套用在同人作品（BJ 商業書籍、VJ 商業遊戲不受限）
  const doujin = !s.id.startsWith('BJ') && !s.id.startsWith('VJ');
  const priceOk = c.maxItemPrice === undefined || !doujin || s.price <= c.maxItemPrice;
  const onSale = s.isDiscount && !s.discountEndStale && (s.discountEnd === undefined || Date.parse(s.discountEnd) > r.nowMs);
  const saleOk = !onSale || c.appliesToDiscounted === true || (c.appliesToDiscounted === null && r.treatUnknownAsUsable);
  return inRange && formatOk && priceOk && saleOk && !f.noReduction;
}

const floorDiv = (a: number, b: number, d: number) => Number((BigInt(a) * BigInt(b)) / BigInt(d));

/** 合購：同一單達到件數就成立，用原價打折取代現價；券再從合購價折，合購的作品算打折中（§12.2 第 2 步）。 */
function oraclePriced(group: PriceSnapshot[], r: PlanRequest): PriceSnapshot[] {
  return group.map((s) => {
    const b = r.bundles?.find((x) => x.workIds.includes(s.id));
    if (!b || group.filter((x) => b.workIds.includes(x.id)).length < b.minItems) return s;
    const { discountEnd: _end, discountEndStale: _stale, ...rest } = s;
    return { ...rest, price: s.officialPrice - floorDiv(s.officialPrice, b.discountRate, 100), isDiscount: true };
  });
}

/** 一單的值（省下金額, 點數, 保留分數, −1）。用 BigInt 做捨去，不和程式用同一種算法。 */
function oracleOrder(c: Coupon | null, group: PriceSnapshot[], r: PlanRequest): Tuple {
  const basePoints = (s: PriceSnapshot) => (r.usePoints ? floorDiv(s.price, s.pointRate, 100) : 0);
  const total = (list: PriceSnapshot[], f: (s: PriceSnapshot) => number) => list.map(f).reduce((a, b) => a + b, 0);
  const now = oraclePriced(group, r);
  const setOff = total(group, (s) => s.price) - total(now, (s) => s.price);
  group = now;
  if (c === null) return [setOff, total(group, basePoints), 0, -1];
  const inside = group.filter((s) => oracleEligible(c, s, r));
  const outside = group.filter((s) => !inside.includes(s));
  const base = total(inside, (s) => s.price);
  const limited = !c.multiUse || c.usage !== undefined;
  const reserve = limited ? -(Math.floor((Date.parse(c.expiresAt) - r.nowMs) / DAY) + 1) : 0;
  if (inside.length < c.minItems || base < c.minSpend || base === 0) return [setOff, total(group, basePoints), reserve, -1];
  if (c.kind === 'rate') {
    const off = (s: PriceSnapshot) => floorDiv(s.price, c.value, 100);
    const pts = (s: PriceSnapshot) => (r.usePoints ? floorDiv(s.price - off(s), s.pointRate, 100) : 0);
    return [setOff + total(inside, off), total(inside, pts) + total(outside, basePoints), reserve, -1];
  }
  const off = Math.min(c.value, base);
  return [setOff + off, floorDiv(total(inside, basePoints), base - off, base) + total(outside, basePoints), reserve, -1];
}

function* partitions<T>(items: T[]): Generator<T[][]> {
  if (items.length === 0) {
    yield [];
    return;
  }
  const [head, ...rest] = items;
  for (const p of partitions(rest)) {
    yield [[head!], ...p];
    for (let i = 0; i < p.length; i++) yield p.map((g, j) => (i === j ? [head!, ...g] : g));
  }
}

const usesOf = (c: Coupon) => (c.usage ? c.usage.limit - c.usage.count : c.multiUse ? Infinity : 1);

/** 列舉所有分組 × 每一組用哪張券（或不用），有次數的券不能超過次數。 */
function bruteForce(r: PlanRequest): Tuple {
  let best: Tuple = [-1, 0, 0, 0];
  const left = r.coupons.map(usesOf);
  const memo = new Map<string, Tuple>();
  const value = (ci: number, group: PriceSnapshot[]) => {
    const k = `${ci}:${group.map((s) => s.id).join()}`;
    let v = memo.get(k);
    if (!v) memo.set(k, (v = oracleOrder(ci < 0 ? null : r.coupons[ci]!, group, r)));
    return v;
  };
  const assign = (groups: PriceSnapshot[][], i: number, sum: Tuple): void => {
    if (i === groups.length) {
      if (better(sum, best)) best = sum;
      return;
    }
    assign(groups, i + 1, add(sum, value(-1, groups[i]!)));
    r.coupons.forEach((_, ci) => {
      if (left[ci]! < 1) return;
      left[ci]!--;
      assign(groups, i + 1, add(sum, value(ci, groups[i]!)));
      left[ci]!++;
    });
  };
  for (const p of partitions(r.works)) assign(p, 0, [0, 0, 0, 0]);
  return best;
}

/**
 * 件數較多時用：分組照樣全部列舉，有次數的券也全部列舉；沒有次數限制的券各組互不影響，每一組直接取最好的一張
 * （和 bruteForce 的結果一致，下面有測試）。
 */
function bruteForceLarge(r: PlanRequest): Tuple {
  const free = r.coupons.filter((c) => usesOf(c) === Infinity);
  const limited = r.coupons.filter((c) => usesOf(c) !== Infinity);
  const left = limited.map(usesOf);
  const n = r.works.length;
  const bestFree = new Map<number, Tuple>();
  const byLimited = limited.map(() => new Map<number, Tuple>());
  for (let mask = 1; mask < 1 << n; mask++) {
    const group = r.works.filter((_, i) => mask & (1 << i));
    let top = oracleOrder(null, group, r);
    for (const c of free) {
      const v = oracleOrder(c, group, r);
      if (better(v, top)) top = v;
    }
    bestFree.set(mask, top);
    limited.forEach((c, i) => byLimited[i]!.set(mask, oracleOrder(c, group, r)));
  }
  let best: Tuple = [-1, 0, 0, 0];
  const assign = (groups: number[], i: number, sum: Tuple): void => {
    if (i === groups.length) {
      if (better(sum, best)) best = sum;
      return;
    }
    assign(groups, i + 1, add(sum, bestFree.get(groups[i]!)!));
    limited.forEach((_, ci) => {
      if (left[ci]! < 1) return;
      left[ci]!--;
      assign(groups, i + 1, add(sum, byLimited[ci]!.get(groups[i]!)!));
      left[ci]!++;
    });
  };
  const grow = (i: number, groups: number[]): void => {
    if (i === n) return assign(groups, 0, [0, 0, 0, 0]);
    for (let g = 0; g < groups.length; g++) {
      groups[g]! |= 1 << i;
      grow(i + 1, groups);
      groups[g]! &= ~(1 << i);
    }
    groups.push(1 << i);
    grow(i + 1, groups);
    groups.pop();
  };
  grow(0, []);
  return best;
}

/** 檢查結果自己前後一致（每件剛好買一次、次數沒超過、每一單的數字正確），並回傳它的 tuple。 */
function verify(r: PlanRequest, p: PlanResult): Tuple {
  expect(p.orders.flatMap((o) => o.workIds).sort()).toEqual(r.works.map((s) => s.id).sort());
  const used = new Map<string, number>();
  let sum: Tuple = [0, 0, 0, 0];
  for (const o of p.orders) {
    const c = o.couponKey === null ? null : r.coupons.find((x) => x.key === o.couponKey)!;
    const group = o.workIds.map((id) => r.works.find((s) => s.id === id)!);
    const v = oracleOrder(c, group, r);
    expect([o.discount, o.points]).toEqual([v[0], v[1]]);
    expect(o.subtotal).toBe(group.reduce((a, s) => a + s.price, 0));
    if (c) {
      expect(o.discount).toBeGreaterThan(0);
      expect(o.discountedIds).toEqual(
        oraclePriced(group, r)
          .filter((s) => oracleEligible(c, s, r))
          .map((s) => s.id),
      );
      used.set(c.key, (used.get(c.key) ?? 0) + 1);
    }
    sum = add(sum, v);
  }
  for (const [key, count] of used) expect(count).toBeLessThanOrEqual(usesOf(r.coupons.find((c) => c.key === key)!));
  expect([p.discount, p.points]).toEqual([sum[0], sum[1]]);
  expect(p.subtotal).toBe(r.works.reduce((a, s) => a + s.price, 0));
  return sum;
}

// ---- 隨機案例 ----

/** mulberry32：固定種子，失敗時可以重現。 */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomCase(seed: number, n: number, k: number, maxLimited = k): PlanRequest {
  const rand = rng(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)]!;
  const some = <T>(list: readonly T[], p: number) => list.filter(() => rand() < p);
  // 價格與折扣故意挑得少，讓同分的情況常常出現
  const works = Array.from({ length: n }, () =>
    work(pick([0, 90, 180, 300, 550, 1000, 1000, 1200, 2749, 2750]), {
      genres: some(['a', 'b', 'c'], 0.45),
      site: pick(['home', 'home', 'books', 'pro']),
      pointRate: pick([0, 3, 10]),
      ...(rand() < 0.35 ? sale : {}),
      ...(rand() < 0.08 ? { couponFacts: { siteId: 'home', workType: 'MNG', customGenres: ['a'], noReduction: true } } : {}),
    }),
  );
  let limitedLeft = maxLimited;
  const coupons = Array.from({ length: k }, (_, i) => {
    const isPayment = rand() < 0.25;
    const kind = isPayment || rand() < 0.3 ? ('price' as const) : ('rate' as const);
    const limited = limitedLeft > 0 && rand() < 0.5;
    if (limited) limitedLeft--;
    return coupon(`c${i}`, {
      kind,
      value: kind === 'rate' ? pick([10, 10, 20, 35, 70, 100]) : pick([100, 300, 400]),
      eligibility: isPayment
        ? payment(...some(['books', 'pro'], 0.5), 'home')
        : rand() < 0.6
          ? genre(pick(['a', 'b', 'c']), ...some(['a', 'b', 'c'], 0.2))
          : { type: 'site_ids', siteIds: ['home', ...some(['books'], 0.5)] },
      minSpend: pick([0, 0, 0, 500, 1200]),
      minItems: pick([1, 1, 1, 2, 3]),
      appliesToDiscounted: pick([true, true, false, null]),
      expiresAt: inDays(pick([0, 1, 3, 3, 30])),
      multiUse: !limited || rand() < 0.2,
      ...(limited && rand() < 0.5 ? { usage: { count: 1, limit: pick([2, 3, 10]) } } : {}),
      ...(rand() < 0.2 ? { maxItemPrice: pick([300, 1000, 2749]) } : {}),
      ...(rand() < 0.1 ? { workFormats: ['SOU'] } : {}),
    });
  });
  return req(works, coupons, { usePoints: rand() < 0.4, treatUnknownAsUsable: rand() < 0.4 });
}

describe('optimize matches brute force (§12.5)', () => {
  const compare = (r: PlanRequest, brute: (r: PlanRequest) => Tuple, label: string) => {
    const got = verify(r, optimize(r));
    expect(got, label).toEqual(brute(r));
  };

  it('400 random cases, 1-5 works, 0-4 coupons (every partition × every coupon choice)', () => {
    for (let seed = 1; seed <= 400; seed++) compare(randomCase(seed, 1 + (seed % 5), seed % 5), bruteForce, `seed ${seed}`);
  });

  it('60 random cases with 6 works', () => {
    for (let seed = 1001; seed <= 1060; seed++) compare(randomCase(seed, 6, 2 + (seed % 3)), bruteForce, `seed ${seed}`);
  });

  it('150 random cases where several one-time coupons save the same amount (which ones are spent matters)', () => {
    for (let seed = 6001; seed <= 6150; seed++) {
      const rand = rng(seed);
      const tags = ['a', 'b', 'c'];
      const works = Array.from({ length: 2 + (seed % 4) }, () => work(1000, { genres: tags.filter(() => rand() < 0.6) }));
      const coupons = Array.from({ length: 4 }, (_, i) =>
        coupon(`t${i}`, {
          multiUse: rand() < 0.2,
          eligibility: genre(...(rand() < 0.4 ? tags : [tags[Math.floor(rand() * 3)]!])),
          expiresAt: inDays([0, 2, 3, 7, 30][Math.floor(rand() * 5)]!),
        }),
      );
      compare(req(works, coupons), bruteForce, `seed ${seed}`);
    }
  });

  it('the faster brute force gives the same answer as the full one', () => {
    for (let seed = 2001; seed <= 2060; seed++) {
      const r = randomCase(seed, 5, 4);
      expect(bruteForceLarge(r), `seed ${seed}`).toEqual(bruteForce(r));
    }
  });

  it('150 random cases with 7-8 works and 3-5 coupons', () => {
    for (let seed = 3001; seed <= 3150; seed++)
      compare(randomCase(seed, 7 + (seed % 2), 3 + (seed % 3), 2), bruteForceLarge, `seed ${seed}`);
  });

  it('10 works with 3, 4 and 5 coupons including one-time ones (§9 M8)', () => {
    for (const [seed, k] of [
      [4001, 3],
      [4002, 4],
      [4003, 5],
    ] as const) {
      const r = randomCase(seed, 10, k, 2);
      // 至少有一張一次性券真的能用在這些作品上
      r.coupons[0] = coupon('once', { multiUse: false, value: 35, eligibility: genre('a', 'b'), expiresAt: inDays(3) });
      compare(r, bruteForceLarge, `seed ${seed}`);
    }
  });

  /** 加上 1～2 個合購活動；特價有時比合購便宜，才會出現不該湊合購的情況。 */
  const withBundles = (r: PlanRequest, seed: number): PlanRequest => {
    const rand = rng(seed + 77);
    const works = r.works.map((s) => ({ ...s, officialPrice: Math.floor(s.price * [1, 1.5, 2, 4][Math.floor(rand() * 4)]!) }));
    const groups = [[], [], []] as string[][];
    for (const s of works) groups[Math.floor(rand() * 2.4)]!.push(s.id);
    const bundles = groups.slice(0, 2).map((workIds, i) => ({
      key: `set${i}`,
      minItems: 2 + Math.floor(rand() * 2),
      discountRate: [35, 60, 70][Math.floor(rand() * 3)]!,
      workIds,
    }));
    return { ...r, works, bundles };
  };
  it('400 random cases with campaigns, 2-6 works, 0-4 coupons (v0.44)', () => {
    let active = 0;
    for (let seed = 7001; seed <= 7400; seed++) {
      const r = withBundles(randomCase(seed, 2 + (seed % 5), seed % 5, 2), seed);
      compare(r, bruteForce, `seed ${seed}`);
      if (optimize(r).orders.some((o) => o.bundled.length > 0)) active++;
    }
    expect(active).toBeGreaterThan(100);
  });
  it('60 random cases with campaigns and 7 works', () => {
    for (let seed = 7501; seed <= 7560; seed++) compare(withBundles(randomCase(seed, 7, 3, 2), seed), bruteForceLarge, `seed ${seed}`);
  });

  it('coupon order in the input does not change the plan', () => {
    for (let seed = 5001; seed <= 5040; seed++) {
      const r = randomCase(seed, 6, 5);
      expect(optimize({ ...r, coupons: [...r.coupons].reverse() }), `seed ${seed}`).toEqual(optimize(r));
    }
  });
});

// ---- 邊界案例（§12.5 的清單）----

const plan = (works: PriceSnapshot[], coupons: Coupon[], over: Partial<PlanRequest> = {}) => {
  const r = req(works, coupons, over);
  const p = optimize(r);
  verify(r, p);
  return p;
};
const usedKeys = (p: PlanResult) => p.orders.map((o) => o.couponKey);

describe('bulk-buy campaigns (v0.44)', () => {
  const set = (works: PriceSnapshot[], minItems: number, discountRate: number) => ({
    key: 'set',
    minItems,
    discountRate,
    workIds: works.map((s) => s.id),
  });
  const half = (official: number, price = official / 2) => work(price, { ...sale, officialPrice: official });
  it('4 works at ¥440 (list price ¥880), 70% OFF for 4: ¥264 each; 3 works get nothing', () => {
    const w = [half(880), half(880), half(880), half(880)];
    const p = plan(w, [], { bundles: [set(w, 4, 70)] });
    expect([p.subtotal, p.discount, p.orders.length]).toEqual([1760, 704, 1]);
    expect(p.orders[0]!.bundled).toEqual(w.map((s) => ({ id: s.id, price: 264 })));
    expect(plan(w.slice(0, 3), [], { bundles: [set(w.slice(0, 3), 4, 70)] }).discount).toBe(0);
  });
  it('the prices DLsite returned for real works (2027-01-01)', () => {
    for (const [official, rate, price] of [
      [880, 70, 264],
      [110, 70, 33],
      [990, 70, 297],
      [1760, 60, 704],
      [1210, 60, 484],
      [2970, 60, 1188],
      [2090, 60, 836],
    ] as const)
      expect(bundlePrice(work(official), { key: 'k', minItems: 2, discountRate: rate, workIds: [] })).toBe(price);
  });
  it('splits the orders when the campaign would cost more than the sale prices', () => {
    const w = [half(1000, 200), half(1000, 200)];
    const p = plan(w, [], { bundles: [set(w, 2, 60)] });
    expect([p.none.discount, p.discount, p.orders.length]).toEqual([-400, 0, 2]);
  });
  it('matches a real DLsite cart: 4 works, 70% OFF set, then an 18% coupon (2027-01-01)', () => {
    const w = [half(1980), half(2090), half(2200), half(1320)];
    const bundles = [set(w, 4, 70)];
    const without = plan(w, [], { bundles });
    expect(without.orders[0]!.bundled.map((b) => b.price)).toEqual([594, 627, 660, 396]);
    expect(without.subtotal - without.discount).toBe(2277);
    const p = plan(w, [coupon('A', { value: 18 })], { bundles });
    // 逐件捨去是 1,870（購物車 NT$380.80）；整筆捨去會是 1,868
    expect([p.subtotal - p.discount, p.orders.length, p.single!.discount]).toEqual([1870, 1, p.discount]);
  });
  it('a coupon that excludes discounted works does not apply to works at the set price', () => {
    const w = [work(1000), work(1000)];
    const c = coupon('A', { value: 10, appliesToDiscounted: false });
    const p = plan(w, [c], { bundles: [set(w, 2, 50)] });
    expect([p.discount, usedKeys(p), p.single]).toEqual([1000, [null], null]);
    // 券比合購划算時分開買，才不會湊成合購
    expect(plan(w, [{ ...c, value: 30 }], { bundles: [set(w, 2, 20)] })).toMatchObject({ discount: 600, orders: [{}, {}] });
  });
  it('a campaign does not limit coupons it has nothing to do with (13 works, v0.45)', () => {
    const w = Array.from({ length: 13 }, (_, i) => work(1000, { genres: [`g${i}`] }));
    const once = { value: 20, multiUse: false, minSpend: 500 };
    const list = Array.from({ length: 11 }, (_, i) => coupon(`c${i}`, { ...once, eligibility: genre(`g${i}`, `g${i + 1}`) }));
    const bundles = [set(w.slice(11), 2, 1)];
    expect(plan(w, list).discount).toBe(2400);
    expect(plan(w, list, { bundles })).toMatchObject({ discount: 2418, notConsidered: [] });
  });
  it('the spending threshold is checked against the set price', () => {
    const w = [half(1000), half(1000)];
    const c = coupon('A', { value: 10, minSpend: 700 });
    expect(plan(w, [c], { bundles: [set(w, 2, 70)] }).discount).toBe(400);
    expect(plan(w, [{ ...c, minSpend: 600 }], { bundles: [set(w, 2, 70)] }).discount).toBe(460);
  });
  it('a one-time rate coupon is not used twice when the campaign keeps the works apart', () => {
    const w = [half(1000, 200), half(1000, 200)];
    const p = plan(w, [coupon('A', { value: 50, multiUse: false })], { bundles: [set(w, 2, 50)] });
    expect([p.discount, usedKeys(p).filter((k) => k === 'A').length]).toEqual([100, 1]);
  });
});

describe('edge cases (§12.5)', () => {
  it('one reusable 30% coupon with 4 works gives 1 order, not 4', () => {
    const p = plan([work(1000), work(1000), work(500), work(700)], [coupon('A', { value: 30 })]);
    expect(p.orders).toHaveLength(1);
    expect(p.discount).toBe(960);
  });

  it('a one-time coupon that saves nothing extra is kept', () => {
    const a = work(1000, { genres: ['a'] });
    const b = work(1000, { genres: ['a', 'x'] });
    const p = plan(
      [a, b],
      [coupon('A', { eligibility: genre('a') }), coupon('X', { eligibility: genre('x'), multiUse: false, expiresAt: inDays(3) })],
    );
    expect(p.discount).toBe(200);
    expect(usedKeys(p)).toEqual(['A']);
  });

  it('the example in §12.3: 3 orders, ¥8,150 → ¥6,434', () => {
    const w = (price: number, genres: string[], onSale: boolean) => work(price, { genres, ...(onSale ? sale : {}) });
    const p1 = w(1000, ['a'], true);
    const p4 = w(1200, ['a'], true);
    const p7 = w(1320, ['a'], true);
    const p2 = w(850, ['b'], true);
    const p5 = w(800, ['b'], true);
    const [p3, p6, p8, p9] = [w(500, [], false), w(600, [], false), w(500, [], false), w(600, [], false)];
    const p10 = w(780, [], true);
    const p = plan(
      [p1, p2, p3, p4, p5, p6, p7, p8, p9, p10],
      [
        coupon('A', { value: 30, eligibility: genre('a') }),
        coupon('B', { value: 20, eligibility: genre('b') }),
        coupon('C', { value: 15, appliesToDiscounted: false, maxItemPrice: 2749 }),
      ],
    );
    expect([p.subtotal, p.discount, p.subtotal - p.discount]).toEqual([8150, 1716, 6434]);
    expect(p.orders).toHaveLength(3);
    expect(p.orders.find((o) => o.couponKey === 'A')!.discount).toBe(1056);
    expect(p.orders.map((o) => o.discount).sort((x, y) => x - y)).toEqual([330, 330, 1056]);
    // 全部一起買，只用一張：A 最好，¥7,094
    expect(p.single).toMatchObject({ couponKey: 'A', subtotal: 8150, discount: 1056 });
  });

  it.each([
    ['A first', false],
    ['Z first', true],
  ])('a reusable coupon beats a limited one with the same discount (%s)', (_, reverse) => {
    const list = [coupon('A'), coupon('Z', { multiUse: false, usage: { count: 0, limit: 5 }, expiresAt: inDays(2) })];
    expect(usedKeys(plan([work(1000), work(500), work(300)], reverse ? list.reverse() : list))).toEqual(['A']);
  });

  it('two coupons expiring soon are used before one that lasts longer', () => {
    const once = { multiUse: false } as const;
    const p = plan(
      [work(1000, { genres: ['1', 'y'] }), work(1000, { genres: ['2', 'y'] })],
      [
        coupon('Y', { ...once, eligibility: genre('y'), expiresAt: inDays(30) }),
        coupon('X1', { ...once, eligibility: genre('1'), expiresAt: inDays(3) }),
        coupon('X2', { ...once, eligibility: genre('2'), expiresAt: inDays(3) }),
      ],
    );
    expect(usedKeys(p).sort()).toEqual(['X1', 'X2']);
  });

  it('ties pick the coupon that gives fewer orders', () => {
    const p = plan(
      [work(1000, { genres: ['a', 'b'] }), work(1000, { genres: ['b'] }), work(1000, { genres: ['c'] })],
      [coupon('A', { eligibility: genre('a') }), coupon('B', { eligibility: genre('b') }), coupon('C', { eligibility: genre('c') })],
    );
    expect(usedKeys(p).sort()).toEqual(['B', 'C']);
  });

  it('more than 8 one-time coupons: the most beneficial one is never dropped', () => {
    const works = Array.from({ length: 13 }, (_, i) => work(1000, { genres: [`g${i}`] }));
    const small = Array.from({ length: 8 }, (_, i) =>
      coupon(`S${i}`, { kind: 'price', value: 50 + i, multiUse: false, expiresAt: inDays(1) }),
    );
    const big = coupon('BIG', { kind: 'price', value: 5000, multiUse: false, expiresAt: inDays(20) });
    const p = plan(works, [...small, big]);
    expect(usedKeys(p)).toContain('BIG');
    // 留下 BIG 和 ¥51～57 的 7 張，丟掉最小的一張
    expect(p.discount).toBe(5000 + 378);
    expect(p.notConsidered).toEqual(['S0']);
    // 12 件不截斷
    expect(plan(works.slice(0, 12), [...small, big]).notConsidered).toEqual([]);
  });

  it('a rate coupon with many uses does not push the others out (M8 review)', () => {
    const works = Array.from({ length: 13 }, (_, i) => work(1000, { genres: [i < 7 ? 'a' : 'b'] }));
    const x = coupon('X', { value: 25, multiUse: false, eligibility: genre('b') });
    const u = coupon('U', { value: 30, multiUse: true, usage: { count: 0, limit: 10 }, eligibility: genre('a') });
    const p = plan(works, [u, x]);
    expect(p.discount).toBe(2100 + 1500);
    expect(p.notConsidered).toEqual([]);
    // 九張相同的一次性券也一樣
    const same = Array.from({ length: 9 }, (_, i) => coupon(`I${i}`, { value: 30, multiUse: false, eligibility: genre('a') }));
    const q = plan(works, [...same, x]);
    expect(q.discount).toBe(2100 + 1500);
    expect(q.notConsidered).toEqual([]);
  });

  it('an amount coupon whose uses cannot run out does not take slots; a scarce one keeps its best uses', () => {
    const works = Array.from({ length: 13 }, (_, i) => work(1000, { genres: [i < 3 ? 'a' : 'b'] }));
    const plenty = coupon('P', { kind: 'price', value: 400, multiUse: true, usage: { count: 0, limit: 9 }, eligibility: genre('a') });
    const seven = coupon('S', { kind: 'price', value: 300, multiUse: true, usage: { count: 0, limit: 7 }, eligibility: genre('b') });
    const p = plan(works, [plenty, seven]);
    expect(p.discount).toBe(3 * 400 + 7 * 300);
    expect(p.notConsidered).toEqual([]);
    // 9 次裡只考慮 8 次：券有用到，同時也列在 notConsidered
    const nine = { ...seven, usage: { count: 0, limit: 9 } };
    const q = plan(works, [nine]);
    expect(q.discount).toBe(8 * 300);
    expect(q.notConsidered).toEqual(['S']);
  });

  it('13 works with few one-time coupons equal the 12-work optimum plus one unrelated work', () => {
    // 12 件不截斷；第 13 件沒有任何券適用，折扣必須一樣
    for (let round = 0; round < 8; round++) {
      const works = Array.from({ length: 12 }, (_, i) => work(300 + ((i * 7 + round * 5) % 11) * 170, { genres: [`g${(i + round) % 4}`] }));
      const coupons = [
        coupon('R', { value: 20, multiUse: true, usage: { count: 0, limit: 11 }, eligibility: genre(`g${round % 4}`) }),
        coupon('Q', { value: 15, multiUse: false, minItems: 2, eligibility: genre('g1') }),
        coupon('A', { kind: 'price', value: 300, multiUse: true, usage: { count: 0, limit: 5 }, minSpend: 1000, eligibility: genre('g2') }),
        coupon('B', { kind: 'price', value: 200, multiUse: false }),
      ];
      const twelve = plan(works, coupons);
      const extra = work(999, { genres: ['z'], site: 'books' });
      const only = coupons.map((c) => (c.key === 'B' ? { ...c, eligibility: genre('g3') } : c));
      expect(plan([...works, extra], only).discount).toBe(plan(works, only).discount);
      expect(twelve.discount).toBeGreaterThan(0);
    }
  });

  it('the price cap only limits doujin works (§10.1)', () => {
    const c = coupon('CAP', { value: 15, maxItemPrice: 2749 });
    const as = (prefix: string) => ({ ...work(8000), id: `${prefix}01234567` });
    expect(plan([as('RJ')], [c])).toMatchObject({ discount: 0, useless: [{ key: 'CAP', why: 'noWork' }] });
    expect(plan([as('RE')], [c]).discount).toBe(0);
    expect(plan([as('VJ')], [c]).discount).toBe(1200);
    expect(plan([as('BJ')], [c]).discount).toBe(1200);
  });

  it('tells "discount below ¥1" from "threshold not reached" (M8 review)', () => {
    expect(plan([work(5)], [coupon('T')]).useless).toEqual([{ key: 'T', why: 'tooSmall' }]);
    expect(plan([work(0)], [coupon('T')]).useless).toEqual([{ key: 'T', why: 'tooSmall' }]);
    expect(plan([work(500)], [coupon('T', { minSpend: 501 })]).useless).toEqual([{ key: 'T', why: 'threshold' }]);
    expect(plan([work(500)], [coupon('T', { minItems: 2 })]).useless).toEqual([{ key: 'T', why: 'threshold' }]);
  });

  it('identical coupons are merged only down to what can be used, and never reported as dropped', () => {
    const same = Array.from({ length: 20 }, (_, i) =>
      coupon(`F${i}`, { kind: 'price', value: 100, multiUse: false, expiresAt: inDays(40 - i) }),
    );
    const p = plan([work(300), work(300), work(300)], same);
    expect(p.discount).toBe(300);
    expect(usedKeys(p).sort()).toEqual(['F17', 'F18', 'F19']); // 最快到期的三張
    expect(p.notConsidered).toEqual([]);
  });

  it('two identical one-time coupons can both be used', () => {
    const c = { id: 'same', kind: 'price', value: 400, multiUse: false } as const;
    const p = plan([work(500), work(500)], [coupon('k0', c), coupon('k1', c)]);
    expect(p.discount).toBe(800);
    expect(usedKeys(p).sort()).toEqual(['k0', 'k1']);
  });

  it('a limited coupon with one use left is used once', () => {
    const p = plan([work(500), work(500)], [coupon('U', { kind: 'price', value: 400, multiUse: true, usage: { count: 4, limit: 5 } })]);
    expect(p.discount).toBe(400);
    expect(p.orders).toHaveLength(1);
  });

  it('no coupons, or none that apply: one order without a coupon', () => {
    const works = [work(500), work(700)];
    expect(plan(works, [])).toMatchObject({ discount: 0, single: null, orders: [{ couponKey: null, subtotal: 1200 }] });
    const p = plan(works, [coupon('N', { eligibility: genre('none') }), coupon('T', { minSpend: 5000 })]);
    expect(p).toMatchObject({ discount: 0, single: null });
    expect(p.orders).toHaveLength(1);
    expect(p.useless.sort((a, b) => a.key.localeCompare(b.key))).toEqual([
      { key: 'N', why: 'noWork' },
      { key: 'T', why: 'threshold' },
    ]);
  });

  it('nothing selected, one work, free works', () => {
    expect(plan([], [coupon('A')])).toMatchObject({ subtotal: 0, orders: [], single: null });
    expect(plan([work(1000)], [coupon('A')])).toMatchObject({ discount: 100 });
    expect(plan([work(0), work(0)], [coupon('A')])).toMatchObject({ subtotal: 0, discount: 0, orders: [{ couponKey: null }] });
  });

  it('a price equal to maxItemPrice is allowed, one yen more is not', () => {
    const c = coupon('M', { maxItemPrice: 2749 });
    expect(plan([work(2749)], [c]).discount).toBe(274);
    expect(plan([work(2750)], [c]).discount).toBe(0);
  });

  it('one work short of minItems gives nothing; works outside the range do not count', () => {
    const c = coupon('I', { minItems: 3 });
    expect(plan([work(100), work(100), work(100, { site: 'books' })], [c]).discount).toBe(0);
    expect(plan([work(100), work(100), work(100)], [c]).discount).toBe(30);
  });

  it('everything on sale and the coupon does not say: off by default, on with the setting', () => {
    const works = [work(1000, sale), work(500, sale)];
    const c = coupon('Q', { appliesToDiscounted: null });
    expect(plan(works, [c])).toMatchObject({ discount: 0, useless: [{ key: 'Q', why: 'noWork' }] });
    expect(plan(works, [c], { treatUnknownAsUsable: true }).discount).toBe(150);
    expect(unknownDiscountedCoupons([c, coupon('A')], works, NOW).map((x) => x.key)).toEqual(['Q']);
    expect(unknownDiscountedCoupons([c], [work(1000)], NOW)).toEqual([]);
  });

  it('a one-time payment coupon is used once', () => {
    const pay = coupon('P', { kind: 'price', value: 400, minSpend: 1200, multiUse: false, eligibility: payment('home') });
    expect(plan([work(1200), work(1200)], [pay]).discount).toBe(400);
  });

  it('a payment coupon counts only works on its floors', () => {
    const pay = coupon('P', { kind: 'price', value: 400, minSpend: 1200, multiUse: false, eligibility: payment('home') });
    expect(plan([work(700), work(700, { site: 'books' })], [pay]).discount).toBe(0);
    expect(plan([work(700), work(500), work(700, { site: 'books' })], [pay])).toMatchObject({
      discount: 400,
      orders: [{ subtotal: 1900 }],
    });
  });

  it('a reusable fixed amount coupon is worth splitting for', () => {
    const p = plan([work(300), work(300)], [coupon('F', { kind: 'price', value: 400 })]);
    expect(p.discount).toBe(600);
    expect(p.orders).toHaveLength(2);
  });

  it.each([
    [180, 35, 63],
    [90, 70, 63],
  ])('integer floor: ¥%i at %i percent is ¥%i', (price, value, off) => {
    expect(plan([work(price)], [coupon('R', { value })]).discount).toBe(off);
  });

  it('points only break ties when the setting is on', () => {
    const works = [work(1000, { genres: ['a'], pointRate: 10 }), work(1000, { genres: ['a'], pointRate: 10 })];
    const coupons = [coupon('A', { eligibility: genre('a') })];
    expect(plan(works, coupons)).toMatchObject({ points: 0, basePoints: 0 });
    expect(plan(works, coupons, { usePoints: true })).toMatchObject({ basePoints: 200, points: 180, discount: 200 });
  });

  it('the largest possible amounts stay exact', () => {
    const works = Array.from({ length: MAX_PLAN_WORKS }, () => work(1_000_000, { pointRate: 100 }));
    const p = optimize(req(works, [coupon('A', { value: 99 })], { usePoints: true }));
    expect(p).toMatchObject({ subtotal: 15_000_000, discount: 14_850_000, basePoints: 15_000_000, points: 150_000 });
    expect(p.orders).toHaveLength(1);
    expect(() => optimize(req([...works, work(1)], []))).toThrow(/at most 15/);
  });
});

describe('which coupons take part (§12.1)', () => {
  it('lists every excluded coupon with its reason', () => {
    const { usable, excluded } = selectCoupons(
      [
        coupon('ok'),
        coupon('old', { expiresAt: at(0) }),
        coupon('soon', { startsAt: at(1) }),
        coupon('starts now', { startsAt: at(0) }),
        coupon('odd', { plannerUsable: false, unusableReason: 'x' }),
        coupon('kept'),
        coupon('gone', { usage: { count: 3, limit: 3 } }),
      ],
      ['kept', 'not held any more'],
      NOW,
    );
    expect(usable.map((c) => c.key)).toEqual(['ok', 'starts now']);
    expect(excluded.map((e) => [e.coupon.key, e.reason])).toEqual([
      ['old', 'expired'],
      ['soon', 'upcoming'],
      ['odd', 'unusable'],
      ['kept', 'reserved'],
      ['gone', 'usedUp'],
    ]);
  });

  it('remaining uses', () => {
    expect(remainingUses({ multiUse: true })).toBe(Infinity);
    expect(remainingUses({ multiUse: false })).toBe(1);
    expect(remainingUses({ multiUse: true, usage: { count: 1, limit: 3 } })).toBe(2);
    expect(remainingUses({ multiUse: false, usage: { count: 9, limit: 3 } })).toBe(0);
  });

  it('knows when the result will change next', () => {
    const coupons = [coupon('a', { expiresAt: at(5000) }), coupon('b', { startsAt: at(3000) })];
    expect(nextChangeAt(coupons, [], NOW)).toBe(NOW + 3000);
    expect(nextChangeAt(coupons, [work(1, { ...sale, discountEnd: at(1000) })], NOW)).toBe(NOW + 1000);
    expect(nextChangeAt([], [work(1, { discountEnd: at(-1) })], NOW)).toBeUndefined();
  });
});

describe('coupons parsed from the API fixture (§5.4)', () => {
  // fixture 是照規格欄位表寫的假資料：同人 30%（指定活動）、home／maniax 三件以上 15%、滿 ¥1,200 折 ¥400 的一次性券
  const parsed = parseCouponList(readFileSync(join(import.meta.dirname, 'fixtures/coupon-list.json'), 'utf8'), (html) => html);
  const now = Date.parse('2026-11-20T00:00:00.000Z');
  it('split the works the way the coupon texts say', () => {
    if (parsed.status !== 'ok') throw new Error(parsed.status);
    const held = (parsed.coupons as CouponInput[]).map((c): Coupon => ({ ...c, key: c.id, syncedAt: at(0) }));
    const { usable, excluded } = selectCoupons(held, [], now);
    expect([usable.length, excluded.length]).toEqual([3, 0]);
    const [a, b, c, d] = [
      work(1200, { genres: ['20261116coupon30'] }),
      work(1500, { site: 'maniax' }),
      work(980),
      work(900, { site: 'comic' }), // 三張券都不適用
    ];
    const r = req([a, b, c, d], usable, { nowMs: now });
    const p = optimize(r);
    verify(r, p);
    // 30% × 1,200 ＋ ¥400（1,500＋980 達到門檻），比三件一起用 15%（¥552）划算
    expect(p.discount).toBe(360 + 400);
    expect(p.single).toMatchObject({ discount: 552 });
    expect(p.orders).toHaveLength(2);
  });
});

describe('a work on sale with coupons from a Chinese account (v0.40, reported by the user)', () => {
  // RJ01739131（2026-12-31）：原價 ¥2,970、特價 ¥2,079，custom_genres 是空的。DLsite 顯示 18% 折 ¥374、15% 折 ¥311，20% 不能用。
  // 券名、券文是使用者帳號的原文；condition_type 沒有看過原始回應，作品沒有活動分類，所以能用的券只可能是 site_ids。
  const raw = (id: string, discount: string, maxPrice: string | null, info: string) => ({
    coupon_id: id,
    coupon_name: id,
    discount_type: 'rate',
    discount,
    is_multiple_use: true,
    condition_type: 'site_ids',
    conditions: { site_ids: ['home', 'maniax'], maximum_applicable_price: maxPrice, price_sum: 0, post_condition: null },
    condition_info: info,
    start_date: '2026-12-01 00:00:00',
    end_date: '2027-01-05 23:59:59',
  });
  const list = [
    raw('all_dlsite_20peroff_20261225', '20', '1099', '本優惠券也可用於正在打折的作品。'),
    raw('all_dlsite_15peroff_20261225', '15', '2749', '本優惠券也可用於正在打折的作品。<br>不適用於全年齡PC軟體專區的作品。'),
    raw('ovs_in_18p_dec_tw_202612', '18', null, '本優惠券還可用於打折中的作品。<br>請注意，本優惠券無法用於部分週刊連載作品。'),
  ];
  const parsed = parseCouponList(JSON.stringify(list), (html) => html.replace(/<[^>]*>/g, ' '));
  if (parsed.status !== 'ok') throw new Error(parsed.status);
  const coupons = (parsed.coupons as Omit<Coupon, 'key' | 'syncedAt'>[]).map((c) => ({ ...c, key: c.id, syncedAt: at(0) }));
  const works = [work(2079, { id: 'RJ01739131', ...sale, officialPrice: 2970, discountRate: 30, site: 'maniax', genres: [] })];

  it('uses the 18% coupon and matches the amounts DLsite shows', () => {
    const best = optimize(req(works, coupons));
    expect(best.discount).toBe(374);
    expect(best.orders.map((o) => o.couponKey)).toEqual(['ovs_in_18p_dec_tw_202612']);
    expect(optimize(req(works, coupons.slice(0, 2))).discount).toBe(311);
    expect(optimize(req(works, coupons.slice(0, 1))).discount).toBe(0);
  });
});

describe('15 works (same data and amounts as verify-m8)', () => {
  const works = Array.from({ length: 15 }, (_, i) => work(700 + i * 110, { genres: [`g${i % 4}`, `h${i % 3}`] }));
  const reusable = Array.from({ length: 6 }, (_, i) =>
    coupon(`R${i}`, { value: 10 + i * 4, eligibility: genre(i < 4 ? `g${i}` : `h${i - 4}`), expiresAt: inDays(26) }),
  );
  const oneTime = Array.from({ length: 8 }, (_, i) =>
    coupon(`L${i}`, { multiUse: false, kind: 'price', value: 300 + i * 40, expiresAt: inDays(16 + i) }),
  );
  it.each([
    [0, 5292],
    [4, 6052],
    [8, 6982],
  ])('%i one-time coupons save ¥%i', (k, off) => {
    expect(plan(works, [...reusable, ...oneTime.slice(0, k)]).discount).toBe(off);
  });
});

describe('where to compute (§12.2 step 6)', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => work(100 + i));
  it('up to 12 works on the page, 13 and more in a worker', () => {
    expect(needsWorker(req(many(12), [coupon('A')]))).toBe(false);
    expect(needsWorker(req(many(13), []))).toBe(true);
  });
  it('12 works with very many one-time coupons also go to the worker', () => {
    const once = Array.from({ length: 30 }, (_, i) => coupon(`o${i}`, { kind: 'price', multiUse: false, value: i + 1 }));
    expect(needsWorker(req(many(12), once))).toBe(true);
    expect(needsWorker(req(many(8), once))).toBe(false);
    // 折扣率券不必一次一次展開
    expect(
      needsWorker(
        req(
          many(12),
          once.map((c) => ({ ...c, kind: 'rate' as const })),
        ),
      ),
    ).toBe(false);
  });
});
