// F14 優惠券：同步狀態與「立即同步」（popup、儀表板共用）、持有的券清單（儀表板）。
// 券名與條件是外部資料，只當純文字顯示（§3.2.1）；不提供優惠券管理頁的連結（§3.4）。
import { useEffect, useMemo, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { couponConditionSummary, couponPeriod, invalidFieldsText, syncStatusView } from '../lib/coupons/status';
import { isoToMs, localDate, localMonthDayTime, nowIso } from '../lib/dates';
import { reasonText, send } from '../lib/ext-client';
import type { Coupon, CouponSyncState } from '../lib/models';
import { couponValueText } from '../lib/notify';
import { nextChangeAt } from '../lib/planner/candidates';
import { readCoupons, readCouponSync, STORAGE_KEYS } from '../lib/storage';
import { useWakeAt } from './useClock';

export interface CouponData {
  coupons: Coupon[];
  sync: CouponSyncState;
}

/** 持有的券與同步狀態。過期的不列出來，頁面開著時到期也會馬上拿掉（v0.40）；storage 裡的由 background 刪除。 */
export function useCoupons(): CouponData | null {
  const [data, setData] = useState<CouponData | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    let alive = true;
    let seq = 0;
    const load = async () => {
      const mine = ++seq;
      const [coupons, sync] = await Promise.all([readCoupons(), readCouponSync()]);
      if (alive && mine === seq) setData({ coupons: [...coupons.values()], sync });
    };
    void load();
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && (STORAGE_KEYS.coupons in changes || STORAGE_KEYS.couponSync in changes)) void load();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, []);
  useWakeAt(
    useMemo(() => nextChangeAt(data?.coupons ?? [], [], nowMs), [data, nowMs]),
    nowMs,
    setNowMs,
  );
  return useMemo(() => data && { ...data, coupons: data.coupons.filter((c) => isoToMs(c.expiresAt) > nowMs) }, [data, nowMs]);
}

/** 按下「立即同步」後最多等多久（background 找分頁最多約 15 秒，content script 的請求 30 秒逾時）。 */
const RESULT_WAIT_MS = 50_000;

export function SyncStatus({ coupons, sync }: CouponData) {
  const [busy, setBusy] = useState(false);
  /** 正在等哪個時間之後的結果。按下去就開始算：background 沒有回覆時也會逾時，按鈕不會一直停用。 */
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  /** 目前這一次「立即同步」的編號；逾時或又按了一次之後，之前那次的回覆不處理。 */
  const attempt = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const view = syncStatusView(sync, coupons.length);
  const done = waitingSince !== null && sync.lastResultAt !== undefined && isoToMs(sync.lastResultAt) >= waitingSince;
  const waiting = waitingSince !== null && !done;

  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => {
      attempt.current++;
      setWaitingSince(null);
      setError('沒有收到同步結果，請重新整理 DLsite 頁面後再試');
    }, RESULT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  const syncNow = async () => {
    const mine = ++attempt.current;
    setWaitingSince(Date.now());
    setError(null);
    const r = await send({ type: 'syncCouponsNow' });
    if (r.ok || mine !== attempt.current) return;
    setWaitingSince(null);
    setError(reasonText(r.reason) ?? null);
  };
  const clear = async () => {
    setBusy(true);
    setError(null);
    const r = await send({ type: 'clearCoupons' });
    setBusy(false);
    if (!r.ok) setError(reasonText(r.reason) ?? null);
  };

  return (
    <div className="text-xs">
      <div className="flex items-start justify-between gap-2">
        <p role="status" className={view.tone === 'warn' ? 'text-warn' : 'text-ink-muted'} data-testid="coupon-status">
          {waiting ? '同步中…' : view.text}
        </p>
        <button
          type="button"
          className="shrink-0 rounded-md border border-line-strong bg-surface px-2 py-0.5 text-ink-soft hover:bg-raised disabled:opacity-50"
          disabled={busy || waiting}
          data-testid="coupon-sync-now"
          onClick={() => void syncNow()}
        >
          立即同步
        </button>
      </div>
      {view.canClear && !waiting && (
        <button
          type="button"
          className="mt-1 text-accent underline disabled:opacity-50"
          disabled={busy}
          data-testid="coupon-clear"
          onClick={() => void clear()}
        >
          清空本機的券
        </button>
      )}
      {error && (
        <p role="alert" className="mt-1 text-sale" data-testid="coupon-error">
          {error}
        </p>
      )}
    </div>
  );
}

function CouponRow({ c, now }: { c: Coupon; now: string }) {
  return (
    <li className="px-4 py-3" data-testid="coupon">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 break-words">
          <span className="mr-2 font-bold">{couponValueText(c)}</span>
          {c.name}
        </span>
        <span className="shrink-0 text-xs text-ink-muted">
          {couponPeriod(c, now) === 'upcoming' && <span className="mr-1 rounded bg-line px-1 text-ink-soft">尚未開始</span>}
          {localDate(c.expiresAt)} {localMonthDayTime(c.expiresAt).split(' ')[1]} 到期
        </span>
      </div>
      <p className="mt-0.5 text-xs text-ink-muted">{couponConditionSummary(c)}</p>
      {!c.plannerUsable && <p className="mt-0.5 text-xs text-warn">不列入試算與到期提醒：{c.unusableReason}</p>}
      {c.conditionText && (
        <details className="mt-0.5 text-xs text-ink-muted">
          <summary className="cursor-pointer">使用條件</summary>
          <p className="mt-1 break-words">{c.conditionText}</p>
        </details>
      )}
    </li>
  );
}

/** `list`：列出每一張券（儀表板）；popup 只顯示張數與同步狀態。 */
export function CouponPanel({ list = false }: { list?: boolean }) {
  const data = useCoupons();
  if (!data) return null;
  const coupons = [...data.coupons].sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
  const now = nowIso();
  const invalidFields = list ? invalidFieldsText(data.sync) : null;
  return (
    <section
      className={list ? 'overflow-hidden rounded-xl border border-line bg-surface shadow-xs' : 'mt-3 border-t border-line pt-2'}
      aria-label="優惠券"
      data-testid="coupon-panel"
    >
      <div className={list ? 'px-4 pt-3 pb-3' : ''}>
        <h2 className={list ? 'mb-1 text-sm font-semibold' : 'mb-1 text-xs font-bold'}>優惠券</h2>
        <SyncStatus coupons={data.coupons} sync={data.sync} />
      </div>
      {invalidFields && (
        <p className={`text-xs text-warn ${list ? 'px-4 pb-3' : 'mt-1'}`} data-testid="coupon-invalid-fields">
          無法解析的欄位：{invalidFields}
        </p>
      )}
      {list && coupons.length > 0 && (
        <>
          <ul className="divide-y divide-line border-y border-line" data-testid="coupon-list">
            {coupons.map((c) => (
              <CouponRow key={c.key} c={c} now={now} />
            ))}
          </ul>
          <p className="px-4 py-3 text-xs text-ink-muted">
            和 DLsite 的「マイページ → クーポン管理」核對張數；那一頁的 R18 券要勾選才會顯示。券的資料只存在這台電腦，不會匯出或送出。
          </p>
        </>
      )}
    </section>
  );
}
