// 選的作品、券或設定改變時重算（§12）。
import { useEffect, useMemo, useState } from 'react';
import { useWakeAt } from '../../components/useClock';
import type { Coupon, PriceSnapshot } from '../../lib/models';
import { nextChangeAt, selectCoupons, unknownDiscountedCoupons, type ExcludedCoupon } from '../../lib/planner/candidates';
import { worksWithBundles, type PlanBundle, type PlanRequest, type PlanResult } from '../../lib/planner/optimize';
import { runPlan } from '../../lib/planner/run';

export interface PlanInput {
  works: PriceSnapshot[];
  coupons: Coupon[];
  reservedKeys: string[];
  usePoints: boolean;
  treatUnknownAsUsable: boolean;
  bundles: PlanBundle[];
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

export function usePlan(input: PlanInput): PlanState {
  const { works, coupons, reservedKeys, usePoints, treatUnknownAsUsable, bundles } = input;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [done, setDone] = useState<{ key: string; view: PlanView | null } | null>(null);

  // 查價途中 storage 一直在變、內容卻沒變：用內容當 key，不重算
  const contentKey = JSON.stringify([works, coupons, reservedKeys, usePoints, treatUnknownAsUsable, bundles]);
  const { request, excluded, unknownDiscounted } = useMemo(() => {
    const { usable, excluded } = selectCoupons(coupons, reservedKeys, nowMs);
    const request: PlanRequest = { works, coupons: usable, nowMs, usePoints, treatUnknownAsUsable, bundles };
    return { request, excluded, unknownDiscounted: unknownDiscountedCoupons(usable, worksWithBundles(works, bundles), nowMs) };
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
  useWakeAt(
    useMemo(() => nextChangeAt(coupons, works, nowMs), [contentKey, nowMs]),
    nowMs,
    setNowMs,
  );

  const current = done?.key === key;
  return { view: done?.view ?? null, computing: !current, failed: current && done.view === null, excluded, unknownDiscounted };
}
