// @lint-as: src/lib/fixture.ts
// @expect: no-restricted-syntax
type D = { parseHTMLUnsafe(html: string): Document };
export const { parseHTMLUnsafe } = Document as unknown as D;
