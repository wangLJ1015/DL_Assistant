// @lint-as: src/lib/fixture.ts
// @expect: no-restricted-syntax
type E = { setHTMLUnsafe(html: string): void };
export const f = (el: E, html: string) => el['setHTMLUnsafe'](html);
