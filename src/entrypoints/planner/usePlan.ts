// 選的作品、券或設定改變時重算（§12）。
import { useEffect, useMemo, useState } from 'react';
import type { Coupon, PriceSnapshot } from '../../lib/models';
import { nextChangeAt, selectCoupons, unknownDiscountedCoupons, type ExcludedCoupon } from '../../lib/planner/candidates';
import type { PlanRequest, PlanResult } from '../../lib/planner/optimize';
import { runPlan } from '../../lib/planner/run';

/** setTimeout 的上限（約 24.8 天）；更久以後的變動不等。 */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export interface PlanInput {
  works: PriceSnapshot[];
  coupons: Coupon[];
  reservedKeys: string[];
  usePoints: boolean;
  treatUnknownAsUsable: boolean;
}
export interface PlanView {
  request: PlanRequest;
  result: PlanResult;
}

export interface PlanState {
  /** 最近一次算好的結果；正在重算時是上一次的（computing 為 true）。 */
  view: PlanView | null;
  computing: boolean;
  failed: boolean;
  excluded: ExcludedCoupon[];
  /** 沒寫能不能用在特價中的作品、而且影響到這次選的作品的券。 */
  unknownDiscounted: Coupon[];
}

/** 顯示用的「現在」：每分鐘更新一次，切回這個分頁、按鍵或點擊時也更新；和試算用的時間分開，才不會一直重算。 */
export function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // 不到 1 秒就不更新
    const tick = () => setNow((prev) => (Math.abs(Date.now() - prev) < 1000 ? prev : Date.now()));
    const timer = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    document.addEventListener('click', tick, true);
    document.addEventListener('keydown', tick, true);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      document.removeEventListener('click', tick, true);
      document.removeEventListener('keydown', tick, true);
    };
  }, []);
  return now;
}

export function usePlan(input: PlanInput): PlanState {
  const { works, coupons, reservedKeys, usePoints, treatUnknownAsUsable } = input;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [done, setDone] = useState<{ key: string; view: PlanView | null } | null>(null);

  // 查價途中 storage 一直在變、內容卻沒變：用內容當 key，不重算
  const contentKey = JSON.stringify([works, coupons, reservedKeys, usePoints, treatUnknownAsUsable]);
  const { request, excluded, unknownDiscounted } = useMemo(() => {
    const { usable, excluded } = selectCoupons(coupons, reservedKeys, nowMs);
    const request: PlanRequest = { works, coupons: usable, nowMs, usePoints, treatUnknownAsUsable };
    return { request, excluded, unknownDiscounted: unknownDiscountedCoupons(usable, works, nowMs) };
    // contentKey 就是上面這些值的內容
  }, [contentKey, nowMs]);
  const key = `${nowMs}|${contentKey}`;

  useEffect(() => {
    let alive = true;
    const run = runPlan(request);
    run.result.then(
      (result) => alive && setDone({ key, view: { request, result } }),
      (e: unknown) => {
        console.error('[DL_Assistant] 試算失敗', e);
        if (alive) setDone({ key, view: null });
      },
    );
    return () => {
      alive = false;
      run.cancel();
    };
  }, [request, key]);

  // 頁面開著的時候券到期、特價截止、有次數的券少一天：到那個時間重算
  useEffect(() => {
    const next = nextChangeAt(coupons, works, nowMs);
    if (next === undefined) return;
    const timer = setTimeout(() => setNowMs(Date.now()), Math.min(Math.max(next - Date.now(), 0) + 50, MAX_TIMEOUT_MS));
    // 電腦睡眠過後計時器會晚到：切回這個分頁時補看一次
    const onVisible = () => {
      if (Date.now() >= next) setNowMs(Date.now());
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [contentKey, nowMs]);

  const current = done?.key === key;
  return { view: done?.view ?? null, computing: !current, failed: current && done.view === null, excluded, unknownDiscounted };
}
