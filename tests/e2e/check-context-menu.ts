// F13 右鍵選單的實機確認（§10.3「右鍵選單」）：原生選單 CDP 操作不到，所以開有視窗的 Chrome，
// 用 Windows UI Automation 讀選單項目並按下去。只能在 Windows 桌面環境執行，不在 CI 跑；途中不要動滑鼠鍵盤。
//
//   pnpm build && node tests/e2e/check-context-menu.ts
//
// 頁面由 CDP 回應，所有網域都解析失敗，不連網。只操作自己啟動的 Chrome（用 process id 找視窗）。
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { attachServiceWorker, Cdp, evaluate, killChrome, poll, sleep, watchdog } from './cdp.ts';

const EXT_DIR = resolve(import.meta.dirname, '../../.output/chrome-mv3');
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const TITLE = 'DL_Assistant：查史低';
const ID = 'RJ01014447';

/** 列出這個 Chrome 的選單項目；`invoke` 有值時按下那一項。輸出是 JSON 陣列。 */
function menuItems(pid: number, invoke?: string): string[] {
  const ps = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]
$byPid = New-Object System.Windows.Automation.PropertyCondition($A::ProcessIdProperty, ${pid})
$isItem = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::MenuItem)
$names = @()
foreach ($w in $A::RootElement.FindAll('Children', $byPid)) {
  foreach ($i in $w.FindAll('Descendants', $isItem)) {
    $names += $i.Current.Name
    if ($env:MENU_INVOKE -and $i.Current.Name.StartsWith($env:MENU_INVOKE)) {
      $i.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
      break
    }
  }
}
ConvertTo-Json -Compress -InputObject @($names)`;
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], {
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...process.env, MENU_INVOKE: invoke ?? '' },
  });
  try {
    return JSON.parse(r.stdout.trim()) as string[];
  } catch {
    throw new Error(`UI Automation 失敗：${r.stderr.slice(0, 500) || r.stdout.slice(0, 200)}`);
  }
}

let failed = false;
function record(name: string, ok: boolean, detail: string) {
  failed ||= !ok;
  console.log(`${ok ? '✓' : '✗'} ${name} — ${detail}`);
}

/** 開一個 Chrome，在作品連結或一般連結上按右鍵。原生選單沒有可靠的關閉方式，所以每次用新的 Chrome。 */
async function run(kind: 'work' | 'plain') {
  const profile = mkdtempSync(join(tmpdir(), 'dl-assistant-menu-'));
  const child = spawn(
    CHROME,
    [
      `--user-data-dir=${profile}`,
      '--remote-debugging-pipe',
      '--enable-unsafe-extension-debugging',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--force-renderer-accessibility',
      '--window-size=700,600',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--disable-component-update',
      '--disable-background-networking',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );
  const cdp = new Cdp(child.stdio[3] as Writable, child.stdio[4] as Readable);
  const disarm = watchdog('check-context-menu', 60_000, () => [child]);
  try {
    console.log(`ℹ ${String((await cdp.send('Browser.getVersion')).product)}`);
    const extId = String((await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR })).id);
    const EXT = `chrome-extension://${extId}`;
    await attachServiceWorker(cdp, EXT);
    cdp.on((e) => {
      if (e.method !== 'Fetch.requestPaused') return;
      const link = (href: string) => `<p><a href="${href}" style="font-size:40px">link</a></p>`;
      const body = `<!doctype html><meta charset="utf-8"><title>menu</title>${link(`/home/work/=/product_id/${ID}.html`)}${link('/home/circle/profile/=/maker_id/RG51654.html')}`;
      void cdp.send(
        'Fetch.fulfillRequest',
        {
          requestId: e.params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'text/html' }],
          body: Buffer.from(body).toString('base64'),
        },
        e.sessionId,
      );
    });
    const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId: s } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, s);
    await cdp.send('Page.navigate', { url: 'https://www.dlsite.com/home/ranking' }, s);
    await poll(async () => ((await evaluate(cdp, s, `document.links.length === 2`)) ? true : undefined), 10_000, 'page');
    await cdp.send('Page.bringToFront', {}, s);
    await sleep(500);

    const rightClick = async (index: number) => {
      const p = (await evaluate(
        cdp,
        s,
        `(() => { const r = document.links[${index}].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
      )) as { x: number; y: number };
      // 選單開著時 Chrome 可能不回應這個指令：不等它
      for (const type of ['mousePressed', 'mouseReleased'])
        void cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'right', clickCount: 1 }, s).catch(() => undefined);
      await sleep(1200);
    };

    await rightClick(kind === 'work' ? 0 : 1);
    const items = menuItems(child.pid!, TITLE);
    const has = items.some((n) => n.startsWith(TITLE));
    if (kind === 'plain') {
      record('一般連結的右鍵選單沒有「查史低」', items.length > 0 && !has, items.join('、'));
      return;
    }
    record('作品連結（網址含 /=/）的右鍵選單有「DL_Assistant：查史低」', has, items.join('、'));
    const opened = await poll(
      async () => {
        const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: { url: string }[] };
        return targetInfos.find((t) => t.url.startsWith(`${EXT}/lookup.html`))?.url;
      },
      8000,
      'lookup window',
    ).catch(() => undefined);
    record('按下後開啟 lookup.html?id=<連結的作品>', opened === `${EXT}/lookup.html?id=${ID}`, opened ?? '沒有開啟');
  } finally {
    await killChrome(child);
    await sleep(500);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    disarm();
  }
}

async function main() {
  await run('work');
  await run('plain');
  process.exit(failed ? 1 : 0);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
