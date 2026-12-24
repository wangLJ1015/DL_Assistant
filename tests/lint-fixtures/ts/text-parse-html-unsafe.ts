// @lint-as: src/lib/text.ts
// @expect: no-restricted-syntax
type D = { parseHTMLUnsafe(html: string): Document };
export const f = (html: string) => (Document as unknown as D).parseHTMLUnsafe(html).body.textContent;
