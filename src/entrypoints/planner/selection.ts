// 選好的作品記在這個分頁的 sessionStorage（v0.40）：在同一個分頁切到儀表板、設定再回來時還在，關掉分頁就清空。
// 只有作品編號，不寫進 chrome.storage。
import { isWorkId } from '../../lib/ids';
import { MAX_PLAN_WORKS } from '../../lib/planner/optimize';

const KEY = 'planner-selection';
/** 用編號加入的最多記幾件（選取的另有 15 件的上限）。 */
const MAX_MANUAL = 100;

export interface Selection {
  selected: readonly string[];
  /** 用編號加入的，封面清單要列出來。 */
  manual: readonly string[];
}

const ids = (v: unknown, max: number): string[] => (Array.isArray(v) ? [...new Set(v.filter(isWorkId))].slice(0, max) : []);

export function loadSelection(session: Pick<Storage, 'getItem'> = sessionStorage): Selection {
  try {
    const raw: unknown = JSON.parse(session.getItem(KEY) ?? 'null');
    if (raw !== null && typeof raw === 'object')
      return {
        selected: ids('selected' in raw ? raw.selected : undefined, MAX_PLAN_WORKS),
        manual: ids('manual' in raw ? raw.manual : undefined, MAX_MANUAL),
      };
  } catch {
    // 讀不到或內容壞掉：當作還沒選
  }
  return { selected: [], manual: [] };
}

export function saveSelection(selection: Selection, session: Pick<Storage, 'setItem'> = sessionStorage): void {
  try {
    session.setItem(KEY, JSON.stringify(selection));
  } catch {
    // 存不進去只影響切換頁面後還在不在，不影響試算
  }
}
