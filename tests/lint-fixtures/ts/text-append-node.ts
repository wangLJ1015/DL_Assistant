// @lint-as: src/lib/text.ts
// @expect: no-restricted-syntax
export function f(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  document.body.append(doc.body);
}
