// 設定的開關與說明文字（§2 F17、§3.3）。popup 的「常用設定」與設定頁共用，兩邊的說明才會一致。
import type { ReactNode } from 'react';
import { localDate } from '../lib/dates';
import type { Settings } from '../lib/models';

interface ToggleProps {
  label: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  testId: string;
  onChange: (checked: boolean) => void;
}

export function SettingToggle({ label, hint, checked, disabled, testId, onChange }: ToggleProps) {
  return (
    <label className="mt-2 flex items-start gap-2">
      <input
        type="checkbox"
        className="mt-0.5"
        data-testid={testId}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        {label}
        {hint && <span className="block text-xs text-gray-500">{hint}</span>}
      </span>
    </label>
  );
}

interface SharedProps {
  settings: Settings;
  disabled?: boolean;
  onChange: (partial: Partial<Settings>) => void;
}

export function DlwatcherToggle({ settings, disabled, onChange }: SharedProps) {
  return (
    <SettingToggle
      testId="dlwatcher-enabled"
      label="使用 DLWatcher 的史低與價格走勢"
      hint="會把作品編號送給 DLWatcher 的情況：作品在追蹤清單裡、你按了「查史低」、在購買試算加入還沒有價格的作品。關閉後只用自己的查價紀錄。"
      checked={settings.dlwatcherEnabled}
      disabled={disabled}
      onChange={(dlwatcherEnabled) => onChange({ dlwatcherEnabled })}
    />
  );
}

export function BadgeToggle({ settings, disabled, onChange }: SharedProps) {
  return (
    <SettingToggle
      testId="show-badge"
      label="在 DLsite 作品頁顯示史低徽章與「查史低」按鈕"
      hint="重新整理作品頁後生效。徽章只用本機資料，按「查史低」才會連線查詢。"
      checked={settings.showBadge}
      disabled={disabled}
      onChange={(showBadge) => onChange({ showBadge })}
    />
  );
}

/** DLWatcher 被自動暫停時的說明與「重新開啟」（§3.6）。 */
export function DlwatcherPausedNotice({ since, disabled, onResume }: { since: string; disabled?: boolean; onResume: () => void }) {
  return (
    <p role="status" className="mt-2 rounded bg-amber-100 px-2 py-1 text-xs text-amber-900" data-testid="dlwatcher-paused">
      DLWatcher 似乎已停止服務，已改用自己的紀錄（{localDate(since)} 自動暫停）。
      <button type="button" className="ml-1 text-blue-700 underline" disabled={disabled} onClick={onResume}>
        重新開啟
      </button>
    </p>
  );
}
