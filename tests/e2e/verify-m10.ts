// M10 設定頁的 Chrome 實機驗證（§2 F17、§3.3、security.md §7.1）。
//
//   pnpm build && pnpm verify:m10
//
// 不連網：DLsite 頁面、商品 API、DLWatcher 都由 CDP 回應假資料，其他對外請求擋下並算成失敗。
// 第 1～8 節沒有追蹤作品，不應該有任何對外請求；第 9 節才放一件追蹤作品，核對畫面上寫的查價時機。
// 環境變數：CHROME_PATH、HEADLESS=0（同 verify-m1.ts）；M10_SCREENSHOT=<資料夾> 另存畫面。
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { attachServiceWorker, Cdp, closeChrome, evaluate, poll, sleep, watchdog } from './cdp.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const EXT_DIR = join(ROOT, '.output/chrome-mv3');
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = process.env.M10_SCREENSHOT;

const PRODUCT = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/product-info-RJ01014447-RJ99999999.json'), 'utf8')) as Record<
  string,
  Record<string, unknown>
>;
// 沒有合購活動：fixture 裡的代號會多觸發一次作品資料 API（verify-m13.ts 驗證）
Object.assign(PRODUCT.RJ01014447 as object, { bulkbuy_key: null });
// fixture 的截止日已經過了：拿掉，查價結果才不會每次重查
PRODUCT.RJ01014447!.discount_end_date = null;
const DLW = readFileSync(join(ROOT, 'tests/fixtures/dlwatcher-RJ01014447.json'), 'utf8');
const HOUR = 3_600_000;

const results: { name: string; ok: boolean }[] = [];
function record(name: string, ok: boolean, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const note = (name: string, detail: string) => console.log(`ℹ ${name} — ${detail}`);

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'dl-assistant-verify-m10-'));
  const args = [
    `--user-data-dir=${profile}`,
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-component-update',
    '--disable-background-networking',
    '--disable-features=MediaRouter,OptimizationHints',
    'about:blank',
  ];
  if (process.env.HEADLESS !== '0') args.unshift('--headless=new');
  const child = spawn(CHROME, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stdio[2]!.on('data', (d: Buffer) => {
    stderr += d.toString();
  });
  const cdp = new Cdp(child.stdio[3] as Writable, child.stdio[4] as Readable);
  const disarm = watchdog('verify-m10', 3 * 60_000, () => [child]);
  const otherRequests: string[] = [];
  const apiRequests: string[] = [];
  const pageErrors: string[] = [];
  const cspViolations: string[] = [];

  try {
    note('Chrome', String((await cdp.send('Browser.getVersion')).product));
    const EXT = `chrome-extension://${String((await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR })).id)}`;

    cdp.on((e) => {
      if (e.method === 'Runtime.exceptionThrown') {
        const d = (e.params.exceptionDetails ?? {}) as { text?: string; exception?: { description?: string } };
        pageErrors.push(d.exception?.description ?? d.text ?? 'exception');
      }
      if (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
        pageErrors.push(JSON.stringify(e.params.args).slice(0, 300));
      // CSP 違規不是例外、也不是 console.error，只出現在 Log（M9 審查）
      const entry = e.method === 'Log.entryAdded' ? (e.params.entry as { source: string; text: string }) : undefined;
      if (entry?.source === 'security') cspViolations.push(entry.text);
      if (e.method !== 'Fetch.requestPaused') return;
      const { url } = e.params.request as { url: string };
      const u = new URL(url);
      const reply = (method: string, params: Record<string, unknown>) =>
        void cdp.send(method, { requestId: e.params.requestId, ...params }, e.sessionId).catch(() => undefined);
      const fulfill = (type: string, body: string) =>
        reply('Fetch.fulfillRequest', {
          responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: type }],
          body: Buffer.from(body).toString('base64'),
        });
      if (u.protocol === 'chrome-extension:') return reply('Fetch.continueRequest', {});
      if (u.host === 'www.dlsite.com' && u.pathname === '/maniax/product/info/ajax') {
        const ids = (u.searchParams.get('product_id') ?? '').split(',');
        apiRequests.push(`dlsite ${ids.join()}`);
        return fulfill('application/json', JSON.stringify(Object.fromEntries(ids.map((id) => [id, PRODUCT.RJ01014447]))));
      }
      const work = /^\/product\/([A-Z]{2}\d+)\.json$/.exec(u.pathname)?.[1];
      if (u.host === 'dlwatcher.com' && work) {
        apiRequests.push(`dlwatcher ${work}`);
        return fulfill('application/json', DLW.replace('"productId": "RJ01014447"', `"productId": "${work}"`));
      }
      if (url === 'https://www.dlsite.com/home/') return fulfill('text/html; charset=utf-8', '<!doctype html><title>fake</title><p>fake');
      // 假頁面的 favicon 是 Chrome 自己要的，和擴充功能無關
      if (url === 'https://www.dlsite.com/favicon.ico') return reply('Fetch.fulfillRequest', { responseCode: 404 });
      if (u.host === 'img.dlsite.jp') return fulfill('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"/>');
      otherRequests.push(url);
      reply('Fetch.failRequest', { errorReason: 'BlockedByClient' });
    });
    const intercept = (sessionId?: string) => cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
    cdp.on((e) => {
      if (e.method !== 'Target.targetCreated') return;
      const info = e.params.targetInfo as { targetId: string; type: string; url: string };
      if (info.type !== 'service_worker' || info.url !== `${EXT}/background.js`) return;
      void cdp
        .send('Target.attachToTarget', { targetId: info.targetId, flatten: true })
        .then(({ sessionId }) => intercept(String(sessionId)))
        .catch(() => undefined);
    });
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    await attachServiceWorker(cdp, EXT, { onAttach: intercept });

    const openTab = async (url: string, onTarget?: (targetId: string) => void) => {
      const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
      onTarget?.(targetId);
      const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
      await intercept(sessionId);
      await cdp.send('Runtime.enable', {}, sessionId);
      await cdp.send('Log.enable', {}, sessionId);
      await cdp.send('Page.navigate', { url }, sessionId);
      return sessionId;
    };
    const until = (sid: string, expr: string, what: string, ms = 15_000) =>
      poll(async () => ((await evaluate(cdp, sid, `!!(${expr})`)) ? true : undefined), ms, what).then(
        () => true,
        (e: unknown) => {
          note('等不到', String(e));
          return false;
        },
      );

    const text = (sid: string, sel: string) =>
      evaluate(cdp, sid, `document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`) as Promise<string>;
    const click = (sid: string, sel: string) => evaluate(cdp, sid, `document.querySelector(${JSON.stringify(sel)}).click()`);
    const shoot = async (sid: string, name: string) => {
      if (!SHOTS) return;
      mkdirSync(SHOTS, { recursive: true });
      const { data } = (await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sid)) as { data: string };
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
    };

    // ---- 1. 從 popup、儀表板、Chrome 的「擴充功能選項」開啟 ----
    const popup = await openTab(`${EXT}/popup.html`);
    await until(popup, `document.querySelector('details summary')?.textContent === '常用設定'`, 'popup');
    const dash = await openTab(`${EXT}/dashboard.html`);
    await until(dash, `document.querySelector('[data-testid="export"]')`, 'dashboard');
    /** 做某件事之後新開的設定頁網址；看完就關掉。 */
    const opens = async (act: () => Promise<unknown>) => {
      await act();
      const t = await poll(
        async () =>
          ((await cdp.send('Target.getTargets')) as { targetInfos: { targetId: string; url: string }[] }).targetInfos.find((i) =>
            i.url.startsWith(`${EXT}/options.html`),
          ),
        10_000,
        'options page',
      ).catch(() => undefined);
      if (!t) return '沒有開啟';
      await cdp.send('Target.closeTarget', { targetId: t.targetId });
      await poll(
        async () =>
          ((await cdp.send('Target.getTargets')) as { targetInfos: { targetId: string }[] }).targetInfos.some(
            (i) => i.targetId === t.targetId,
          )
            ? undefined
            : true,
        5000,
        'options page closed',
      );
      return t.url;
    };
    const clickSettings = (sid: string) =>
      evaluate(cdp, sid, `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '設定').click()`);
    const openedFrom = [
      await opens(() => clickSettings(popup)),
      await opens(() => evaluate(cdp, popup, 'chrome.runtime.openOptionsPage().then(() => true)')),
    ];
    record(
      'popup 的「設定」按鈕與 openOptionsPage() 都開得到設定頁（F17；沒有測 chrome://extensions 裡的按鈕）',
      openedFrom.every((u) => u === `${EXT}/options.html`),
      openedFrom.join(' | '),
    );

    // 儀表板 → 設定 → 儀表板：都在同一個分頁（v0.40）
    const pages = async () =>
      ((await cdp.send('Target.getTargets')) as { targetInfos: { type: string }[] }).targetInfos.filter((i) => i.type === 'page').length;
    const pagesBefore = await pages();
    await clickSettings(dash);
    const toOptions = await until(
      dash,
      `location.pathname === '/options.html' && document.querySelector('[data-testid="check-interval"]')`,
      'dashboard → settings',
    );
    await evaluate(cdp, dash, `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '開啟儀表板').click()`);
    const toDash = await until(
      dash,
      `location.pathname === '/dashboard.html' && document.querySelector('[data-testid="export"]')`,
      'settings → dashboard',
    );
    const pagesAfter = await pages();
    record(
      '儀表板與設定頁互相切換都在同一個分頁，沒有開新分頁（§2 F17）',
      toOptions && toDash && pagesAfter === pagesBefore,
      `分頁 ${pagesBefore} → ${pagesAfter}`,
    );

    // ---- 2. 預設值與說明 ----
    const options = await openTab(`${EXT}/options.html`);
    await until(options, `document.querySelector('[data-testid="check-interval"]')`, 'settings');
    interface Shown {
      interval: string;
      on: string[];
    }
    const shown = () =>
      evaluate(
        cdp,
        options,
        `({ interval: document.querySelector('[data-testid="check-interval"]').value, on: [...document.querySelectorAll('input[type="checkbox"]:checked')].map((e) => e.dataset.testid) })`,
      ) as Promise<Shown>;
    interface Stored {
      checkIntervalHours: number;
      hideTitlesInNotifications: boolean;
      dlwatcherEnabled: boolean;
      showBadge: boolean;
      rules: Record<string, boolean>;
      dlwatcherAutoPausedAt?: string;
    }
    const stored = () =>
      evaluate(cdp, popup, `chrome.storage.local.get('settings').then((r) => r.settings ?? null)`) as Promise<Stored | null>;
    const settled = (what: string, ok: (s: Stored) => boolean) =>
      poll(
        async () => {
          const s = await stored();
          return s && ok(s) ? s : undefined;
        },
        5000,
        what,
      ).catch(() => undefined);
    const RULE_IDS = ['rule-sale', 'rule-lowest', 'rule-target', 'rule-ending', 'rule-couponExpiring'];
    const initial = await shown();
    record(
      '預設值：每 6 小時、五種通知都開、顯示作品名稱、DLWatcher 與徽章開著（§5.3）',
      initial.interval === '6' && initial.on.join() === [...RULE_IDS, 'dlwatcher-enabled', 'show-badge'].join(),
      `${initial.interval}：${initial.on.join()}`,
    );
    const page = await text(options, 'main');
    const privacy = await text(options, '[data-testid="privacy"]');
    record(
      '隱私、Windows 通知、「不補發」的說明都在畫面上（只比對關鍵字，內容對不對看第 9 節與審查；§3.3、§6.2）',
      [
        '優惠券不會送給 DLWatcher',
        '在購買試算加入還沒有價格的作品',
        '打開購物車頁',
        '該定時查價的時間',
        '立即同步',
        '新的持有者',
        'IP 和你瀏覽',
        '廣告與分析腳本',
        '同步優惠券',
      ].every((t) => privacy.includes(t)) &&
        ['Windows 設定 → 系統 → 通知', '鎖定畫面與通知中心', '不會補發'].every((t) => page.includes(t)),
    );
    await cdp.send('Page.bringToFront', {}, options);
    await shoot(options, 'options');

    // ---- 3. 查價週期 ----
    const alarmPeriod = () =>
      evaluate(cdp, popup, `chrome.alarms.get('check').then((a) => a?.periodInMinutes ?? null)`) as Promise<number | null>;
    const alarmInMinutes = () =>
      evaluate(cdp, popup, `chrome.alarms.get('check').then((a) => (a.scheduledTime - Date.now()) / 60000)`) as Promise<number>;
    const setInterval = (h: number) =>
      evaluate(
        cdp,
        options,
        `(() => { const s = document.querySelector('[data-testid="check-interval"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '${h}'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
      );
    const before = await alarmPeriod();
    await setInterval(2);
    await settled('interval saved', (s) => s.checkIntervalHours === 2);
    const after = await poll(async () => ((await alarmPeriod()) === 120 ? 120 : undefined), 5000, 'alarm').catch(alarmPeriod);
    const next = await alarmInMinutes();
    record(
      '改查價週期：馬上儲存，alarm 的間隔與下一次的時間都跟著改（F4；已經超過新週期時的情況見第 9 節）',
      before === 360 && after === 120 && next > 119 && next <= 120,
      `${before} → ${after} 分鐘，下一次在 ${next.toFixed(1)} 分鐘後`,
    );

    // ---- 4. 連續改好幾項，不會互相蓋掉 ----
    // popup 改「即將截止」的同時，這一頁還不知道就接著改別的（兩個指令一起送出，不等回覆）
    const fromPopup = evaluate(
      cdp,
      popup,
      `chrome.runtime.sendMessage({ type: 'setSettings', partial: { rules: { ending: false } } }).then(() => true)`,
    );
    await evaluate(
      cdp,
      options,
      `for (const t of ['rule-sale', 'rule-couponExpiring', 'hide-titles', 'show-badge']) document.querySelector('[data-testid="' + t + '"]').click()`,
    );
    await fromPopup;
    const many = await settled('five changes', (s) => !s.showBadge);
    await sleep(300);
    const manyShown = await shown();
    record(
      '同一瞬間連續改 4 項、別的頁面也改 1 項：全部存下來，畫面和實際存的一致（§3.2.4）',
      many !== undefined &&
        Object.keys(many.rules)
          .filter((r) => many.rules[r])
          .sort()
          .join() === 'lowest,target' &&
        many.hideTitlesInNotifications &&
        many.checkIntervalHours === 2 &&
        manyShown.on.join() === 'rule-lowest,rule-target,hide-titles,dlwatcher-enabled',
      `${JSON.stringify(many?.rules)}；畫面 ${manyShown.on.join()}`,
    );

    // ---- 5. 鍵盤：切換之後焦點還在 ----
    await cdp.send('Page.bringToFront', {}, options);
    await evaluate(cdp, options, `document.querySelector('[data-testid="rule-sale"]').focus()`);
    for (const type of ['keyDown', 'keyUp'])
      await cdp.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' }, options);
    const byKey = await settled('toggled by keyboard', (s) => s.rules.sale === true);
    await sleep(300);
    const focused = await evaluate(cdp, options, `document.activeElement?.dataset.testid ?? ''`);
    record('用鍵盤切換：有儲存，而且焦點留在同一個開關', byKey !== undefined && focused === 'rule-sale', String(focused));

    // ---- 6. 別的地方改了設定時跟著更新 ----
    await evaluate(cdp, popup, `chrome.runtime.sendMessage({ type: 'setSettings', partial: { checkIntervalHours: 5 } })`);
    record(
      '別的頁面改了設定時跟著更新；不在選單裡的週期（5 小時）也顯示得出來',
      await until(options, `document.querySelector('[data-testid="check-interval"]').value === '5'`, 'external change', 5000),
    );
    const cur = (await stored())!;
    await evaluate(
      cdp,
      popup,
      `chrome.storage.local.set(${JSON.stringify({ settings: { ...cur, dlwatcherAutoPausedAt: new Date(Date.now() - 1000).toISOString() } })})`,
    );
    const pausedShown = await until(options, `document.querySelector('[data-testid="dlwatcher-paused"]')`, 'paused notice', 5000);
    await click(options, '[data-testid="dlwatcher-paused"] button');
    const resumed = await settled('resumed', (s) => s.dlwatcherAutoPausedAt === undefined);
    record(
      'DLWatcher 被自動暫停時顯示說明，「重新開啟」有效（§3.6）',
      pausedShown &&
        resumed !== undefined &&
        (await until(options, `!document.querySelector('[data-testid="dlwatcher-paused"]')`, 'notice gone', 5000)),
    );

    // 使用者自己也關掉 DLWatcher 時不顯示「重新開啟」：按了提示會消失，但其實沒有打開（M10 審查）
    const setSettings = (over: object) =>
      stored().then((s) => evaluate(cdp, popup, `chrome.storage.local.set(${JSON.stringify({ settings: { ...s, ...over } })})`));
    const pausedAt = new Date(Date.now() - 1000).toISOString();
    const noticeCount = async () => {
      const js = `[...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === '重新開啟').length`;
      return [await evaluate(cdp, options, js), await evaluate(cdp, popup, js), await evaluate(cdp, dash, js)].join();
    };
    await setSettings({ dlwatcherAutoPausedAt: pausedAt });
    const noticeOn = await poll(async () => ((await noticeCount()) === '1,1,1' ? '1,1,1' : undefined), 5000, 'notices').catch(noticeCount);
    await setSettings({ dlwatcherEnabled: false });
    const noticeOff = await poll(async () => ((await noticeCount()) === '0,0,0' ? '0,0,0' : undefined), 5000, 'no notices').catch(
      noticeCount,
    );
    record(
      '「重新開啟」：自動暫停時設定頁、popup、儀表板都有；使用者自己關掉 DLWatcher 時都不顯示',
      noticeOn === '1,1,1' && noticeOff === '0,0,0',
      `${noticeOn} → ${noticeOff}`,
    );
    await setSettings({ dlwatcherEnabled: true, dlwatcherAutoPausedAt: undefined });

    // ---- 7. 儲存失敗、讀取失敗、沒有回應 ----
    const reload = async () => {
      await evaluate(cdp, options, 'window.__old = true');
      await cdp.send('Page.reload', {}, options);
      await until(options, `!window.__old && document.querySelector('[data-testid="show-badge"]')`, 'reloaded');
    };
    const errorText = () => text(options, '[data-testid="settings-error"]');
    // 視窗矮、捲到下面的設定：訊息要在畫面內，而且沒有被別的東西蓋住
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 600, deviceScaleFactor: 1, mobile: false }, options);
    await evaluate(
      cdp,
      options,
      `window.__send = chrome.runtime.sendMessage.bind(chrome.runtime); chrome.runtime.sendMessage = () => Promise.reject(new Error('test')); document.querySelector('[data-testid="show-badge"]').scrollIntoView({ block: 'center' }); 0`,
    );
    await click(options, '[data-testid="show-badge"]');
    await until(options, `document.querySelector('[data-testid="settings-error"]')`, 'error', 5000);
    const place = (await evaluate(
      cdp,
      options,
      `(() => { const e = document.querySelector('[data-testid="settings-error"]'); const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { scrollY: Math.round(scrollY), top: Math.round(r.top), bottom: Math.round(r.bottom), onTop: e.contains(top) }; })()`,
    )) as { scrollY: number; top: number; bottom: number; onTop: boolean };
    record(
      '在頁面下面改設定、儲存失敗時，訊息在畫面內看得到（視窗高 600px）',
      place.scrollY > 100 && place.top >= 0 && place.bottom <= 600 && place.onTop,
      JSON.stringify(place),
    );
    await cdp.send('Page.bringToFront', {}, options);
    await shoot(options, 'options-error');
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, options);
    await click(options, '[data-testid="rule-target"]');
    const failedShown = await until(options, `document.querySelector('[data-testid="settings-error"]')`, 'error', 5000);
    record(
      '儲存失敗時說明沒有儲存，開關恢復成實際存著的值',
      failedShown &&
        (await until(options, `document.querySelector('[data-testid="rule-target"]').checked`, 'reverted', 5000)) &&
        (await stored())?.rules.target === true,
      await errorText(),
    );

    // 存檔之後的重讀失敗一次：說明讀不到，之後的修改照樣要存得下來（M10 審查）。
    // 深淺色也會跟著重讀設定（v0.40），所以訊息出現之前的讀取都失敗，不是只有第一次；讀不到時顏色要維持原樣
    await setSettings({ theme: 'dark' });
    await reload();
    await evaluate(
      cdp,
      options,
      `(() => { const l = chrome.storage.local; const get = l.get.bind(l); window.__failReads = true; l.get = (...a) => (window.__failReads ? Promise.reject(new Error('read failed')) : get(...a)); })()`,
    );
    const start = (await stored())!;
    await click(options, '[data-testid="rule-lowest"]');
    const readShown = await until(options, `document.querySelector('[data-testid="settings-error"]')`, 'read error', 5000);
    const readText = await errorText();
    const themeKept = (await evaluate(cdp, options, 'window.__failReads = false; document.documentElement.dataset.theme')) === 'dark';
    await click(options, '[data-testid="rule-target"]');
    const afterRead = await settled(
      'saved after a failed read',
      (s) => s.rules.lowest !== start.rules.lowest && s.rules.target !== start.rules.target,
    );
    record(
      '重讀設定失敗一次：說明讀不到，之後的修改照樣存得下來，讀得到之後訊息消失',
      readShown &&
        readText.includes('讀不到') &&
        themeKept &&
        afterRead !== undefined &&
        (await until(options, `!document.querySelector('[data-testid="settings-error"]')`, 'read error gone', 5000)),
      readText,
    );

    // 有一則訊息永遠沒有回覆：10 秒後說明，後面排隊的修改照樣送出
    await evaluate(
      cdp,
      options,
      `(() => { const send = chrome.runtime.sendMessage.bind(chrome.runtime); let n = 0; chrome.runtime.sendMessage = (...a) => (n++ === 0 ? new Promise(() => {}) : send(...a)); })()`,
    );
    const start2 = (await stored())!;
    await click(options, '[data-testid="rule-ending"]');
    await click(options, '[data-testid="rule-lowest"]');
    const timedOut = await until(options, `document.querySelector('[data-testid="settings-error"]')`, 'timeout', 15_000);
    const afterTimeout = await settled('saved after a timeout', (s) => s.rules.lowest !== start2.rules.lowest);
    await sleep(300);
    const shownRules = (await shown()).on;
    record(
      '有一則訊息一直沒有回覆：10 秒後說明，排在後面的修改照樣儲存，畫面和實際存的一致',
      timedOut &&
        (await errorText()).includes('不確定') &&
        afterTimeout !== undefined &&
        afterTimeout.rules.ending === start2.rules.ending &&
        shownRules.includes('rule-ending') === afterTimeout.rules.ending &&
        shownRules.includes('rule-lowest') === afterTimeout.rules.lowest,
      await errorText(),
    );

    // 一開始就讀不到設定
    await cdp.send('Page.enable', {}, options);
    const { identifier } = (await cdp.send(
      'Page.addScriptToEvaluateOnNewDocument',
      { source: `if (globalThis.chrome?.storage) chrome.storage.local.get = () => Promise.reject(new Error('read failed'))` },
      options,
    )) as { identifier: string };
    await cdp.send('Page.reload', {}, options);
    record(
      '一開始就讀不到設定：說明原因，不會一直停在「載入中…」',
      await until(options, `document.querySelector('main')?.textContent.includes('讀不到設定，請重新整理')`, 'initial read error', 5000),
    );
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }, options);
    await reload().catch(() => undefined);

    // ---- 8. 版面 ----
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 1, mobile: false }, options);
    const overflow = (await evaluate(cdp, options, 'document.documentElement.scrollWidth')) as number;
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, options);
    // popup 的寬度固定 380px：多了「設定」按鈕，標題列不能換行或超出
    const header = (await evaluate(
      cdp,
      popup,
      `(() => { const m = document.querySelector('main').getBoundingClientRect(); const b = [...document.querySelectorAll('main > div:first-child button')].map((e) => e.getBoundingClientRect()); return { inside: b.every((r) => r.right <= m.right), rows: new Set(b.map((r) => Math.round(r.top))).size, heights: Math.max(...b.map((r) => r.height)) }; })()`,
    )) as { inside: boolean; rows: number; heights: number };
    record(
      '版面：設定頁寬 320px 時不用左右捲動；popup 的標題列放得下三個按鈕',
      overflow <= 320 && header.inside && header.rows === 1 && header.heights < 30,
      `設定頁 ${overflow}px，popup ${JSON.stringify(header)}`,
    );
    await cdp.send('Page.bringToFront', {}, popup);
    await shoot(popup, 'popup');

    const early = [...otherRequests, ...apiRequests];
    record('沒有追蹤作品時，開關設定不會有對外請求', early.length === 0, early.join(' | ') || '0');

    // ---- 9. 畫面上寫的查價時機和實際一致（M10 審查：這兩句原本寫錯） ----
    const planner = await openTab(`${EXT}/planner.html`);
    await until(planner, `document.querySelector('[data-testid="pick-manual"] input')`, 'planner');
    await evaluate(
      cdp,
      planner,
      `(() => { const i = document.querySelector('[data-testid="pick-manual"] input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'RJ03000001'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
    );
    await sleep(200);
    await click(planner, '[data-testid="pick-manual"] button');
    const both = await poll(async () => (apiRequests.length >= 2 ? true : undefined), 10_000, 'planner requests').catch(() => false);
    record(
      '在購買試算加入沒有追蹤的作品：編號會送給 DLsite 與 DLWatcher（和隱私說明一致）',
      both === true && apiRequests.join() === 'dlsite RJ03000001,dlwatcher RJ03000001',
      apiRequests.join(' | '),
    );

    /** 上次查價是 5 小時前；讓 service worker 停掉，再開一個 DLsite 頁面把它叫醒。 */
    const wakeByPage = async () => {
      const lastRunAt = new Date(Date.now() - 5 * HOUR).toISOString();
      const recent = new Date(Date.now() - 1000).toISOString();
      await evaluate(
        cdp,
        popup,
        `chrome.storage.local.set(${JSON.stringify({
          items: [
            {
              id: 'RJ01014447',
              site: 'home',
              title: 't',
              imageUrl: '',
              addedAt: lastRunAt,
              source: 'cart',
              autoAdded: true,
              baselineAt: lastRunAt,
              paused: false,
            },
          ],
          lastRunAt,
          // 剛同步過優惠券、剛請求過 DLWatcher：這裡只看定時查價
          couponSync: { lastSuccessAt: recent, lastResultAt: recent, lastResult: 'ok', invalidCount: 0 },
          dlwatcherLastRequest: [['RJ01014447', recent]],
        })})`,
      );
      await cdp.send('ServiceWorker.enable', {}, popup);
      await cdp.send('ServiceWorker.stopAllWorkers', {}, popup);
      await sleep(1500);
      apiRequests.length = 0;
      await openTab('https://www.dlsite.com/home/');
      return poll(async () => (apiRequests.length > 0 ? true : undefined), 4000, 'scheduled check').then(
        () => apiRequests.join(),
        () => '沒有查價',
      );
    };
    await setInterval(6);
    await settled('6 hours', (s) => s.checkIntervalHours === 6);
    const at6 = await wakeByPage();
    await setInterval(1);
    await settled('1 hour', (s) => s.checkIntervalHours === 1);
    const at1 = await wakeByPage();
    record(
      '上次查價在 5 小時前：週期 6 小時不會提早查，縮短成 1 小時後很快就查一次（和畫面說明一致）',
      at6 === '沒有查價' && at1 === 'dlsite RJ01014447',
      `6 小時：${at6}；1 小時：${at1}`,
    );
    record('沒有預期以外的對外請求', otherRequests.length === 0, otherRequests.join(' | ') || '0');
    record('頁面沒有拋出例外或 console.error', pageErrors.length === 0, pageErrors[0]?.slice(0, 200) ?? 'none');
    // 對照組：故意違規一次（被 CSP 擋下，不會連出去），確認這項檢查真的看得到
    const violations = [...cspViolations];
    await evaluate(cdp, options, `fetch('https://example.invalid/').then(() => 0, () => 0)`);
    const seen = await poll(async () => (cspViolations.length > violations.length ? true : undefined), 5000, 'CSP control').catch(
      () => false,
    );
    record(
      '沒有 CSP 違規（對照組：故意違規時抓得到）',
      violations.length === 0 && seen === true && otherRequests.length === 0,
      violations[0]?.slice(0, 200) ?? 'none',
    );
  } finally {
    await closeChrome(child, cdp);
    await sleep(500);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }

  disarm();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) {
    if (stderr) console.log(`--- chrome stderr (tail) ---\n${stderr.slice(-2000)}`);
    process.exit(1);
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
