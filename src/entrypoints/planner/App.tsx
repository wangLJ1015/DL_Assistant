// F15、F16 購買試算（§12）：選作品 → 算出怎麼分單、每單用哪張券最便宜。只給建議，不操作 DLsite 的購物車。
import { useMemo, useState, type ReactNode } from 'react';
import { SyncStatus, useCoupons, type CouponData } from '../../components/CouponPanel';
import { NavLink } from '../../components/NavLink';
import { Money, RateNote } from '../../components/Money';
import { useClock } from '../../components/useClock';
import { WorkImage } from '../../components/WorkImage';
import { WorkLink } from '../../components/WorkLink';
import { COUPON_EXPIRING_WITHIN_MS } from '../../lib/coupons/expiring';
import { couponConditionSummary, couponPeriod } from '../../lib/coupons/status';
import { isoToMs, localDate, localMonthDayTime, msToIso } from '../../lib/dates';
import { reasonText, send } from '../../lib/ext-client';
import { isWorkId } from '../../lib/ids';
import type { ExtMessage } from '../../lib/messages';
import type { Coupon, PriceSnapshot, Settings } from '../../lib/models';
import { extPageUrl, openTab } from '../../lib/nav';
import { isOverCapNonDoujin } from '../../lib/coupons/eligibility';
import { couponValueText } from '../../lib/notify';
import type { ExcludedReason } from '../../lib/planner/candidates';
import { MAX_LIMITED, MAX_PLAN_WORKS, type PlanOrder, type PlanResult } from '../../lib/planner/optimize';
import { isOnSale } from '../../lib/rules';
import { RECHECK_COOLDOWN_MS } from '../../lib/storage';
import { usePlan, type PlanState, type PlanView } from './usePlan';
import { toWorkView, useLookups, usePlannerData, type PlannerData, type WorkView } from './usePlannerData';

const dateTime = (iso: string) => `${localDate(iso)} ${localMonthDayTime(iso).split(' ')[1]}`;
/** 距離上次同步超過這麼久就提示先同步（§12.1）。 */
const SYNC_STALE_MS = 24 * 3_600_000;
/** 查價超過這麼久就標示出來（例如暫停追蹤的作品）。 */
const PRICE_STALE_MS = 24 * 3_600_000;
const EXPIRING_SHOWN = 5;

const BUTTON = 'rounded border border-gray-300 px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-100 disabled:opacity-50';

function Notice({ tone = 'warn', testId, children }: { tone?: 'warn' | 'info'; testId?: string; children: ReactNode }) {
  const cls = tone === 'warn' ? 'bg-amber-100 text-amber-900' : 'bg-blue-50 text-blue-900';
  return (
    <p role="status" className={`mt-2 rounded px-3 py-2 text-sm ${cls}`} data-testid={testId}>
      {children}
    </p>
  );
}

/** 查價當時在特價、但特價已經截止：這個價格不能用來算（§5.5）。 */
const saleEnded = (s: PriceSnapshot, nowMs: number) =>
  s.isDiscount && !s.discountEndStale && s.discountEnd !== undefined && isoToMs(s.discountEnd) <= nowMs;

export function App() {
  const data = usePlannerData();
  const couponData = useCoupons();
  if (!data || !couponData)
    return (
      <main className="mx-auto max-w-5xl p-4 text-sm text-gray-900">
        <p className="text-gray-500">載入中…</p>
      </main>
    );
  return <Planner data={data} coupons={couponData.coupons} sync={couponData.sync} />;
}

function Planner({ data, coupons, sync }: { data: PlannerData } & CouponData) {
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [manual, setManual] = useState<readonly string[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** 按「重新查價」之後的說明；選的作品改變就清掉。 */
  const [notice, setNotice] = useState<string | null>(null);
  const { lookups, look, errorOf } = useLookups();
  const { settings } = data;

  const nowMs = useClock();
  const loading = (id: string) => lookups.get(id)?.loading === true;
  const viewOf = (id: string) => toWorkView(id, data, lookups.get(id)?.found);
  const views = selected.map(viewOf);
  const works = views.flatMap((v) => (v.snapshot?.available ? [v.snapshot] : []));

  const plan = usePlan({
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
    <main className="mx-auto max-w-5xl p-4 text-sm text-gray-900">
      <div className="mb-3 flex items-center justify-between">
        <h1 className="text-lg font-bold">DL_Assistant 購買試算</h1>
        <button type="button" className={BUTTON} onClick={() => void openTab(extPageUrl('dashboard'))}>
          開啟儀表板
        </button>
      </div>

      <ExpiringCoupons coupons={coupons} reservedKeys={settings.reservedCouponKeys} nowMs={nowMs} />

      {error && (
        <p role="alert" className="mt-2 rounded bg-amber-100 px-3 py-2 text-amber-900" data-testid="planner-error">
          {error}
        </p>
      )}

      <Picker
        data={data}
        selected={selected}
        manual={manual}
        titleOf={(id) => viewOf(id).title}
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
    <section className="rounded bg-amber-50 px-3 py-2 text-amber-900" aria-label="快到期的券" data-testid="planner-expiring">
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

interface PickerProps {
  data: PlannerData;
  selected: readonly string[];
  manual: readonly string[];
  titleOf: (id: string) => string;
  onAdd: (ids: readonly string[]) => void;
  onRemove: (id: string) => void;
  onManual: (id: string) => void;
}

/** F15：從購物車、追蹤清單或手動輸入編號選作品。 */
function Picker({ data, selected, manual, titleOf, onAdd, onRemove, onManual }: PickerProps) {
  const [input, setInput] = useState('');
  const [filter, setFilter] = useState('');
  const [inputError, setInputError] = useState(false);
  const cart = data.lastCart;
  const cartLeft = cart?.ids.filter((id) => !selected.includes(id)) ?? [];
  const tracked = useMemo(() => [...data.items.values()].sort((a, b) => b.addedAt.localeCompare(a.addedAt)), [data.items]);
  const query = filter.trim().toLowerCase();
  const shown = tracked.filter((i) => query === '' || i.id.toLowerCase().includes(query) || i.title.toLowerCase().includes(query));

  const choice = (id: string) => {
    const on = selected.includes(id);
    const snap = data.snapshots.get(id);
    return (
      <li key={id}>
        <label className="flex items-baseline gap-2 px-2 py-0.5 hover:bg-gray-50">
          <input
            type="checkbox"
            checked={on}
            disabled={!on && selected.length >= MAX_PLAN_WORKS}
            data-pick={id}
            onChange={() => (on ? onRemove(id) : onAdd([id]))}
          />
          <span className="min-w-0 flex-1 truncate">{titleOf(id)}</span>
          {snap && <span className="shrink-0 text-xs text-gray-500">{snap.available ? <Money yen={snap.price} /> : '目前查不到'}</span>}
        </label>
      </li>
    );
  };
  const submit = () => {
    const id = input.trim().toUpperCase();
    const ok = isWorkId(id);
    setInputError(!ok);
    if (!ok) return;
    setInput('');
    onManual(id);
  };
  const list = 'max-h-48 overflow-y-auto py-1';

  return (
    <section className="mt-3 rounded border border-gray-200" aria-label="選擇作品">
      <div className="flex items-baseline justify-between border-b border-gray-200 bg-gray-50 px-3 py-2">
        <h2 className="font-bold">選擇想買的作品</h2>
        <span className="text-xs text-gray-600" data-testid="picked-count">
          已選 {selected.length}／{MAX_PLAN_WORKS} 件
        </span>
      </div>
      <div className="grid gap-3 p-3 md:grid-cols-2">
        <div data-testid="pick-cart">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="font-medium">購物車</h3>
            {cartLeft.length > 0 && (
              <button
                type="button"
                className={BUTTON}
                disabled={selected.length >= MAX_PLAN_WORKS}
                data-testid="add-cart"
                onClick={() => onAdd(cartLeft)}
              >
                全部加入
              </button>
            )}
          </div>
          {cart && cart.ids.length > 0 ? (
            <>
              <p className="text-xs text-gray-500">
                {dateTime(cart.at)} 打開購物車頁時讀到的 {cart.ids.length} 件，之後的變動要再打開
                <NavLink name="cart" className="mx-1 text-blue-700 underline">
                  購物車頁
                </NavLink>
                才會更新
              </p>
              <ul className={list}>{cart.ids.map(choice)}</ul>
            </>
          ) : (
            <p className="text-xs text-gray-500">
              {cart ? '上次打開購物車頁時是空的。' : '還沒有讀到購物車。'}打開
              <NavLink name="cart" className="mx-1 text-blue-700 underline">
                DLsite 購物車頁
              </NavLink>
              後會自動讀取。
            </p>
          )}
        </div>
        <div data-testid="pick-tracked">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="shrink-0 font-medium">追蹤清單</h3>
            <input
              className="w-40 rounded border border-gray-300 px-2 py-0.5 text-xs"
              placeholder="用名稱或編號篩選"
              aria-label="篩選追蹤清單"
              value={filter}
              maxLength={100}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          {shown.length > 0 ? (
            <ul className={list}>{shown.map((i) => choice(i.id))}</ul>
          ) : (
            <p className="py-1 text-xs text-gray-500">{tracked.length === 0 ? '還沒有追蹤任何作品。' : '沒有符合的作品。'}</p>
          )}
        </div>
      </div>
      <div className="border-t border-gray-200 p-3" data-testid="pick-manual">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-medium">輸入編號</h3>
          <input
            className="w-40 rounded border border-gray-300 px-2 py-1 font-mono"
            placeholder="RJ01014447"
            aria-label="作品編號"
            value={input}
            maxLength={20}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit();
            }}
          />
          <button type="button" className={BUTTON} data-testid="add-manual" onClick={submit}>
            加入試算
          </button>
          <span className="text-xs text-gray-500">沒有追蹤的作品會查一次現價，不會加入追蹤</span>
        </div>
        {inputError && (
          <p role="alert" className="mt-1 text-red-600">
            請輸入作品編號，例如 RJ01014447
          </p>
        )}
        {manual.length > 0 && <ul className={list}>{manual.map(choice)}</ul>}
      </div>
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
  if (views.length === 0) return <p className="mt-3 text-gray-500">選好作品後，會自動算出最便宜的分單與用券方式。</p>;
  return (
    <section className="mt-4" aria-label="要試算的作品" data-testid="selected-works">
      <div className="mb-1 flex items-center justify-between">
        <h2 className="font-bold">要試算的作品</h2>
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
      <ul className="divide-y divide-gray-100 rounded border border-gray-200">
        {views.map((v) => (
          <li key={v.id} className="flex gap-3 p-2" data-work-id={v.id}>
            <WorkImage url={v.imageUrl} className="h-12 w-16 shrink-0 rounded object-cover" />
            <div className="min-w-0 flex-1">
              <WorkLink site={v.site} id={v.id} className="line-clamp-1 text-blue-700 hover:underline">
                {v.title}
              </WorkLink>
              <PriceLine view={v} nowMs={nowMs} loading={loading(v.id)} error={errorOf(v.id, v.snapshot)} />
              {v.suggestWait && (
                <p className="mt-0.5 text-xs text-amber-800" data-testid="wait-suggest">
                  建議等特價：現價比史低高，而且這件作品一年有很多天在打折。
                  <button type="button" className="ml-1 text-blue-700 underline" data-testid="exclude-work" onClick={() => onRemove(v.id)}>
                    排除這件再算一次
                  </button>
                </p>
              )}
            </div>
            <button
              type="button"
              className="shrink-0 self-start text-xs text-gray-500 hover:text-red-600"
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
      <p className="text-xs text-gray-500" data-testid="work-price">
        {loading ? '查價中…' : <span className="text-red-600">{error ?? '還沒有價格'}，沒有算進去</span>}
      </p>
    );
  if (!s.available)
    return (
      <p className="text-xs text-red-600" data-testid="work-price">
        目前查不到這件作品（可能已下架），沒有算進去
      </p>
    );
  const onSale = isOnSale(s, nowMs);
  const { best, dlwatcher, own } = view.lowest;
  const stale = nowMs - isoToMs(s.checkedAt) > PRICE_STALE_MS;
  // 只有自己的紀錄時不說「就是史低」，沒有別的價格可以比時也不說最低（v0.31，和儀表板同一個判斷）
  const atLowest = dlwatcher ? '現價就是史低' : view.comparable ? '現價是追蹤以來最低' : '還沒有別的價格可以比';
  return (
    <p className="text-xs text-gray-600" data-testid="work-price">
      <Money yen={s.price} className={`text-sm font-bold ${onSale ? 'text-red-600' : 'text-gray-900'}`} />
      {onSale && (
        <span className="ml-1 text-gray-500">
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
            {s.price > best.price ? (
              <>
                ，現價高 <Money yen={s.price - best.price} />
              </>
            ) : (
              `，${atLowest}`
            )}
          </>
        )}
        {dlwatcher?.divergent && '，DLWatcher 資料與自己的紀錄差異很大'}
      </span>
      {loading && <span className="ml-3">查價中…</span>}
      {error && !loading && (
        <span className="ml-3 text-red-600" data-testid="price-error">
          {error}
        </span>
      )}
      {saleEnded(s, nowMs) ? (
        <span className="ml-3 text-amber-800" data-testid="sale-ended">
          特價已截止，這個價格可能不對，{view.paused ? '暫停追蹤中不會查價，請先恢復追蹤' : '請重新查價'}
        </span>
      ) : null}
      <span className={`ml-3 ${stale ? 'text-amber-800' : 'text-gray-400'}`} data-testid="checked-at">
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
}

function Result({ plan, waiting, left, viewOf, coupons, settings, lastSuccessAt, nowMs }: ResultProps) {
  const { view, computing, failed } = plan;
  if (failed) return <Notice>試算失敗，請重新整理這個頁面再試。</Notice>;
  if (!view || view.request.works.length === 0) return <p className="mt-4 text-gray-500">計算中…</p>;
  const syncStale = lastSuccessAt === undefined || nowMs - isoToMs(lastSuccessAt) > SYNC_STALE_MS;
  return (
    <section className="mt-4" aria-label="試算結果" aria-busy={computing} data-testid="plan-result">
      <div className="flex items-baseline justify-between">
        <h2 className="font-bold">試算結果{computing && <span className="ml-2 font-normal text-gray-500">重新計算中…</span>}</h2>
        <span className="text-xs text-gray-600" data-testid="coupon-basis">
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
        <Warnings view={view} viewOf={viewOf} coupons={coupons} unknownDiscounted={plan.unknownDiscounted} settings={settings} />
      </div>
      <p className="mt-2 text-xs text-gray-500">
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
  const { single } = result;
  const rows: { id: string; name: ReactNode; off: number; points: number }[] = [
    { id: 'none', name: '全部一起買，不用券', off: 0, points: result.basePoints },
    {
      id: 'single',
      name: single
        ? `全部一起買，只用效果最好的一張券（${couponLabel(coupons.find((c) => c.key === single.couponKey))}）`
        : '全部一起買，只用一張券（沒有用得到的券）',
      off: single?.discount ?? 0,
      points: single?.points ?? result.basePoints,
    },
    {
      id: 'best',
      name: result.discount === 0 ? '最佳方案：不用券，一次結帳' : `最佳方案：分 ${result.orders.length} 筆結帳`,
      off: result.discount,
      points: result.points,
    },
  ];
  return (
    <table className="mt-2 w-full border-collapse rounded border border-gray-200 text-left" data-testid="comparison">
      <thead className="bg-gray-50 text-xs text-gray-600">
        <tr>
          <th className="p-2 font-medium">買法</th>
          <th className="p-2 text-right font-medium">折扣</th>
          <th className="p-2 text-right font-medium">實付</th>
          {request.usePoints && <th className="p-2 text-right font-medium">可得點數</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className={`border-t border-gray-100 ${r.id === 'best' ? 'bg-green-50 font-bold' : ''}`} data-plan={r.id}>
            <td className="p-2 break-words">{r.name}</td>
            <td className="p-2 text-right">{r.off > 0 ? <Money yen={r.off} sign="−" /> : '—'}</td>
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
  return (
    <li className="rounded border border-gray-200" data-testid="order" data-coupon={o.couponKey ?? ''}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-gray-100 bg-gray-50 px-3 py-1.5">
        <span className="min-w-0 break-words">
          <span className="mr-2 font-bold">第 {no} 筆</span>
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
              <span className="mr-2 font-mono text-gray-500">{id}</span>
              {titleOf(id)}
            </span>
            <span className="shrink-0 text-gray-600">
              {o.couponKey !== null && !o.discountedIds.includes(id) && <span className="mr-2 text-gray-400">這張券不適用，一起結帳</span>}
              <Money yen={priceOf(id)} />
            </span>
          </li>
        ))}
      </ul>
      {coupon?.usage && <p className="px-3 pb-1.5 text-xs text-amber-800">這張券還能用幾次是依推測計算，結帳前請先確認。</p>}
    </li>
  );
}

function Warnings({
  view,
  viewOf,
  coupons,
  unknownDiscounted,
  settings,
}: {
  view: PlanView;
  viewOf: (id: string) => WorkView;
  coupons: Coupon[];
  unknownDiscounted: Coupon[];
  settings: Settings;
}) {
  const { request, result } = view;
  const ended = request.works.filter((s) => saleEnded(s, request.nowMs));
  const bundles = request.works.filter((s) => s.bulkbuyKey !== undefined);
  const titles = (list: PriceSnapshot[]) => list.map((s) => viewOf(s.id).title).join('、');
  const names = unknownDiscounted.map((c) => c.name).join('、');
  // §10.2 p：單價超過上限的非同人作品照樣算折扣，還沒有和 DLsite 比對過
  const overCap = result.orders.flatMap((o) => {
    const c = coupons.find((x) => x.key === o.couponKey);
    return c ? request.works.filter((s) => o.discountedIds.includes(s.id) && isOverCapNonDoujin(c, s)) : [];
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
          定額的一次性券較多，只考慮其中 {MAX_LIMITED} 次，可能不是最便宜的買法；沒有全部考慮的券在下面的清單裡有標示。
        </Notice>
      )}
      {bundles.length > 0 && (
        <Notice tone="info" testId="warn-bundle">
          這幾件有組合折扣（まとめ買い）活動，試算沒有算進去，一起買可能更便宜：{titles(bundles)}
        </Notice>
      )}
    </>
  );
}

function Options({ settings, onChange }: { settings: Settings; onChange: (partial: Partial<Settings>) => void }) {
  return (
    <section className="mt-4 rounded border border-gray-200 p-3" aria-label="試算設定">
      <h2 className="mb-1 font-bold">試算設定</h2>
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
          <span className="block text-xs text-gray-500">用券時只有這些付款方式有點數回饋。勾選後，省一樣多的買法會選點數較多的。</span>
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
        tone: 'text-amber-800',
      };
    if (!result) return null;
    const used = result.orders.flatMap((o, i) => (o.couponKey === c.key ? [i + 1] : []));
    const dropped = result.notConsidered.includes(c.key);
    if (used.length > 0)
      return { text: `用在第 ${used.join('、')} 筆${dropped ? '（券較多，沒有考慮全部次數）' : ''}`, tone: 'font-bold text-green-800' };
    if (dropped) return { text: '一次性券較多，沒有考慮（或沒有考慮全部次數）', tone: 'text-amber-800' };
    const useless = result.useless.find((u) => u.key === c.key);
    if (useless) return { text: USELESS_TEXT[useless.why], tone: 'text-gray-500' };
    return { text: '這次不用比較划算，或省一樣多', tone: 'text-gray-500' };
  };
  return (
    <section className="mt-4" aria-label="優惠券" data-testid="planner-coupons">
      <h2 className="mb-1 font-bold">優惠券</h2>
      <SyncStatus coupons={coupons} sync={sync} />
      {sorted.length > 0 && (
        <ul className="mt-2 divide-y divide-gray-100 rounded border border-gray-200">
          {sorted.map((c) => {
            const status = statusOf(c);
            const reserved = reservedKeys.includes(c.key);
            return (
              <li key={c.key} className="p-2" data-testid="planner-coupon" data-coupon-key={c.key}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 break-words">
                    <span className="mr-2 font-bold">{couponValueText(c)}</span>
                    {c.name}
                  </span>
                  <span className="shrink-0 text-xs text-gray-500">{dateTime(c.expiresAt)} 到期</span>
                </div>
                <p className="mt-0.5 text-xs text-gray-500">{couponConditionSummary(c)}</p>
                <div className="mt-0.5 flex items-baseline justify-between gap-3 text-xs">
                  <span className={status?.tone} data-testid="coupon-plan-status">
                    {status?.text}
                    {c.usage && excluded.get(c.key) === undefined && (
                      <span className="ml-2 font-normal text-amber-800">次數依推測計算</span>
                    )}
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
