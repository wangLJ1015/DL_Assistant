// §3.2.1 htmlToText。Node 沒有 DOMParser，用 linkedom 代替：測的是 htmlToText 自己的步驟（移除元素、補空白、截斷），
// 不是 Chrome 的 HTML 解析器；真的 Chrome 由 verify:m7 測。
import { DOMParser as LinkedomParser } from 'linkedom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { htmlToText, normalizeSpaces } from '../src/lib/text';

beforeEach(() => {
  vi.stubGlobal(
    'DOMParser',
    class {
      parseFromString(html: string, type: string) {
        expect(type).toBe('text/html');
        // linkedom 不會自動補 <html><body>
        return new LinkedomParser().parseFromString(`<!doctype html><html><head></head><body>${html}</body></html>`, 'text/html');
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('htmlToText (§3.2.1)', () => {
  it.each<[string, string, string]>([
    ['plain text', '割引中の作品にも適用出来ます', '割引中の作品にも適用出来ます'],
    [
      'adjacent blocks and <br> do not stick together',
      '<p>一行目<br>二行目</p><p>三行目</p><ul><li>a</li><li>b</li></ul>',
      '一行目 二行目 三行目 a b',
    ],
    ['a link keeps only its text', '<a href="javascript:alert(1)">詳細</a>', '詳細'],
    ['whitespace is collapsed', ' a　\n\n b ', 'a b'],
    ['nothing', '', ''],
  ])('%s', (_, html, want) => expect(htmlToText(html, 2000)).toBe(want));

  it.each(['script', 'style', 'template', 'noscript', 'iframe', 'object'])('drops the content of <%s>', (tag) => {
    expect(htmlToText(`前<${tag}>SECRET</${tag}>後`, 2000)).not.toContain('SECRET');
  });

  it('truncates by code point, and only parses the first 100,000 characters', () => {
    expect(htmlToText('😀'.repeat(10), 3)).toBe('😀😀😀');
    expect(htmlToText(`${' '.repeat(100_000)}late`, 2000)).toBe('');
  });

  it('normalizeSpaces handles full-width spaces and newlines', () => {
    expect(normalizeSpaces('　a \r\n　b　')).toBe('a b');
  });
});
