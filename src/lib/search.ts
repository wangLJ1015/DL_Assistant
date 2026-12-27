// 作品名稱的模糊搜尋（F7、F15）。純函式。
// 先找「正規化之後包含每一個關鍵字」的；一件都沒有時才放寬，列出相近的（呼叫端要說明是相近的）。

/** 繁體字與日文新字體：台灣的輸入法打不出「猫」，作品名稱卻多半這樣寫。每組「繁體＋日文」，比對前都換成日文。 */
const VARIANTS =
  '貓猫 聲声 戀恋 學学 國国 會会 體体 變変 對対 圖図 龍竜 獸獣 靈霊 櫻桜 澤沢 濱浜 邊辺 廣広 齋斎 齊斉 實実 寫写 觸触 亂乱 榮栄 營営 圓円 應応 歐欧 溫温 假仮 價価 繪絵 覺覚 樂楽 關関 歡歓 觀観 ' +
  '顏顔 歸帰 氣気 舊旧 據拠 擧挙 舉挙 峽峡 狹狭 曉暁 區区 驅駆 惠恵 藝芸 莖茎 徑径 經経 繼継 輕軽 鷄鶏 雞鶏 擊撃 縣県 劍剣 險険 圈圏 檢検 權権 獻献 驗験 嚴厳 效効 號号 濟済 劑剤 雜雑 參参 慘惨 ' +
  '贊賛 殘残 絲糸 齒歯 兒児 辭辞 濕湿 釋釈 壽寿 收収 從従 澀渋 縱縦 處処 獎奨 將将 燒焼 稱称 證証 乘乗 剩剰 孃嬢 條条 淨浄 狀状 疊畳 讓譲 釀醸 囑嘱 眞真 盡尽 粹粋 醉酔 穗穂 隨随 髓髄 數数 靜静 ' +
  '攝摂 專専 戰戦 淺浅 潛潜 纖繊 踐践 錢銭 禪禅 雙双 壯壮 搜捜 插挿 爭争 總総 裝装 莊荘 騷騒 藏蔵 臟臓 續続 墮堕 滯滞 臺台 瀧滝 擇択 單単 擔担 膽胆 團団 彈弾 斷断 癡痴 遲遅 晝昼 蟲虫 廳庁 鎭鎮 ' +
  '鐵鉄 轉転 點点 傳伝 黨党 燈灯 當当 鬥闘 德徳 獨独 讀読 屆届 繩縄 惱悩 腦脳 霸覇 廢廃 拜拝 賣売 麥麦 發発 髮髪 拔抜 蠻蛮 祕秘 拂払 佛仏 豐豊 沒没 飜翻 萬万 滿満 默黙 彌弥 藥薬 譯訳 餘余 與与 ' +
  '譽誉 搖揺 樣様 謠謡 來来 賴頼 覽覧 兩両 獵猟 綠緑 淚涙 勵励 禮礼 齡齢 爐炉 勞労 樓楼 錄録 灣湾 啟啓 姊姉 每毎 黑黒 步歩 內内 戶戸 說説 惡悪 畫画 脫脱 姬姫 寢寝 隱隠 聽聴 戲戯 絕絶 寶宝 醫医 ' +
  '豬猪 窗窓 晚晩 圍囲 壓圧 產産 緣縁 奧奥 黃黄 搔掻 龜亀 帶帯 鄰隣 閱閲 增増 亞亜 歲歳 顯顕 拋抛 勸勧 卷巻 懷懐 壞壊 驛駅 屬属 鹽塩 麵麺 溪渓 查査 彥彦 冰氷 虛虚 巢巣 曆暦 戾戻 歷歴 稅税 銳鋭 ' +
  '悅悦 衞衛 爲為 眾衆 僞偽 聰聡 薰薫 勳勲 壘塁 壤壌 樞枢 殼殻 毆殴 犧犠 礦鉱 稻稲 竊窃 肅粛 遙遥 醬醤 鷗鴎 陷陥 隸隷 繡繍 蔥葱 麴麹 螢蛍 蠶蚕 蠟蝋 裡裏 著着 穩穏 鍊錬 啞唖 噓嘘 嚙噛 頰頬 摑掴 ' +
  '瘦痩 剝剥 塡填 顚顛 蟬蝉 攪撹 簞箪 屛屏 倂併 瀆涜 罐缶 彎弯 遞逓 舍舎 舖舗 徵徴 濤涛 禱祷 恆恒 黏粘 祿禄 吳呉 娛娯 敕勅 敘叙 敎教 晉晋 棧桟 檜桧 潑溌 瑤瑶 甁瓶 盜盗 碎砕 緖緒 緜綿 蘆芦 鄉郷 ' +
  '吞呑 揭掲 旣既 橫横 腳脚 艷艶 曬晒 寬寛 剎刹 擴拡 攜携 溼湿';
const TO_JAPANESE = new Map(VARIANTS.split(' ').map((pair) => [pair[0]!, pair[1]!]));

const KATAKANA_START = 0x30a1;
const KATAKANA_END = 0x30f6;
const KANA_OFFSET = 0x60;
const NOT_WORD_RE = /[^\p{L}\p{N}]/gu;
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** 全形半形、大小寫、平假名片假名、繁體與日文漢字都視為相同，空白與符號不算。 */
export function normalizeForSearch(s: string): string {
  let out = '';
  for (const ch of s.normalize('NFKC').toLowerCase().replace(NOT_WORD_RE, '')) {
    const code = ch.codePointAt(0)!;
    out += code >= KATAKANA_START && code <= KATAKANA_END ? String.fromCodePoint(code - KANA_OFFSET) : (TO_JAPANESE.get(ch) ?? ch);
  }
  return out;
}

/** 關鍵字用空白（含全形）隔開；只有符號的不算。 */
export function searchTerms(query: string): string[] {
  return query
    .normalize('NFKC')
    .split(' ')
    .map(normalizeForSearch)
    .filter((t) => t !== '');
}

/** 容許打錯幾個字：太短的不容許，不然什麼都像。 */
const allowedErrors = (length: number): number => (length >= 8 ? 2 : length >= 4 ? 1 : 0);

/** term 和 text 裡最像的一段差幾個字（多、少、錯一個字都算 1；Sellers 演算法）。 */
function closestDistance(term: readonly string[], text: readonly string[]): number {
  let prev = term.map((_, i) => i + 1);
  let best = term.length;
  for (const ch of text) {
    let diagonal = 0; // 從 text 的任何位置開始都不扣分
    let above = 0;
    const row = term.map((t, i) => {
      above = Math.min(above + 1, prev[i]! + 1, diagonal + (t === ch ? 0 : 1));
      diagonal = prev[i]!;
      return above;
    });
    best = Math.min(best, row[row.length - 1]!);
    prev = row;
  }
  return best;
}

/** 依序出現、中間隔著別的字也算（「猫店員」→「猫カフェ店員」），但整段不能超過關鍵字的 3 倍長。 */
function appearsInOrder(term: readonly string[], text: readonly string[]): boolean {
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== term[0]) continue;
    const end = Math.min(text.length, start + term.length * 3);
    let matched = 0;
    for (let i = start; i < end && matched < term.length; i++) if (text[i] === term[matched]) matched++;
    if (matched === term.length) return true;
  }
  return false;
}

function isSimilar(term: string, text: string): boolean {
  const [t, x] = [Array.from(term), Array.from(text)];
  const errors = allowedErrors(t.length);
  if (errors > 0 && closestDistance(t, x) <= errors) return true;
  // 英文字母隔著出現太常見（cat → chocolate），只用在中日文
  return t.length >= 2 && CJK_RE.test(term) && appearsInOrder(t, x);
}

export interface SearchResult<T> {
  found: T[];
  /** 沒有完全符合的，found 是相近的。 */
  similar: boolean;
}

/** 像作品編號的才比對編號：「催眠 2」的 2 是在找第 2 集，不是編號裡有 2 的每一件。 */
const ID_TERM_RE = /^(?:[rbv]j\d*|\d{4,})$/;

/** 用名稱或作品編號搜尋，順序不變。沒有關鍵字時全部回傳。 */
export function searchWorks<T extends { id: string; title: string }>(works: readonly T[], query: string): SearchResult<T> {
  const terms = searchTerms(query);
  if (terms.length === 0) return { found: [...works], similar: false };
  const entries = works.map((work) => ({ work, title: normalizeForSearch(work.title), id: work.id.toLowerCase() }));
  const contains = (e: (typeof entries)[number], t: string) => e.title.includes(t) || (ID_TERM_RE.test(t) && e.id.includes(t));
  const exact = entries.filter((e) => terms.every((t) => contains(e, t)));
  if (exact.length > 0) return { found: exact.map((e) => e.work), similar: false };
  const similar = entries.filter((e) => terms.every((t) => contains(e, t) || isSimilar(t, e.title)));
  return { found: similar.map((e) => e.work), similar: similar.length > 0 };
}

/** 測試用。 */
export const __forTest = { VARIANTS, TO_JAPANESE, NOT_WORD_RE, CJK_RE };
