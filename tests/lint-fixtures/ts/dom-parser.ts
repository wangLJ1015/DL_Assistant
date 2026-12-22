// @lint-as: src/lib/fixture.ts
// @expect: no-restricted-syntax
export const t = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.textContent;
