// §3.2.3 共用的 zod 工具。禁止 z.coerce（ESLint 強制）。
import { z } from 'zod';

/** 整數（數字或最多 9 碼的純數字字串），並限制範圍。 */
export const intIn = (min: number, max: number) =>
  z.union([z.number().int(), z.string().max(9).regex(/^\d+$/).transform(Number)]).pipe(z.number().int().min(min).max(max));

/** 可選的字串：空字串、只有空白、null、不存在 → undefined。 */
export const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((s) => {
      const t = s?.trim();
      return t ? t : undefined;
    });

/** 依字元（code point）截斷，不切斷補充平面字元。 */
export function truncateChars(s: string, n: number): string {
  const arr = Array.from(s);
  return arr.length <= n ? s : arr.slice(0, n).join('');
}

/**
 * §6.2：外部文字放進通知、當成標籤之前的清理。控制字元與換行換成空白，刪掉格式字元（改變文字方向的、零寬的），
 * 合併連續空白，再依字元截斷。
 */
export function cleanText(s: string, maxChars: number): string {
  const cleaned = s
    .replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return truncateChars(cleaned, maxChars);
}

/** zod 錯誤只留 path 與 code（§3.3：不把原始值帶進錯誤）。 */
export function summarizeIssues(error: z.ZodError): { path: string; code: string }[] {
  return error.issues.map((i) => ({ path: i.path.map(String).join('.'), code: i.code }));
}

/** 持有的優惠券最多幾張（content script 解析、訊息、storage 共用）。 */
export const MAX_COUPONS = 500;

/** §5.5 優惠券 `limit_date`：Unix 秒，限 2000～2100 年（毫秒會超出範圍而被拒絕）。 */
export const unixSecondsSchema = z.number().int().min(946684800).max(4102444800);

// ---- §5.3 appliesToDiscounted：券文有沒有寫能不能用在打折中的作品 ----
// 券文的語言跟著 DLsite 的介面語言。目前看得懂日文與中文（繁、簡），其他語言是 null（未知）。
// 放在這個檔案：content script（解析）與 storage.ts（讀回時重新判斷）都要用。

/** 「打折中的作品」的中文說法：正在打折的作品、打折中的作品、折扣中的作品、特價作品… */
const ZH_SALE = '(?:正在|已)?(?:打折|折扣|特價|特价|降價|降价)(?:中|期間|期间)?的?(?:作品|商品)';

export const __regexForTest = {
  /** 字串先去掉所有空白。 */
  DISCOUNTED_NG: /割引中の作品(?:には|に|は)?.{0,3}(?:適用出来ません|適用できません|対象外|併用不可)/,
  DISCOUNTED_OK: /割引中の作品にも適用(?:出来|でき)ます/,
  /** 不可用於打折中的作品、無法適用於…、不適用於… */
  ZH_NG_BEFORE: new RegExp(`(?:不可以?|不能|不得|不|無法|无法)(?:使用|適用|适用|用)[於于在]${ZH_SALE}`),
  /** 打折中的作品不適用、…無法使用、…除外。「部分打折中的作品不適用」只是一部分，不算；後面接「於」的是下一句（不適用於某專區）。 */
  ZH_NG_AFTER: new RegExp(
    `(?<!部分|部份)${ZH_SALE}(?:則|则|也|均|皆|都)?(?:(?:不可以?|不能|不得|不|無法|无法)(?:使用|適用|适用|用)(?![於于])|除外)`,
  ),
  /** 也可用於正在打折的作品、還可用於打折中的作品、適用於… */
  ZH_OK: new RegExp(`(?<![不無无未非法])(?:可以?(?:使用|適用|适用|用)|適用|适用)[於于在]${ZH_SALE}(?!以外|之外|除外)`),
};

/** 打折中的作品能不能用這張券（§5.3）：先判否定，再判肯定，其他是 null（未知）。 */
export function detectAppliesToDiscounted(conditionText: string, name: string): boolean | null {
  const text = conditionText.replace(/\s+/g, '');
  const re = __regexForTest;
  if (re.DISCOUNTED_NG.test(text) || re.ZH_NG_BEFORE.test(text) || re.ZH_NG_AFTER.test(text)) return false;
  if (re.DISCOUNTED_OK.test(text) || re.ZH_OK.test(text) || name.replace(/\s+/g, '').includes('【割引併用可】')) return true;
  return null;
}
