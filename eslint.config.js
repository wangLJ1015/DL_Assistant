// ESLint 設定：§3.2.1、§3.2.3、§3.2.4、§3.2.5、§3.4、§5.5 要求的規則。
// 每條安全規則在 tests/lint-fixtures/ 都有違規範例，由 tests/lint-selftest.test.ts 確認會報錯。
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import react from 'eslint-plugin-react';
import noUnsanitized from 'eslint-plugin-no-unsanitized';
import globals from 'globals';

const sel = (selector, message) => ({ selector, message });
const CHROME = '/^(chrome|browser)$/';

// ---- no-restricted-syntax 的規則組（同一條規則在不同檔案要用不同組合，所以拆開組裝）----

/** §3.4 第 3 層：導覽。只有 src/lib/nav.ts 例外。 */
const NAV_SYNTAX = [
  sel(
    `CallExpression[callee.object.object.name=${CHROME}][callee.object.property.name='tabs'][callee.property.name=/^(create|update|duplicate)$/]`,
    '§3.4：開分頁只能用 lib/nav.ts 的 openTab()',
  ),
  sel(
    `CallExpression[callee.object.object.name=${CHROME}][callee.object.property.name='windows'][callee.property.name=/^(create|update)$/]`,
    '§3.4：開視窗只能用 lib/nav.ts 的 openPopupWindow()',
  ),
  sel(`CallExpression[callee.object.name=/^(window|globalThis|self|top|parent)$/][callee.property.name='open']`, '§3.4：禁止 window.open'),
  sel(`CallExpression[callee.property.name='navigate'][callee.object.name='navigation']`, '§3.4：禁止 navigation.navigate'),
  sel(`CallExpression[callee.property.name='navigate'][callee.object.property.name='navigation']`, '§3.4：禁止 navigation.navigate'),
  sel(`CallExpression[callee.property.name='openWindow']`, '§3.4：禁止 clients.openWindow'),
  sel(`AssignmentExpression[left.type='Identifier'][left.name='location']`, '§3.4：禁止對 location 指派'),
  sel(`AssignmentExpression[left.type='MemberExpression'][left.property.name='location']`, '§3.4：禁止對 *.location 指派'),
  sel(`AssignmentExpression[left.type='MemberExpression'][left.object.name='location']`, '§3.4：禁止對 location.* 指派'),
  sel(`AssignmentExpression[left.type='MemberExpression'][left.object.property.name='location']`, '§3.4：禁止對 *.location.* 指派'),
  sel(`CallExpression[callee.property.name=/^(assign|replace)$/][callee.object.name='location']`, '§3.4：禁止 location.assign／replace'),
  sel(
    `CallExpression[callee.property.name=/^(assign|replace)$/][callee.object.property.name='location']`,
    '§3.4：禁止 *.location.assign／replace',
  ),
  sel(
    `VariableDeclarator[init.type='MemberExpression'][init.object.name=${CHROME}][init.property.name=/^(tabs|windows)$/]`,
    '§3.4：禁止把 tabs／windows 指派給變數',
  ),
  sel(`VariableDeclarator[init.name=${CHROME}] > ObjectPattern > Property[key.name=/^(tabs|windows)$/]`, '§3.4：禁止解構 tabs／windows'),
  sel(
    `AssignmentExpression[right.type='MemberExpression'][right.object.name=${CHROME}][right.property.name=/^(tabs|windows)$/]`,
    '§3.4：禁止把 tabs／windows 指派給變數',
  ),
  sel(
    `CallExpression[callee.property.name='createElement'][arguments.0.value=/^(a|form|area|meta|link|base|iframe)$/i]`,
    '§3.4：禁止以程式建立會導覽的元素',
  ),
  sel(`MemberExpression[computed=true][object.name=/^(window|globalThis|self|top|parent)$/]`, '§3.4：禁止以 window[...] 取用全域 API'),
];

/**
 * §3.4、§3.2.4、§3.2.5：上面的規則靠名稱比對，所以 chrome／browser 不能改名、不能用 [...] 取屬性。
 * 全部檔案都適用（nav.ts 也一樣）。
 */
const ALIAS_SYNTAX = [
  sel(`ImportSpecifier[imported.name=${CHROME}]:not([local.name=${CHROME}])`, '§3.4：browser 不能改名 import（規則靠名稱比對）'),
  sel(`ImportDeclaration[source.value='wxt/browser'] > ImportNamespaceSpecifier`, '§3.4：wxt/browser 請用 import { browser }'),
  sel(`VariableDeclarator[init.name=${CHROME}]`, '§3.4：禁止把 chrome／browser 指派給變數或解構'),
  sel(`AssignmentExpression[right.name=${CHROME}]`, '§3.4：禁止把 chrome／browser 指派給變數'),
  sel(`MemberExpression[computed=true][object.name=${CHROME}]`, '§3.4：chrome／browser 的 API 不能用 [...] 取用'),
  sel(`MemberExpression[computed=true][object.object.name=${CHROME}]`, '§3.4：chrome／browser 的 API 不能用 [...] 取用'),
  sel(`MemberExpression[computed=true][object.object.object.name=${CHROME}]`, '§3.4：chrome／browser 的 API 不能用 [...] 取用'),
  sel(
    `MemberExpression[object.name=/^(window|globalThis|self|top|parent)$/][property.name=${CHROME}]`,
    '§3.4：請直接用 browser，不要經過 window／globalThis',
  ),
];

/** §3.4 第 3 層：品牌型別不能用斷言產生。只有 nav.ts 與 ids.ts（buildWorkUrl）例外。 */
const BRAND = '/^(DlsiteNavUrl|ExtPageUrl)$/';
const BRAND_SYNTAX = [
  // 型別斷言的型別裡任何位置出現品牌型別都算（含 N.DlsiteNavUrl、import('./nav').DlsiteNavUrl、聯集）。
  sel(`TSAsExpression > .typeAnnotation Identifier[name=${BRAND}]`, '§3.4：禁止 as DlsiteNavUrl／ExtPageUrl'),
  sel(`TSTypeAssertion > .typeAnnotation Identifier[name=${BRAND}]`, '§3.4：禁止 <DlsiteNavUrl> 型別斷言'),
  // 換個名字就能繞過上面的比對，所以品牌型別不能改名 import、不能另取別名。
  sel(`ImportSpecifier[imported.name=${BRAND}]:not([local.name=${BRAND}])`, '§3.4：品牌型別不能改名 import'),
  sel(`TSTypeAliasDeclaration Identifier[name=${BRAND}]`, '§3.4：品牌型別不能另取別名'),
];

/** §5.5：只有 src/lib/dates.ts 可以用單一參數的 new Date(x)。 */
const DATE_SYNTAX = [sel(`NewExpression[callee.name='Date'][arguments.length=1]`, '§5.5：日期請用 lib/dates.ts')];

/** §3.2.1：只有 src/lib/text.ts 可以解析 HTML（輸出純文字）。 */
const HTML_PARSE_MESSAGE = '§3.2.1：HTML 轉文字只能用 lib/text.ts 的 htmlToText()';
/** 名稱出現在取屬性（a.b、a['b']）或解構（const { b } = a）裡都算。 */
const banNames = (names, message) => [
  sel(`MemberExpression[property.name=${names}]`, message),
  sel(`MemberExpression[computed=true][property.value=${names}]`, message),
  sel(`ObjectPattern > Property[key.name=${names}]`, message),
  sel(`ObjectPattern > Property[key.value=${names}]`, message),
];
/** 其他能把字串變成節點的方法：不執行腳本的保證比 DOMParser 弱，連 text.ts 也不能用（v0.23，M7 審查）。 */
const HTML_SINK_SYNTAX = banNames(
  '/^(parseHTML|parseHTMLUnsafe|setHTML|setHTMLUnsafe|createContextualFragment|createHTMLDocument)$/',
  HTML_PARSE_MESSAGE,
);
/** 直接寫 DOMParser 這個全域由 no-restricted-globals 擋（HTML_PARSE_GLOBAL），const P = DOMParser 也擋得到。 */
const HTML_PARSE_SYNTAX = [...banNames('/^(DOMParser|parseFromString)$/', HTML_PARSE_MESSAGE), ...HTML_SINK_SYNTAX];
/** §3.2.1：解析出的節點不能放進任何文件，text.ts 只能讀 textContent。 */
const TEXT_FILE_SYNTAX = [
  sel(
    `CallExpression[callee.property.name=/^(append|appendChild|prepend|before|after|insertBefore|insertAdjacentElement|replaceWith|replaceChild|replaceChildren|importNode|adoptNode|cloneNode)$/]`,
    '§3.2.1：解析出的節點不能放進任何文件',
  ),
  sel(`MemberExpression[property.name=/^(innerHTML|outerHTML|getAttribute)$/]`, '§3.2.1：只能讀 textContent'),
  ...HTML_SINK_SYNTAX,
];

/** 全部檔案都適用。 */
const COMMON_SYNTAX = [
  sel(`MemberExpression[property.name=/^on(Message|Connect)External$/]`, '§3.2.4：禁止 onMessageExternal／onConnectExternal'),
  sel(`Literal[value=/^on(Message|Connect)External$/]`, '§3.2.4：禁止 onMessageExternal／onConnectExternal'),
  sel(`MemberExpression[property.name='coerce']`, '§3.2.3：禁止 z.coerce'),
  sel(`Literal[value='coerce']`, '§3.2.3：禁止 z.coerce'),
  sel(`ImportSpecifier[imported.name='coerce']`, '§3.2.3：禁止 z.coerce'),
  ...ALIAS_SYNTAX,
];

const RISKY_ATTR = '/^(src|href|srcset|poster|data|action|formaction|ping|xlink:href|style|on.*)$/i';
const RISKY_PROP = '/^(src|href|srcset|action|cssText|innerHTML|outerHTML|style|adoptedStyleSheets)$/';
const CSS_FETCH = String.raw`/url\s*\(|@import|image-set\s*\(/i`;

/** §3.2.4、§3.2.5：content script 專用。 */
const CONTENT_SYNTAX = [
  sel(
    `CallExpression[callee.property.name='createElement']:not([arguments.0.value=/^(div|span|button|style)$/])`,
    '§3.2.5：content script 只能建立 div、span、button、style',
  ),
  sel(
    `CallExpression[callee.property.name='createElementNS']:not([arguments.1.value=/^(svg|path|circle|rect|g)$/])`,
    '§3.2.5：content script 的 SVG 只能用 svg、path、circle、rect、g',
  ),
  sel(
    `CallExpression[callee.property.name='setAttribute']:not([arguments.0.type='Literal'])`,
    '§3.2.5：setAttribute 的屬性名稱必須是字面值',
  ),
  sel(`CallExpression[callee.property.name='setAttribute'][arguments.0.value=${RISKY_ATTR}]`, '§3.2.5：禁止設定會載入資源或執行程式的屬性'),
  // setAttributeNS 的屬性名稱是第 2 個參數
  sel(
    `CallExpression[callee.property.name='setAttributeNS']:not([arguments.1.type='Literal'])`,
    '§3.2.5：setAttributeNS 的屬性名稱必須是字面值',
  ),
  sel(
    `CallExpression[callee.property.name='setAttributeNS'][arguments.1.value=${RISKY_ATTR}]`,
    '§3.2.5：禁止設定會載入資源或執行程式的屬性',
  ),
  sel(
    `CallExpression[callee.property.name=/^(setAttributeNode(NS)?|createAttribute(NS)?|insertRule)$/]`,
    '§3.2.5：禁止 setAttributeNode／createAttribute／insertRule',
  ),
  sel(`AssignmentExpression[left.property.name=${RISKY_PROP}]`, '§3.2.5：禁止指派 src、href、style、cssText、innerHTML 等屬性'),
  sel(
    `AssignmentExpression[left.computed=true][left.property.value=${RISKY_PROP}]`,
    '§3.2.5：禁止指派 src、href、style、cssText、innerHTML 等屬性',
  ),
  // el.style.backgroundImage = 'url(...)' 也會以 DLsite 的身分發出請求；樣式一律寫在 badge-style.ts
  sel(`AssignmentExpression > MemberExpression.left[object.property.name='style']`, '§3.2.5：禁止直接改 element.style'),
  sel(`CallExpression[callee.property.name='setProperty']`, '§3.2.5：禁止 style.setProperty'),
  sel(`NewExpression[callee.name='CSSStyleSheet']`, '§3.2.5：禁止 new CSSStyleSheet'),
  sel(`Literal[value=${CSS_FETCH}]`, '§3.2.5：content script 的字串不能含 url(、@import、image-set('),
  sel(`TemplateElement[value.raw=${CSS_FETCH}]`, '§3.2.5：content script 的字串不能含 url(、@import、image-set('),
  // 事件處理屬性（onmessage、onclick…）一律不用；監聽只用 addEventListener
  sel(`AssignmentExpression[left.type='Identifier'][left.name=/^on[a-z]+$/]`, '§3.2.4：content script 不設定 on* 事件處理屬性'),
  sel(`AssignmentExpression[left.property.name=/^on[a-z]+$/]`, '§3.2.4：content script 不設定 on* 事件處理屬性'),
  // 用字串當屬性名稱會讓上面的名稱比對失效
  sel(
    `MemberExpression[computed=true][property.type='Literal'][property.raw=/^['"]/]`,
    '§3.2.5：content script 不用字串取屬性（obj["x"]）',
  ),
  sel(`MemberExpression[computed=true][property.type='TemplateLiteral']`, '§3.2.5：content script 不用字串取屬性（obj[`x`]）'),
  sel(`CallExpression[callee.property.name=/^(click|submit|requestSubmit|dispatchEvent|focus)$/]`, '§3.2.5：content script 不操作頁面元素'),
  sel(`MemberExpression[object.name=${CHROME}][property.name='storage']`, '§3.2.5：content script 禁止使用 storage'),
  sel(`CallExpression[callee.property.name='addEventListener'][arguments.0.value='message']`, '§3.2.4：content script 不監聽 message 事件'),
  sel(`CallExpression[callee.property.name='postMessage']`, '§3.2.4：content script 不使用 postMessage'),
  sel(`NewExpression[callee.name='CustomEvent']`, '§3.2.4：content script 不派送自訂 DOM 事件'),
  // v0.11（M2 審查）：上面靠名稱比對的規則可以用轉型、非 null 斷言或其他物件繞過，content script 一律不碰 storage
  sel(`MemberExpression[property.name='storage']`, '§3.2.5：content script 禁止使用 storage'),
  sel(`Literal[value='storage']`, '§3.2.5：content script 禁止使用 storage'),
  sel(`MemberExpression[property.name=${CHROME}]`, '§3.2.5：content script 直接用 chrome，不要經過 globalThis／window'),
  // 會以 DLsite 頁面的身分發出帶 cookie 請求的建構式
  sel(
    `NewExpression[callee.name=/^(Audio|Image|Option|FontFace|Worker|SharedWorker|Request|DOMParser|XMLHttpRequest|EventSource|WebSocket)$/]`,
    '§3.2.5：content script 不建立會載入資源的物件',
  ),
  sel(
    `CallExpression[callee.property.name=/^(createContextualFragment|insertAdjacentHTML)$/]`,
    '§3.2.1：禁止 createContextualFragment／insertAdjacentHTML',
  ),
  sel(`ImportExpression`, '§3.2.5：content script 不用動態 import'),
];

const syntax = (...groups) => ['error', ...groups.flat()];

// ---- no-restricted-globals ----
const NET_GLOBALS = [
  { name: 'XMLHttpRequest', message: '§3.4：對外請求只能用 apiGet' },
  { name: 'EventSource', message: '§3.4：對外請求只能用 apiGet' },
  { name: 'WebSocket', message: '§3.4：對外請求只能用 apiGet' },
];
/** §3.2.1：只有 lib/text.ts 例外。 */
const HTML_PARSE_GLOBAL = [{ name: 'DOMParser', message: HTML_PARSE_MESSAGE }];
const FETCH_GLOBAL = [{ name: 'fetch', message: '§3.4：對外請求只能用 lib/api/endpoints.ts 的 apiGet' }];
const NAV_GLOBALS = [
  { name: 'open', message: '§3.4：禁止 open()' },
  { name: 'location', message: '§3.4：禁止直接使用 location' },
  { name: 'navigation', message: '§3.4：禁止直接使用 navigation' },
];

/**
 * content script 專用（v0.11，M2 審查）：
 * - browser：Chrome 的 isolated world 沒有這個全域，頁面放 <form id="browser"> 就能蓋掉它（DOM clobbering），一律用 chrome。
 * - Reflect：Reflect.get(chrome, 'stor' + 'age') 能繞過名稱比對。
 */
const CONTENT_GLOBALS = [
  { name: 'browser', message: '§3.2.5：content script 用 chrome（browser 可以被頁面的 DOM 元素蓋掉）' },
  { name: 'Reflect', message: '§3.2.5：content script 不用 Reflect（會繞過名稱比對的規則）' },
];

// ---- no-restricted-properties ----
const NET_PROPS = [
  { object: 'navigator', property: 'sendBeacon', message: '§3.4：禁止 sendBeacon' },
  { object: 'window', property: 'fetch', message: '§3.4：對外請求只能用 apiGet' },
  { object: 'globalThis', property: 'fetch', message: '§3.4：對外請求只能用 apiGet' },
  { object: 'self', property: 'fetch', message: '§3.4：對外請求只能用 apiGet' },
  { object: 'document', property: 'write', message: '§3.2.1：禁止 document.write' },
  { object: 'document', property: 'writeln', message: '§3.2.1：禁止 document.writeln' },
  { object: 'Object', property: 'assign', message: '§3.2.3：禁止 Object.assign 合併外部資料' },
];
const DATE_PROPS = [{ object: 'Date', property: 'parse', message: '§5.5：日期請用 lib/dates.ts' }];

// ---- no-restricted-imports ----
const JSX_RUNTIME_PATHS = [
  { name: 'react/jsx-runtime', message: '§3.4：禁止直接呼叫 jsx()' },
  { name: 'react/jsx-dev-runtime', message: '§3.4：禁止直接呼叫 jsx()' },
];
/** §3.2.5 content script 可以 import 的模組（白名單以外一律禁止）。 */
const CONTENT_ALLOWED = 'ids|text|selectors|messages|zod-setup|api/endpoints|coupons/parse|dates|schema|badge-style';
const CONTENT_IMPORT_BASE = `(?!(?:(?:\\.\\.?/)+lib/|@/lib/)(?:${CONTENT_ALLOWED})$)(?!(?:\\.\\./)+content/[a-z-]+$)(?!zod$)(?!wxt/utils/define-unlisted-script$)`;
/** src/content/ 底下的檔案可以互相 import（./xxx）。 */
const CONTENT_IMPORT_REGEX = `^${CONTENT_IMPORT_BASE}(?!\\./[a-z-]+$)`;
/** 入口檔在 src/entrypoints/，./xxx 會指到 background 等其他入口，所以不允許（只能用 ../content/xxx）。 */
const CONTENT_ENTRY_IMPORT_REGEX = `^${CONTENT_IMPORT_BASE}`;

const CONTENT_ENTRY = 'src/entrypoints/dlsite-content.ts';
const CONTENT_FILES = [CONTENT_ENTRY, 'src/content/**/*.ts'];
/** §3.4 第 2 層：連結與會導覽的元素只能寫在 LINK_COMPONENTS 裡。 */
const LINK_MESSAGE = '§3.4：連結只能用 WorkLink／NavLink／ExportButton';
const FORBIDDEN_LINK_ELEMENTS = ['a', 'area', 'form', 'meta', 'link', 'base', 'iframe', 'object', 'embed'].map((element) => ({
  element,
  message: LINK_MESSAGE,
}));
const forbidDomProps = (names) => ['error', { forbid: names.map((propName) => ({ propName, message: '§3.4：禁止這個屬性' })) }];
const OTHER_LINK_PROPS = ['action', 'formAction', 'httpEquiv', 'xlinkHref', 'ping'];
/** §3.2.2：會載入外部資源的元素。作品圖片只能用 WorkImage（src 經過 normalizeImageUrl）。 */
const FORBIDDEN_IMAGE_ELEMENTS = ['img', 'picture', 'source', 'video', 'audio', 'image'].map((element) => ({
  element,
  message: '§3.2.2：圖片只能用 WorkImage',
}));
const IMAGE_COMPONENT = 'src/components/WorkImage.tsx';
const LINK_COMPONENTS = ['src/components/WorkLink.tsx', 'src/components/NavLink.tsx', 'src/components/ExportButton.tsx'];

export default tseslint.config(
  // .claude/：Claude Code 的工作資料夾與其他 session 的 worktree（不是專案程式碼）
  { ignores: ['.output/**', '.wxt/**', 'node_modules/**', 'tests/lint-fixtures/**', 'tests/e2e/.profile/**', '.claude/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },

  // ---- 擴充功能原始碼（src/）----
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { react, 'no-unsanitized': noUnsanitized },
    settings: { react: { version: '19.0' } },
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: {
      // §3.2.1
      'no-unsanitized/method': 'error',
      'no-unsanitized/property': 'error',
      'react/no-danger': 'error',
      // §3.4 第 2 層
      'react/forbid-elements': ['error', { forbid: [...FORBIDDEN_LINK_ELEMENTS, ...FORBIDDEN_IMAGE_ELEMENTS] }],
      'react/forbid-dom-props': forbidDomProps(['href', ...OTHER_LINK_PROPS]),
      'react/jsx-props-no-spreading': ['error', { html: 'enforce', custom: 'ignore' }],
      'no-restricted-imports': ['error', { paths: JSX_RUNTIME_PATHS }],
      // §3.4 第 3 層、§5.5、§3.2.3、§3.2.4
      'no-restricted-syntax': syntax(NAV_SYNTAX, BRAND_SYNTAX, DATE_SYNTAX, COMMON_SYNTAX, HTML_PARSE_SYNTAX),
      'no-restricted-globals': ['error', ...FETCH_GLOBAL, ...NET_GLOBALS, ...NAV_GLOBALS, ...HTML_PARSE_GLOBAL],
      'no-restricted-properties': ['error', ...NET_PROPS, ...DATE_PROPS],
    },
  },
  // 可以寫 <a href> 的三個元件（§3.4 第 2 層）：只放行 <a> 與 href，其他會導覽的元素、屬性與 <img> 照樣禁止
  {
    files: LINK_COMPONENTS,
    rules: {
      'react/forbid-elements': [
        'error',
        { forbid: [...FORBIDDEN_LINK_ELEMENTS.filter((f) => f.element !== 'a'), ...FORBIDDEN_IMAGE_ELEMENTS] },
      ],
      'react/forbid-dom-props': forbidDomProps(OTHER_LINK_PROPS),
    },
  },
  // 唯一可以寫 <img> 的元件（§3.2.2：src 一律經過 normalizeImageUrl）
  {
    files: [IMAGE_COMPONENT],
    rules: { 'react/forbid-elements': ['error', { forbid: FORBIDDEN_LINK_ELEMENTS }] },
  },
  // 唯一可以導覽的檔案
  {
    files: ['src/lib/nav.ts'],
    rules: { 'no-restricted-syntax': syntax(DATE_SYNTAX, COMMON_SYNTAX, HTML_PARSE_SYNTAX) },
  },
  // buildWorkUrl 產生品牌型別
  {
    files: ['src/lib/ids.ts'],
    rules: { 'no-restricted-syntax': syntax(NAV_SYNTAX, DATE_SYNTAX, COMMON_SYNTAX, HTML_PARSE_SYNTAX) },
  },
  // 唯一可以用 DOMParser 的檔案
  {
    files: ['src/lib/text.ts'],
    rules: {
      'no-restricted-syntax': syntax(NAV_SYNTAX, BRAND_SYNTAX, DATE_SYNTAX, COMMON_SYNTAX, TEXT_FILE_SYNTAX),
      'no-restricted-globals': ['error', ...FETCH_GLOBAL, ...NET_GLOBALS, ...NAV_GLOBALS],
    },
  },
  // 唯一可以解析日期字串的檔案
  {
    files: ['src/lib/dates.ts'],
    rules: {
      'no-restricted-syntax': syntax(NAV_SYNTAX, BRAND_SYNTAX, COMMON_SYNTAX, HTML_PARSE_SYNTAX),
      'no-restricted-properties': ['error', ...NET_PROPS],
    },
  },
  // 唯一可以呼叫 fetch 的檔案
  {
    files: ['src/lib/api/endpoints.ts'],
    rules: { 'no-restricted-globals': ['error', ...NET_GLOBALS, ...NAV_GLOBALS, ...HTML_PARSE_GLOBAL] },
  },
  // content script（§3.2.5）
  {
    files: CONTENT_FILES,
    rules: {
      'no-restricted-syntax': syntax(NAV_SYNTAX, BRAND_SYNTAX, DATE_SYNTAX, COMMON_SYNTAX, HTML_PARSE_SYNTAX, CONTENT_SYNTAX),
      'no-restricted-globals': ['error', ...FETCH_GLOBAL, ...NET_GLOBALS, ...NAV_GLOBALS, ...HTML_PARSE_GLOBAL, ...CONTENT_GLOBALS],
      'no-restricted-imports': [
        'error',
        {
          paths: JSX_RUNTIME_PATHS,
          patterns: [{ regex: CONTENT_IMPORT_REGEX, message: '§3.2.5：content script 只能 import 白名單內的模組' }],
        },
      ],
    },
  },
  {
    files: [CONTENT_ENTRY],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: JSX_RUNTIME_PATHS,
          patterns: [{ regex: CONTENT_ENTRY_IMPORT_REGEX, message: '§3.2.5：content script 只能 import 白名單內的模組' }],
        },
      ],
    },
  },
);
