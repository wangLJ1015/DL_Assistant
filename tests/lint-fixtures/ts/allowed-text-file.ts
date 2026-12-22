// @lint-as: src/lib/text.ts
// @expect: none
export function f(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const el of doc.querySelectorAll('script, style')) el.remove();
  return doc.body.textContent;
}
