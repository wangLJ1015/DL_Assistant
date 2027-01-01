// F15、F16 購買試算（§12）：選作品 → 算出怎麼分單、每單用哪張券最便宜。只給建議，不操作 DLsite 的購物車。
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { SyncStatus, useCoupons, type CouponData } from '../../components/CouponPanel';
import { Logo } from '../../components/Logo';
import { Money, RateNote } from '../../components/Money';
import { ThemeSwitch } from '../../components/Theme';
import { BUTTON, CARD, PAGE } from '../../components/ui';
import { useBulkbuyClock } from '../../components/useBulkbuy';
import { WorkImage } from '../../components/WorkImage';
import { WorkLink } from '../../components/WorkLink';
import { bulkbuyOf, groupByBulkbuy, plannerNotice, type Campaigns } from '../../lib/bulkbuy';
import { COUPON_EXPIRING_WITHIN_MS } from '../../lib/coupons/expiring';
import { couponConditionSummary, couponPeriod } from '../../lib/coupons/status';
import { isoToMs, localDate, localMonthDayTime, msToIso } from '../../lib/dates';
import { saleEnded } from '../../lib/deals';
import { reasonText, send } from '../../lib/ext-client';
import type { ExtMessage } from '../../lib/messages';
import type { Coupon, PriceSnapshot, Settings } from '../../lib/models';
import { extPageUrl, goToPage } from '../../lib/nav';
import { isOverCapNonDoujin } from '../../lib/coupons/eligibility';
import { couponValueText } from '../../lib/notify';
import type { ExcludedReason } from '../../lib/planner/candidates';
import { MAX_LIMITED, MAX_PLAN_WORKS, type PlanOrder, type PlanResult } from '../../lib/planner/optimize';
import { isOnSale } from '../../lib/rules';
import { RECHECK_COOLDOWN_MS } from '../../lib/storage';
import { loadSelection, saveSelection } from './selection';
import { usePlan, type PlanState, type PlanView } from './usePlan';
import { toWorkView, useLookups, usePlannerData, type PlannerData, type WorkView } from './usePlannerData';
import { LowestNote, WorkPicker } from './WorkPicker';

const dateTime = (iso: string) => `${localDate(iso)} ${localMonthDayTime(iso).split(' ')[1]}`;
/** 距離上次同步超過這麼久就提示先同步（§12.1）。 */
const SYNC_STALE_MS = 24 * 3_600_000;
/** 查價超過這麼久就標示出來（例如暫停追蹤的作品）。 */
const PRICE_STALE_MS = 24 * 3_600_000;
const EXPIRING_SHOWN = 5;

function Notice({ tone = 'warn', testId, children }: { tone?: 'warn' | 'info'; testId?: string; children: ReactNode }) {
  const cls = tone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-accent-soft text-ink';
  return (
    <p role="status" className={`mt-2 rounded-lg px-3 py-2 text-sm ${cls}`} data-testid={testId}>
      {children}
    </p>
  );
}

export function App() {
  const data = usePlannerData();
  const couponData = useCoupons();
  if (!data || !couponData)
    return (
      <main className={PAGE}>
        <p className="text-ink-muted">載入中…</p>
      </main>
    );
  return <Planner data={data} coupons={couponData.coupons} sync={couponData.sync} />;
}

function Planner({ data, coupons, sync }: { data: PlannerData } & CouponData) {
  const [selected, setSelected] = useState(() => loadSelection().selected);
  const [manual, setManual] = useState(() => loadSelection().manual);
  const [error, setError] = useState<string | null>(null);
  /** 按「重新查價」之後的說明；選的作品改變就清掉。 */
  const [notice, setNotice] = useState<string | null>(null);
  const { lookups, look, errorOf } = useLookups();
  const { settings } = data;

  const { campaigns, nowMs } = useBulkbuyClock();
  const loading = (id: string) => lookups.get(id)?.loading === true;
  const viewOf = (id: string) => toWorkView(id, data, lookups.get(id)?.found);
  const views = selected.map(viewOf);
  const works = views.flatMap((v) => (v.snapshot?.available ? [v.snapshot] : []));

  useEffect(() => {
    saveSelection({ selected, manual });
  }, [selected, manual]);
  // 從別的頁面切回來：還沒有價格的（沒有追蹤的作品）再查一次，24 小時內查過的由 background 用快取回覆（§3.5）
  useEffect(() => {
    const missing = selected.filter((id) => !viewOf(id).snapshot);
    if (missing.length > 0) look(missing);
    // 只在打開頁面時做一次
  }, []);

  // 進行中而且內容已知的合購活動（v0.44）；還沒開始的 DLsite 沒有公布件數，算不出來
  const bundles = campaigns
    ? groupByBulkbuy(works.map((s) => ({ id: s.id, bulkbuy: bulkbuyOf(s, viewOf(s.id).paused, campaigns, nowMs) }))).flatMap(
        ({ key, offer, works: list }) =>
          offer ? [{ key, minItems: offer.minItems, discountRate: offer.discountRate, workIds: list.map((w) => w.id) }] : [],
      )
    : [];
  const plan = usePlan({
    bundles,
    works,
    coupons,
    reservedKeys: settings.reservedCouponKeys,
    usePoints: settings.usePointPaymentMethod,
    treatUnknownAsUsable: settings.treatUnknownDiscountedAsUsable,
  });

  const add = (ids: readonly string[]) => {
    setNotice(null);
    const fresh = [...new Set(ids)].filter((id) => !selected.includes(id));
    const taken = fresh.slice(0, Math.max(0, MAX_PLAN_WORKS - selected.length));
    setError(taken.length < fresh.length ? `一次最多試算 ${MAX_PLAN_WORKS} 件，有 ${fresh.length - taken.length} 件沒有加入` : null);
    setSelected([...selected, ...taken]);
    const missing = taken.filter((id) => !viewOf(id).snapshot && !loading(id));
    if (missing.length > 0) look(missing);
  };
  const remove = (id: string) => {
    setError(null);
    setNotice(null);
    setSelected(selected.filter((x) => x !== id));
  };
  const run = async (msg: ExtMessage) => {
    setError(null);
    const r = await send(msg);
    if (!r.ok) setError(reasonText(r.reason) ?? null);
  };
  const refreshPrices = () => {
    setNotice(null);
    const tracked = views.filter((v) => v.tracked && !v.paused).map((v) => v.id);
    if (tracked.length > 0) void run({ type: 'recheck', ids: tracked });
    const others = views.filter((v) => !v.tracked && !loading(v.id)).map((v) => v.id);
    if (others.length > 0) look(others, true);
    // 暫停追蹤的不查價（§4.1）：說清楚，不要按了沒有反應
    const paused = views.filter((v) => v.paused).length;
    const recent = views.filter(
      (v) =>
        !v.tracked && v.snapshot && !saleEnded(v.snapshot, Date.now()) && Date.now() - isoToMs(v.snapshot.checkedAt) < RECHECK_COOLDOWN_MS,
    ).length;
    const notes = [
      ...(paused > 0 ? [`有 ${paused} 件暫停追蹤中，不會重新查價。要更新價格，請先在儀表板恢復追蹤。`] : []),
      ...(recent > 0 ? [`有 ${recent} 件 10 分鐘內查過，沿用剛才的價格。`] : []),
    ];
    if (notes.length > 0) setNotice(notes.join(''));
  };

  return (
    <main className={PAGE}>
      <header className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight">
          <Logo />
          DL_Assistant 購買試算
        </h1>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <ThemeSwitch onError={(reason) => setError(reasonText(reason) ?? null)} />
          <button type="button" className={BUTTON} onClick={() => goToPage(extPageUrl('dashboard'))}>
            開啟儀表板
          </button>
        </div>
      </header>

      <ExpiringCoupons coupons={coupons} reservedKeys={settings.reservedCouponKeys} nowMs={nowMs} />

      {error && (
        <p role="alert" className="mb-3 rounded-xl bg-warn-soft px-4 py-2.5 text-warn" data-testid="planner-error">
          {error}
        </p>
      )}

      <WorkPicker
        data={data}
        lookups={lookups}
        selected={selected}
        manual={manual}
        nowMs={nowMs}
        campaigns={campaigns}
        onAdd={add}
        onRemove={remove}
        onManual={(id) => {
          setManual((m) => (m.includes(id) ? m : [...m, id]));
          add([id]);
        }}
      />

      <SelectedWorks
        views={views}
        nowMs={nowMs}
        notice={notice}
        loading={loading}
        errorOf={errorOf}
        onRemove={remove}
        onClear={() => {
          setNotice(null);
          setSelected([]);
        }}
        onRefresh={refreshPrices}
      />

      {works.length > 0 && (
        <Result
          plan={plan}
          waiting={views.filter((v) => !v.snapshot && loading(v.id)).length}
          left={views.length - works.length}
          viewOf={viewOf}
          coupons={coupons}
          settings={settings}
          lastSuccessAt={sync.lastSuccessAt}
          nowMs={nowMs}
          campaigns={campaigns}
        />
      )}

      {/* 放在這裡而不是試算結果裡：還沒選作品、計算中、試算失敗時，上面也有金額（F11） */}
      {(data.snapshots.size > 0 || works.length > 0) && <RateNote />}

      <Options settings={settings} onChange={(partial) => void run({ type: 'setSettings', partial })} />

      <Coupons
        coupons={coupons}
        sync={sync}
        plan={plan}
        hasWorks={works.length > 0}
        reservedKeys={settings.reservedCouponKeys}
        onReserve={(key, reserved) => void run({ type: 'setCouponReserved', key, reserved })}
      />
    </main>
  );
}

/** §12.4：7 天內到期的券，放在最上面。 */
function ExpiringCoupons({ coupons, reservedKeys, nowMs }: { coupons: Coupon[]; reservedKeys: string[]; nowMs: number }) {
  const now = msToIso(nowMs);
  const soon = coupons
    .filter((c) => couponPeriod(c, now) === 'active' && isoToMs(c.expiresAt) - nowMs <= COUPON_EXPIRING_WITHIN_MS)
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
  if (soon.length === 0) return null;
  return (
    <section className="mb-3 rounded-xl bg-warn-soft px-4 py-2.5 text-warn" aria-label="快到期的券" data-testid="planner-expiring">
      <h2 className="font-bold">{soon.length} 張券 7 天內到期</h2>
      <ul className="mt-1 text-xs">
        {soon.slice(0, EXPIRING_SHOWN).map((c) => (
          <li key={c.key} className="break-words">
            {dateTime(c.expiresAt)} 到期：{couponValueText(c)} {c.name}
            {reservedKeys.includes(c.key) && '（你設定為留著不用）'}
          </li>
        ))}
        {soon.length > EXPIRING_SHOWN && <li>還有 {soon.length - EXPIRING_SHOWN} 張，見下方的券清單</li>}
      </ul>
    </section>
  );
}

interface SelectedProps {
  views: WorkView[];
  nowMs: number;
  notice: string | null;
  loading: (id: string) => boolean;
  errorOf: (id: string, snapshot: PriceSnapshot | undefined) => string | undefined;
  onRemove: (id: string) => void;
  onClear: () => void;
  onRefresh: () => void;
}

/** 選好的作品：現價和史低並列（§12.4）。 */
function SelectedWorks({ views, nowMs, notice, loading, errorOf, onRemove, onClear, onRefresh }: SelectedProps) {
  if (views.length === 0)
    return (
      <section className={`${CARD} mt-4 px-4 py-3`} aria-label="試算作品">
        <h2 className="text-base font-semibold">試算作品</h2>
        <p className="mt-1 text-ink-muted">點上面的封面選好作品後，會自動算出最便宜的分單與用券方式。</p>
      </section>
    );
  return (
    <section className={`${CARD} mt-4 px-4 py-3`} aria-label="試算作品" data-testid="selected-works">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-base font-semibold">試算作品</h2>
        <span className="flex gap-1">
          <button
            type="button"
            className={BUTTON}
            disabled={views.some((v) => loading(v.id))}
            data-testid="refresh-prices"
            onClick={onRefresh}
          >
            重新查價
          </button>
          <button type="button" className={BUTTON} onClick={onClear}>
            全部移除
          </button>
        </span>
      </div>
      {notice && <Notice testId="refresh-notice">{notice}</Notice>}
      <ul className="divide-y divide-line">
        {views.map((v) => (
          <li key={v.id} className="flex gap-3 py-2.5" data-work-id={v.id}>
            <WorkImage url={v.imageUrl} className="h-12 w-16 shrink-0 rounded-lg object-cover" />
            <div className="min-w-0 flex-1">
              <WorkLink site={v.site} id={v.id} className="line-clamp-1 font-medium text-ink hover:text-accent hover:underline">
                {v.title}
              </WorkLink>
              <PriceLine view={v} nowMs={nowMs} loading={loading(v.id)} error={errorOf(v.id, v.snapshot)} />
              {v.suggestWait && (
                <p className="mt-0.5 text-xs text-warn" data-testid="wait-suggest">
                  建議等特價：現價比史低高，而且這件作品一年有很多天在打折。
                  <button type="button" className="ml-1 text-accent underline" data-testid="exclude-work" onClick={() => onRemove(v.id)}>
                    排除這件再算一次
                  </button>
                </p>
              )}
            </div>
            <button
              type="button"
              className="shrink-0 self-start text-xs text-ink-muted hover:text-sale"
              aria-label={`移除 ${v.title}`}
              onClick={() => onRemove(v.id)}
            >
              移除
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PriceLine({ view, nowMs, loading, error }: { view: WorkView; nowMs: number; loading: boolean; error: string | undefined }) {
  const s = view.snapshot;
  if (!s)
    return (
      <p className="text-xs text-ink-muted" data-testid="work-price">
        {loading ? '查價中…' : <span className="text-sale">{error ?? '還沒有價格'}，沒有算進去</span>}
      </p>
    );
  if (!s.available)
    return (
      <p className="text-xs text-sale" data-testid="work-price">
        目前查不到這件作品（可能已下架），沒有算進去
      </p>
    );
  const onSale = isOnSale(s, nowMs);
  const { best, dlwatcher, own } = view.lowest;
  const stale = nowMs - isoToMs(s.checkedAt) > PRICE_STALE_MS;
  return (
    <p className="text-xs text-ink-soft" data-testid="work-price">
      <Money yen={s.price} className={`text-sm font-bold ${onSale ? 'text-sale' : 'text-ink'}`} />
      {onSale && (
        <span className="ml-1 text-ink-muted">
          <s>
            <Money yen={s.officialPrice} />
          </s>{' '}
          {s.discountRate}% OFF
          {s.discountEnd && `，${localMonthDayTime(s.discountEnd)} 截止`}
        </span>
      )}
      <span className="ml-3" data-testid="work-lowest">
        {best === undefined ? (
          '還沒有史低資料'
        ) : (
          <>
            史低 <Money yen={best.price} />
            {best.source === 'dlwatcher' ? '（DLWatcher）' : `（自 ${localDate(own!.since)} 開始追蹤以來）`}
            <LowestNote view={view} nowMs={nowMs} />
          </>
        )}
        {dlwatcher?.divergent && '，DLWatcher 資料與自己的紀錄差異很大'}
      </span>
      {loading && <span className="ml-3">查價中…</span>}
      {error && !loading && (
        <span className="ml-3 text-sale" data-testid="price-error">
          {error}
        </span>
      )}
      {saleEnded(s, nowMs) ? (
        <span className="ml-3 text-warn" data-testid="sale-ended">
          特價已截止，這個價格可能不對，{view.paused ? '暫停追蹤中不會查價，請先恢復追蹤' : '請重新查價'}
        </span>
      ) : null}
      <span className={`ml-3 ${stale ? 'text-warn' : 'text-ink-muted'}`} data-testid="checked-at">
        {dateTime(s.checkedAt)} 查的價格{view.paused && '（暫停追蹤中，不會更新）'}
      </span>
    </p>
  );
}

interface ResultProps {
  plan: PlanState;
  /** 還在查價的件數；left 是所有沒有算進去的件數（含查價中、查不到的）。 */
  waiting: number;
  left: number;
  viewOf: (id: string) => WorkView;
  coupons: Coupon[];
  settings: Settings;
  lastSuccessAt: string | undefined;
  nowMs: number;
  campaigns: Campaigns | null;
}

function Result({ plan, waiting, left, viewOf, coupons, settings, lastSuccessAt, nowMs, campaigns }: ResultProps) {
  const { view, computing, failed } = plan;
  if (failed) return <Notice>試算失敗，請重新整理這個頁面再試。</Notice>;
  if (!view || view.request.works.length === 0) return <p className="mt-4 text-ink-muted">計算中…</p>;
  const syncStale = lastSuccessAt === undefined || nowMs - isoToMs(lastSuccessAt) > SYNC_STALE_MS;
  return (
    <section className={`${CARD} mt-4 px-4 py-3`} aria-label="試算結果" aria-busy={computing} data-testid="plan-result">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 className="text-base font-semibold">
          試算結果{computing && <span className="ml-2 font-normal text-ink-muted">重新計算中…</span>}
        </h2>
        <span className="text-xs text-ink-soft" data-testid="coupon-basis">
          {lastSuccessAt ? `依 ${dateTime(lastSuccessAt)} 同步的券計算` : '還沒有同步過優惠券，只能算不用券的金額'}
        </span>
      </div>
      {syncStale && (
        <Notice testId="sync-stale">{lastSuccessAt ? '券超過 24 小時沒有同步，' : ''}請先在下面的「優惠券」按「立即同步」。</Notice>
      )}
      {left > 0 && (
        <Notice testId="warn-incomplete">
          還有 {left} 件沒有算進去{waiting > 0 ? `（${waiting} 件查價中，查到後會自動重算）` : '（沒有價格，原因見上面的清單）'}。
        </Notice>
      )}
      <div className={computing ? 'opacity-50' : ''}>
        <Comparison view={view} coupons={coupons} />
        <Orders view={view} viewOf={viewOf} coupons={coupons} />
        <Warnings
          view={view}
          viewOf={viewOf}
          coupons={coupons}
          unknownDiscounted={plan.unknownDiscounted}
          settings={settings}
          campaigns={campaigns}
          nowMs={nowMs}
        />
      </div>
      <p className="mt-2 text-xs text-ink-muted">
        依目前規則設定計算，結帳前請以 DLsite
        購物車顯示的金額為準。一筆結帳只能用一張券，請照上面的分單分次結帳。用掉券之後想再試算，請先按「立即同步」，否則用掉的券可能還會被列入。結帳失敗時，券大約
        30 分鐘到 3 小時後會自動退回。
      </p>
    </section>
  );
}

const couponLabel = (c: Coupon | undefined) => (c ? `${couponValueText(c)} ${c.name}` : '已經不在了的券');

/** F16：三種買法的金額。 */
function Comparison({ view, coupons }: { view: PlanView; coupons: Coupon[] }) {
  const { request, result } = view;
  const { single, none } = result;
  const only = result.orders.length === 1 ? result.orders[0] : undefined;
  const rows: { id: string; name: ReactNode; off: number; points: number }[] = [
    {
      id: 'none',
      name: `全部一起買，不用券${none.bundled.length > 0 ? `（${none.bundled.length} 件用合購價）` : ''}`,
      off: none.discount,
      points: result.basePoints,
    },
    {
      id: 'single',
      name: single
        ? `全部一起買，只用效果最好的一張券（${couponLabel(coupons.find((c) => c.key === single.couponKey))}）`
        : '全部一起買，只用一張券（沒有用得到的券）',
      off: single?.discount ?? none.discount,
      points: single?.points ?? result.basePoints,
    },
    {
      id: 'best',
      name:
        only && only.couponKey === null
          ? `最佳方案：${only.bundled.length > 0 ? '用合購' : '不用券'}，一次結帳`
          : `最佳方案：分 ${result.orders.length} 筆結帳`,
      off: result.discount,
      points: result.points,
    },
  ];
  return (
    <table className="mt-3 w-full border-collapse text-left tabular-nums" data-testid="comparison">
      <thead className="bg-raised text-xs text-ink-soft">
        <tr>
          <th className="p-2 font-medium">買法</th>
          <th className="p-2 text-right font-medium">折扣</th>
          <th className="p-2 text-right font-medium">實付</th>
          {request.usePoints && <th className="p-2 text-right font-medium">可得點數</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className={`border-t border-line ${r.id === 'best' ? 'bg-good-soft font-semibold' : ''}`} data-plan={r.id}>
            <td className="p-2 break-words">{r.name}</td>
            <td className="p-2 text-right">{r.off === 0 ? '—' : <Money yen={Math.abs(r.off)} sign={r.off > 0 ? '−' : '+'} />}</td>
            <td className="p-2 text-right" data-testid="paid">
              <Money yen={result.subtotal - r.off} />
            </td>
            {request.usePoints && <td className="p-2 text-right">{r.points.toLocaleString('ja-JP')}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Orders({ view, viewOf, coupons }: { view: PlanView; viewOf: (id: string) => WorkView; coupons: Coupon[] }) {
  const { request, result } = view;
  const price = new Map(request.works.map((s) => [s.id, s.price]));
  return (
    <ol className="mt-3 space-y-2" data-testid="orders">
      {result.orders.map((o, i) => (
        <OrderCard
          key={o.workIds.join()}
          order={o}
          no={i + 1}
          coupon={coupons.find((c) => c.key === o.couponKey)}
          titleOf={(id) => viewOf(id).title}
          priceOf={(id) => price.get(id) ?? 0}
          usePoints={request.usePoints}
        />
      ))}
    </ol>
  );
}

interface OrderCardProps {
  order: PlanOrder;
  no: number;
  coupon: Coupon | undefined;
  titleOf: (id: string) => string;
  priceOf: (id: string) => number;
  usePoints: boolean;
}

function OrderCard({ order: o, no, coupon, titleOf, priceOf, usePoints }: OrderCardProps) {
  const setPrice = new Map(o.bundled.map((b) => [b.id, b.price]));
  return (
    <li className="overflow-hidden rounded-lg border border-line" data-testid="order" data-coupon={o.couponKey ?? ''}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-line bg-raised px-3 py-1.5">
        <span className="min-w-0 break-words">
          <span className="mr-2 font-bold">第 {no} 筆</span>
          {o.bundled.length > 0 && `合購 ${o.bundled.length} 件，`}
          {o.couponKey === null ? '不用券' : `用「${couponLabel(coupon)}」`}
        </span>
        <span className="shrink-0">
          小計 <Money yen={o.subtotal} />
          {o.discount > 0 && (
            <>
              ，折 <Money yen={o.discount} />
            </>
          )}
          ，實付 <Money yen={o.subtotal - o.discount} className="font-bold" />
          {usePoints && `，得 ${o.points.toLocaleString('ja-JP')} 點`}
        </span>
      </div>
      <ul className="px-3 py-1.5 text-xs">
        {o.workIds.map((id) => (
          <li key={id} className="flex justify-between gap-3 py-0.5">
            <span className="min-w-0 truncate">
              <span className="mr-2 font-mono text-ink-muted">{id}</span>
              {titleOf(id)}
            </span>
            <span className="shrink-0 text-ink-soft">
              {o.couponKey !== null && !o.discountedIds.includes(id) && <span className="mr-2 text-ink-muted">這張券不適用，一起結帳</span>}
              {setPrice.has(id) ? (
                <>
                  <span className="mr-2 text-ink-muted">合購價</span>
                  <Money yen={setPrice.get(id)!} />
                </>
              ) : (
                <Money yen={priceOf(id)} />
              )}
            </span>
          </li>
        ))}
      </ul>
      {coupon?.usage && <p className="px-3 pb-1.5 text-xs text-warn">這張券還能用幾次是依推測計算，結帳前請先確認。</p>}
    </li>
  );
}

function Warnings({
  view,
  viewOf,
  coupons,
  unknownDiscounted,
  settings,
  campaigns,
  nowMs,
}: {
  view: PlanView;
  viewOf: (id: string) => WorkView;
  coupons: Coupon[];
  unknownDiscounted: Coupon[];
  settings: Settings;
  campaigns: Campaigns | null;
  nowMs: number;
}) {
  const { request, result } = view;
  const ended = request.works.filter((s) => saleEnded(s, request.nowMs));
  // 每個合購活動一則（v0.42）
  const byBundle = new Set(result.orders.flatMap((o) => o.bundled.map((b) => b.id)));
  const bundles = campaigns
    ? groupByBulkbuy(request.works.map((s) => ({ snapshot: s, bulkbuy: bulkbuyOf(s, viewOf(s.id).paused, campaigns, nowMs) })))
    : [];
  const titles = (list: PriceSnapshot[]) => list.map((s) => viewOf(s.id).title).join('、');
  const names = unknownDiscounted.map((c) => c.name).join('、');
  // §10.2 p：單價超過上限的非同人作品照樣算折扣，還沒有和 DLsite 比對過
  const overCap = result.orders.flatMap((o) => {
    const c = coupons.find((x) => x.key === o.couponKey);
    const setPrice = new Map(o.bundled.map((b) => [b.id, b.price]));
    return c
      ? request.works.filter(
          (s) => o.discountedIds.includes(s.id) && isOverCapNonDoujin(c, { id: s.id, price: setPrice.get(s.id) ?? s.price }),
        )
      : [];
  });
  return (
    <>
      {ended.length > 0 && <Notice testId="warn-ended">有 {ended.length} 件作品的特價已經截止，金額可能不對，請先更新價格。</Notice>}
      {overCap.length > 0 && (
        <Notice testId="warn-cap">
          這幾件超過券的單價上限，但不是同人作品，試算當成不受上限限制，結帳前請確認折扣有沒有算進去：{titles(overCap)}
        </Notice>
      )}
      {unknownDiscounted.length > 0 && (
        <Notice testId="warn-unknown">
          {settings.treatUnknownDiscountedAsUsable
            ? `這些券沒有寫清楚能不能用在特價中的作品，試算當成可以用，結帳前請確認折扣有沒有算進去：${names}`
            : `這些券沒有寫清楚能不能用在特價中的作品，所以沒有用在特價中的作品上：${names}。確定可以用的話，勾選下面的設定再算一次。`}
        </Notice>
      )}
      {result.notConsidered.length > 0 && (
        <Notice testId="warn-truncated">
          次數有限的券較多，只考慮其中 {MAX_LIMITED} 次，可能不是最便宜的買法；沒有全部考慮的券在下面的清單裡有標示。
        </Notice>
      )}
      {bundles.map((g) => (
        <Notice key={g.key} tone="info" testId="warn-bundle">
          {plannerNotice(
            g,
            g.works.length,
            titles(g.works.map((w) => w.snapshot)),
            g.works.filter((w) => byBundle.has(w.snapshot.id)).length,
          )}
        </Notice>
      ))}
    </>
  );
}

function Options({ settings, onChange }: { settings: Settings; onChange: (partial: Partial<Settings>) => void }) {
  return (
    <section className={`${CARD} mt-4 px-4 py-3`} aria-label="試算設定">
      <h2 className="mb-1 text-base font-semibold">試算設定</h2>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={settings.treatUnknownDiscountedAsUsable}
          data-testid="opt-unknown"
          onChange={(e) => onChange({ treatUnknownDiscountedAsUsable: e.target.checked })}
        />
        <span>券沒寫清楚能不能用在特價中的作品時，當成可以用</span>
      </label>
      <label className="mt-1 flex items-start gap-2">
        <input
          type="checkbox"
          checked={settings.usePointPaymentMethod}
          data-testid="opt-points"
          onChange={(e) => onChange({ usePointPaymentMethod: e.target.checked })}
        />
        <span>
          我用特定付款方式（みんなの銀行、viviONカード）
          <span className="block text-xs text-ink-muted">用券時只有這些付款方式有點數回饋。勾選後，省一樣多的買法會選點數較多的。</span>
        </span>
      </label>
    </section>
  );
}

const EXCLUDED_TEXT: Record<ExcludedReason, string> = {
  reserved: '留著不用，未列入',
  expired: '已過期，未列入',
  upcoming: '尚未開始，未列入',
  unusable: '不能試算',
  usedUp: '依推測已經用完，未列入',
};

const USELESS_TEXT: Record<PlanResult['useless'][number]['why'], string> = {
  noWork: '選的作品都不適用',
  threshold: '選的作品沒有達到使用門檻',
  tooSmall: '選的作品折扣不到 ¥1',
};

interface CouponsProps extends CouponData {
  plan: PlanState;
  hasWorks: boolean;
  reservedKeys: string[];
  onReserve: (key: string, reserved: boolean) => void;
}

/** 持有的券：每一張有沒有用到、沒列入的原因（§12.1），以及「留著不用」（F16）。 */
function Coupons({ coupons, sync, plan, hasWorks, reservedKeys, onReserve }: CouponsProps) {
  const sorted = useMemo(() => [...coupons].sort((a, b) => a.expiresAt.localeCompare(b.expiresAt)), [coupons]);
  const excluded = new Map(plan.excluded.map((e) => [e.coupon.key, e.reason]));
  const result = hasWorks ? plan.view?.result : undefined;
  const statusOf = (c: Coupon): { text: string; tone: string } | null => {
    const reason = excluded.get(c.key);
    if (reason !== undefined)
      return {
        text: reason === 'unusable' ? `${EXCLUDED_TEXT[reason]}：${c.unusableReason}` : EXCLUDED_TEXT[reason],
        tone: 'text-warn',
      };
    if (!result) return null;
    const used = result.orders.flatMap((o, i) => (o.couponKey === c.key ? [i + 1] : []));
    const dropped = result.notConsidered.includes(c.key);
    if (used.length > 0)
      return { text: `用在第 ${used.join('、')} 筆${dropped ? '（券較多，沒有考慮全部次數）' : ''}`, tone: 'font-bold text-good' };
    if (dropped) return { text: '次數有限的券較多，沒有考慮（或沒有考慮全部次數）', tone: 'text-warn' };
    const useless = result.useless.find((u) => u.key === c.key);
    if (useless) return { text: USELESS_TEXT[useless.why], tone: 'text-ink-muted' };
    return { text: '這次不用比較划算，或省一樣多', tone: 'text-ink-muted' };
  };
  return (
    <section className={`${CARD} mt-4 px-4 py-3`} aria-label="優惠券" data-testid="planner-coupons">
      <h2 className="mb-1 text-base font-semibold">優惠券</h2>
      <SyncStatus coupons={coupons} sync={sync} />
      {sorted.length > 0 && (
        <ul className="mt-2 divide-y divide-line border-t border-line">
          {sorted.map((c) => {
            const status = statusOf(c);
            const reserved = reservedKeys.includes(c.key);
            return (
              <li key={c.key} className="py-2.5" data-testid="planner-coupon" data-coupon-key={c.key}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 break-words">
                    <span className="mr-2 font-bold">{couponValueText(c)}</span>
                    {c.name}
                  </span>
                  <span className="shrink-0 text-xs text-ink-muted">{dateTime(c.expiresAt)} 到期</span>
                </div>
                <p className="mt-0.5 text-xs text-ink-muted">{couponConditionSummary(c)}</p>
                <div className="mt-0.5 flex items-baseline justify-between gap-3 text-xs">
                  <span className={status?.tone} data-testid="coupon-plan-status">
                    {status?.text}
                    {c.usage && excluded.get(c.key) === undefined && <span className="ml-2 font-normal text-warn">次數依推測計算</span>}
                  </span>
                  <label className="flex shrink-0 items-center gap-1">
                    <input type="checkbox" checked={reserved} data-testid="reserve" onChange={(e) => onReserve(c.key, e.target.checked)} />
                    留著不用
                  </label>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
