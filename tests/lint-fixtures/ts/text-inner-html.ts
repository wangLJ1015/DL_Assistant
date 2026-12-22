// @lint-as: src/lib/text.ts
// @expect: no-restricted-syntax
export const f = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
