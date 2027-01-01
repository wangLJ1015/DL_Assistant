// §2 F17 設定頁。直接讀 storage（§4.2），寫入一律送 setSettings 給 background。改了就儲存，沒有「儲存」按鈕。
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { browser } from 'wxt/browser';
import { BadgeToggle, DlwatcherPausedNotice, DlwatcherToggle, SettingToggle } from '../../components/SettingToggle';
import { ThemeSwitch } from '../../components/Theme';
import { BUTTON, CARD, FIELD } from '../../components/ui';
import { reasonText, send, SETTINGS_TIMEOUT_MS } from '../../lib/ext-client';
import { dlwatcherPausedSince } from '../../lib/history';
import type { ExtMessage } from '../../lib/messages';
import type { Settings } from '../../lib/models';
import { extPageUrl, goToPage } from '../../lib/nav';
import { readSettings, STORAGE_KEYS } from '../../lib/storage';

type RuleName = keyof Settings['rules'];

const RULES: readonly { rule: RuleName; label: string; hint: string }[] = [
  { rule: 'sale', label: '特價', hint: '追蹤的作品開始打折時。' },
  { rule: 'lowest', label: '史低', hint: '打折後的價格不高於之前的史低時。' },
  { rule: 'target', label: '低於目標價', hint: '現價降到你設定的目標價以下（含）時。目標價在儀表板設定。' },
  { rule: 'ending', label: '即將截止', hint: '特價 24 小時內截止時。' },
  { rule: 'couponExpiring', label: '優惠券即將到期', hint: '7 天內到期、而且追蹤的作品可能用得到的優惠券。' },
];

const INTERVALS = [1, 2, 3, 4, 6, 8, 12, 24];

/** 逾時的那則之後還是可能生效，不能說成沒有儲存。 */
const errorText = (reason: string) => (reason === 'timeout' ? `${reasonText(reason)}。` : `沒有儲存：${reasonText(reason)}`);

function useSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const seq = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  /** 還沒寫完的修改數。不是 0 時不重讀：讀到的會少掉還在排隊的修改，畫面會閃回舊的值。 */
  const pending = useRef(0);

  /** 不會 reject：讀取失敗要顯示出來，也不能讓 queue 停住（M10 審查：停住之後的修改都不會存，畫面卻顯示已改）。 */
  const load = useCallback(async () => {
    const mine = ++seq.current;
    const s = await readSettings().catch((e: unknown) => {
      console.warn('[DL_Assistant] 讀不到設定', e);
      return null;
    });
    if (mine !== seq.current) return;
    setReadFailed(s === null);
    if (s) setSettings(s);
  }, []);

  useEffect(() => {
    void load();
    // popup、試算頁或 background（自動暫停 DLWatcher）改了設定時跟著更新
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && STORAGE_KEYS.settings in changes && pending.current === 0) void load();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  }, [load]);

  /** 依序送出，都做完再重讀：失敗時畫面就恢復成實際存著的值。 */
  const submit = useCallback(
    (msg: ExtMessage) => {
      if (pending.current++ === 0) setError(null);
      // 還在路上的讀取結果作廢，不能蓋掉剛改的值
      seq.current++;
      queue.current = queue.current.then(async () => {
        const r = await send(msg, SETTINGS_TIMEOUT_MS);
        if (!r.ok) setError(errorText(r.reason));
        if (--pending.current === 0) await load();
      });
    },
    [load],
  );

  const change = useCallback(
    (partial: Partial<Settings>) => {
      setSettings((s) => s && { ...s, ...partial });
      submit({ type: 'setSettings', partial });
    },
    [submit],
  );
  const changeRule = useCallback(
    (rule: RuleName, on: boolean) => {
      setSettings((s) => s && { ...s, rules: { ...s.rules, [rule]: on } });
      submit({ type: 'setSettings', partial: { rules: { [rule]: on } } });
    },
    [submit],
  );
  const resume = useCallback(() => submit({ type: 'resumeDlwatcher' }), [submit]);

  return { settings, error, setError, readFailed, change, changeRule, resume };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={`${CARD} mb-4 px-4 py-3`} aria-label={title}>
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

const PAGE = 'mx-auto max-w-2xl px-4 py-6 text-sm text-ink';
const ALERT = 'rounded-xl bg-warn-soft px-4 py-2.5 text-warn';

export function App() {
  const { settings, error, setError, readFailed, change, changeRule, resume } = useSettings();
  if (!settings)
    return (
      <main className={PAGE}>
        {readFailed ? (
          <p role="alert" className={ALERT} data-testid="settings-error">
            讀不到設定，請重新整理這個頁面。
          </p>
        ) : (
          <p className="text-ink-muted">載入中…</p>
        )}
      </main>
    );
  const pausedSince = dlwatcherPausedSince(settings);
  const hours = settings.checkIntervalHours;
  const options = INTERVALS.includes(hours) ? INTERVALS : [...INTERVALS, hours].sort((a, b) => a - b);
  return (
    <main className={PAGE}>
      <header className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h1 className="text-xl font-semibold tracking-tight">DL_Assistant 設定</h1>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <ThemeSwitch onError={(reason) => setError(errorText(reason))} />
          <button type="button" className={BUTTON} onClick={() => goToPage(extPageUrl('dashboard'))}>
            開啟儀表板
          </button>
        </div>
      </header>
      <p className="mb-3 text-xs text-ink-muted">改了就會儲存。</p>
      {/* 固定在畫面上方：在頁面下面改設定時也看得到為什麼開關彈回去 */}
      {(error || readFailed) && (
        <div role="alert" className={`sticky top-2 z-10 mb-3 space-y-1 shadow ${ALERT}`} data-testid="settings-error">
          {error && <p>{error}</p>}
          {readFailed && <p>讀不到目前的設定，下面顯示的可能不是實際存著的，請重新整理這個頁面。</p>}
        </div>
      )}

      <Section title="查價">
        <label className="mt-2 flex items-center gap-2">
          查價週期
          <select
            className={`${FIELD} px-2 py-1.5`}
            data-testid="check-interval"
            value={hours}
            onChange={(e) => change({ checkIntervalHours: Number(e.target.value) })}
          >
            {options.map((h) => (
              <option key={h} value={h}>
                每 {h} 小時
              </option>
            ))}
          </select>
        </label>
        <p className="mt-1 text-xs text-ink-muted">
          只有 Chrome 開著時才會查價。改了之後重新計時；如果距離上次查價已經超過新的週期，很快就會先查一次。週期越短，對 DLsite
          的請求越多；DLWatcher 的資料不受影響，每件作品一天最多更新一次。
        </p>
      </Section>

      <Section title="通知">
        {RULES.map(({ rule, label, hint }) => (
          <SettingToggle
            key={rule}
            testId={`rule-${rule}`}
            label={label}
            hint={hint}
            checked={settings.rules[rule]}
            onChange={(on) => changeRule(rule, on)}
          />
        ))}
        <p className="mt-2 text-xs text-ink-muted">
          重新開啟後，已經符合條件的不會補發，下一次符合時才通知。DLWatcher 被自動暫停時的通知不能關閉。
        </p>
        <div className="mt-3 border-t border-line pt-1">
          <SettingToggle
            testId="hide-titles"
            label="通知不顯示作品名稱"
            hint="只顯示「1 個追蹤作品正在特價」這類摘要，優惠券的名稱也不顯示。Windows 的鎖定畫面與通知中心可能會顯示通知內容。只影響之後的通知，「最近的通知」裡已經有的不會改。"
            checked={settings.hideTitlesInNotifications}
            onChange={(hideTitlesInNotifications) => change({ hideTitlesInNotifications })}
          />
        </div>
        <p className="mt-3 text-xs text-ink-muted">如果收不到通知，請確認 Windows 設定 → 系統 → 通知裡的 Google Chrome 已開啟。</p>
      </Section>

      <Section title="史低與徽章">
        {pausedSince && <DlwatcherPausedNotice since={pausedSince} onResume={resume} />}
        <DlwatcherToggle settings={settings} onChange={change} />
        <BadgeToggle settings={settings} onChange={change} />
      </Section>

      <Section title="購買試算">
        <p className="mt-2">
          試算用的設定（付款方式、沒寫清楚的券）在試算頁。
          <button type="button" className={`ml-2 ${BUTTON}`} onClick={() => goToPage(extPageUrl('planner'))}>
            開啟購買試算
          </button>
        </p>
      </Section>

      <Section title="隱私">
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-ink-soft" data-testid="privacy">
          <li>追蹤清單、查價紀錄、優惠券與設定都只存在這台電腦的 Chrome 裡。優惠券不會送給 DLWatcher，也不會匯出。</li>
          <li>
            DLsite 每次查價會收到要查的作品編號：追蹤清單，以及你按「查史低」或在購買試算加入的作品。查價不帶登入資訊，但 IP 和你瀏覽 DLsite
            時相同，也可能從請求認出這是本擴充功能。追蹤的作品有合購活動時，會再用其中一件的編號讀一次活動內容，同一個活動在結束前只讀一次（讀取失敗、活動還沒開始，或以前存的內容缺少活動名稱時會再讀）；結束之後，如果
            DLsite 還把作品列在同一個活動，隔 23 小時以上會再讀一次。這些請求一樣不帶登入資訊。
          </li>
          <li>
            送給 DLWatcher
            的只有作品編號，而且只在這三種情況：作品在追蹤清單裡、你按了「查史低」、在購買試算加入還沒有價格的作品。對方會知道你的
            IP、查詢的作品編號與時間，也可能認出這是本擴充功能；網域日後換了持有者，新的持有者也會知道。不想送出的話，可以關閉上面的
            DLWatcher。
          </li>
          <li>DLsite 頁面上的廣告與分析腳本可能偵測到你安裝了本擴充功能，因為徽章的外框在頁面裡。關閉徽章可以減少這類資訊。</li>
          <li>
            只是瀏覽作品頁，不會去查那件作品。按「加入購物車」或打開購物車頁時，新加入追蹤的作品會查價；到了該定時查價的時間，也可能剛好在你開啟
            DLsite 頁面時查追蹤清單。
          </li>
          <li>
            開啟 DLsite 頁面時，可能用你已登入的狀態同步優惠券：成功後 6 小時內、失敗、未登入或沒有收到結果後 1
            小時內不會自動再同步（你按「立即同步」時除外）。擴充功能不讀取、也不保存 cookie 與密碼。
          </li>
        </ul>
      </Section>
    </main>
  );
}
