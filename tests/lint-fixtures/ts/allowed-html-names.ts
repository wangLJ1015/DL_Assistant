// @lint-as: src/lib/fixture.ts
// @expect: none
// 名稱相近但沒有解析 HTML 的寫法不能被擋
export function f(input: { html: string; parse: (s: string) => string }) {
  const { html, parse } = input;
  return parse(html);
}
