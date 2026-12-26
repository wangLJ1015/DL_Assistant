// §2 F7 外觀：跟隨系統／淺色／深色。值存在 settings.theme，寫入一律送 setSettings 給 background（§4.2）。
// 顏色定義在 theme.css，由 <html data-theme> 決定用哪一組。
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { browser } from 'wxt/browser';
import { send, SETTINGS_TIMEOUT_MS } from '../lib/ext-client';
import type { WriteReply } from '../lib/messages';
import type { Theme } from '../lib/models';
import { readSettings, STORAGE_KEYS } from '../lib/storage';

interface ThemeState {
  /** 使用者選的。 */
  theme: Theme;
  /** 現在實際是哪一種；選「跟隨系統」時跟著作業系統變。 */
  scheme: 'light' | 'dark';
  change: (theme: Theme) => Promise<WriteReply>;
}

const ThemeContext = createContext<ThemeState | null>(null);
export function useTheme(): ThemeState {
  const state = useContext(ThemeContext);
  if (!state) throw new Error('useTheme 要放在 ThemeProvider 裡面');
  return state;
}

const DARK_QUERY = '(prefers-color-scheme: dark)';
function subscribeDark(onChange: () => void): () => void {
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** 放在頁面最外層。讀到設定才畫內容，畫面不會先閃一下另一種顏色。 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>();
  const systemDark = useSyncExternalStore(subscribeDark, () => window.matchMedia(DARK_QUERY).matches);
  const seq = useRef(0);
  /** 還沒有回覆的修改數。不是 0 時不重讀：連續切換時會閃回前一個值。 */
  const pending = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    const stored = await readSettings().then(
      (s) => s.theme,
      () => undefined,
    );
    if (mine === seq.current) setTheme((current) => stored ?? current ?? 'system');
  }, []);

  useEffect(() => {
    void load();
    // 另一個儀表板分頁改了也跟著變
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && STORAGE_KEYS.settings in changes && pending.current === 0) void load();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  }, [load]);

  // layout effect：要比走勢圖的 effect 先執行，圖表才讀得到新的顏色
  useLayoutEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
  }, [theme]);

  const change = useCallback(
    async (next: Theme) => {
      pending.current++;
      seq.current++; // 還在路上的讀取結果作廢，不能蓋掉剛選的
      setTheme(next);
      const reply = await send({ type: 'setSettings', partial: { theme: next } }, SETTINGS_TIMEOUT_MS);
      // 都回覆了再重讀：沒有存成功時恢復成實際存著的
      if (--pending.current === 0) await load();
      return reply;
    },
    [load],
  );

  const state = useMemo<ThemeState | null>(
    () => (theme ? { theme, scheme: theme === 'system' ? (systemDark ? 'dark' : 'light') : theme, change } : null),
    [theme, systemDark, change],
  );
  if (!state) return null;
  return <ThemeContext.Provider value={state}>{children}</ThemeContext.Provider>;
}

const ICON = 'size-3.5 fill-none stroke-current stroke-2';
const OPTIONS: readonly { theme: Theme; label: string; title: string; icon: ReactNode }[] = [
  {
    theme: 'light',
    label: '淺色',
    title: '淺色模式',
    icon: (
      <svg viewBox="0 0 24 24" className={ICON} strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" />
      </svg>
    ),
  },
  {
    theme: 'dark',
    label: '深色',
    title: '深色模式',
    icon: (
      <svg viewBox="0 0 24 24" className={ICON} strokeLinejoin="round" aria-hidden="true">
        <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
      </svg>
    ),
  },
  {
    theme: 'system',
    label: '系統',
    title: '跟隨系統的深淺色',
    icon: (
      <svg viewBox="0 0 24 24" className={ICON} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M9 20h6M12 16v4" />
      </svg>
    ),
  },
];

/** 三選一的外觀切換；用原生的 radio，方向鍵與螢幕閱讀器都能用。 */
export function ThemeSwitch({ onError }: { onError: (reason: string) => void }) {
  const { theme, change } = useTheme();
  const select = async (next: Theme) => {
    const reply = await change(next);
    if (!reply.ok) onError(reply.reason);
  };
  return (
    <fieldset className="flex rounded-lg border border-line bg-raised p-0.5" data-testid="theme-switch">
      <legend className="sr-only">外觀</legend>
      {OPTIONS.map((o) => (
        <label
          key={o.theme}
          title={o.title}
          className="relative flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs text-ink-muted hover:text-ink has-checked:bg-surface has-checked:font-medium has-checked:text-ink has-checked:shadow-sm has-checked:ring-1 has-checked:ring-line-strong has-focus-visible:outline-2 has-focus-visible:outline-accent"
        >
          <input
            type="radio"
            name="theme"
            className="sr-only"
            value={o.theme}
            aria-label={o.title}
            checked={theme === o.theme}
            onChange={() => void select(o.theme)}
          />
          {o.icon}
          <span className="hidden sm:inline">{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}
