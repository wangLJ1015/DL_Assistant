// @lint-as: src/content/fixture.ts
// @expect: none
// 徽章用到的寫法（§3.2.5）：closed shadow root、常數樣式、SVG 走勢線、isTrusted 點擊。
import { BADGE_STYLE } from '../lib/badge-style';
import { workIdFromUrl } from '../lib/ids';
export function badge(d: string, onClick: () => void) {
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = BADGE_STYLE;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 200 48');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  svg.append(path);
  const button = document.createElement('button');
  button.addEventListener('click', (e) => {
    if (e.isTrusted) onClick();
  });
  root.append(style, svg, button);
  return workIdFromUrl(document.URL) ? host : undefined;
}
