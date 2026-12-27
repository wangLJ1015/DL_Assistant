// F7、F15 作品名稱的模糊搜尋。
import { describe, expect, it } from 'vitest';
import { __forTest, normalizeForSearch, searchTerms, searchWorks } from '../src/lib/search';

const work = (id: string, title: string) => ({ id, title });
const WORKS = [
  work('RJ01000001', '猫カフェ店員の休日'),
  work('RJ01000002', '【耳かき・吐息】ねこぐらし。異世界転生篇'),
  work('RJ01000003', '夜更かしラジオ 第三夜'),
  work('RJ01000004', 'Rainy Day ASMR ～雨の図書館～'),
  work('BJ00200005', '恋する歌声と龍の物語'),
];
const search = (query: string) => {
  const r = searchWorks(WORKS, query);
  return { ids: r.found.map((w) => Number(w.id.slice(-1))), similar: r.similar };
};
const exact = (...ids: number[]) => ({ ids, similar: false });
const similar = (...ids: number[]) => ({ ids, similar: true });

describe('normalizeForSearch', () => {
  it.each([
    ['ＡＳＭＲ', 'asmr'],
    ['ﾈｺｶﾌｪ', 'ねこかふぇ'],
    ['ガギグ ヴ', 'がぎぐゔ'],
    ['【耳かき・吐息】～!?', '耳かき吐息'],
    ['貓與龍的戀愛', '猫与竜的恋愛'],
    ['Vol.2', 'vol2'],
  ])('%s → %s', (from, to) => expect(normalizeForSearch(from)).toBe(to));

  it('every variant pair maps one character to a different one, without duplicates or chains', () => {
    const pairs = __forTest.VARIANTS.split(' ');
    for (const p of pairs) expect(Array.from(p), p).toHaveLength(2);
    expect(__forTest.TO_JAPANESE.size).toBe(pairs.length);
    for (const [from, to] of __forTest.TO_JAPANESE) {
      expect(from).not.toBe(to);
      expect(__forTest.TO_JAPANESE.has(to), `${from} → ${to} 又換成別的字`).toBe(false);
    }
  });
});

describe('searchTerms', () => {
  it('splits on half- and full-width spaces and drops terms that are only symbols', () => {
    const wide = String.fromCharCode(0x3000);
    expect(searchTerms(`  雨${wide}ASMR ！ `)).toEqual(['雨', 'asmr']);
    expect(searchTerms('・【】')).toEqual([]);
  });
});

describe('searchWorks', () => {
  it.each(['', '   ', '～'])('no usable keyword %j → everything, in the same order', (q) =>
    expect(search(q)).toEqual(exact(1, 2, 3, 4, 5)),
  );

  it.each([
    ['カフェ', exact(1)],
    ['かふぇ', exact(1)],
    ['ネコ', exact(2)],
    ['貓', exact(1)],
    ['戀 歌聲', exact(5)],
    ['竜', exact(5)],
    ['asmr 雨', exact(4)],
    ['雨 rainy', exact(4)],
    ['吐息ねこ', exact(2)],
    ['rj0100', exact(1, 2, 3, 4)],
    ['200005', exact(5)],
    ['Rainyday', exact(4)],
  ])('%s', (q, expected) => expect(search(q)).toEqual(expected));

  it.each([
    ['打錯一個字', '夜更かしラヂオ', similar(3)],
    ['少一個字', '異世界転篇', similar(2)],
    ['多一個字', 'rainny', similar(4)],
    ['中間隔著別的字', '猫店員', similar(1)],
    ['其中一個關鍵字打錯', 'asmr 図書棺雨', similar()],
  ])('%s：%s', (_, q, expected) => {
    const r = search(q);
    expect(r.ids).toEqual(expected.ids);
    expect(r.similar).toBe(expected.ids.length > 0);
  });

  it('similar works are listed only when nothing contains the keyword', () => {
    const works = [work('RJ01000001', 'ラジオの夜'), work('RJ01000002', '夜更かしラジヲ')];
    expect(searchWorks(works, '夜更かしラジヲ').found).toHaveLength(1);
    expect(searchWorks(works, '夜更かしラジオ')).toMatchObject({ found: [{ id: 'RJ01000002' }], similar: true });
  });

  it.each([
    ['小說', '小説家の隠れ家'],
    ['隱', '小説家の隠れ家'],
    ['惡魔 姬', '悪魔のお姫様'],
    ['畫', '画集 脱出編'],
    ['脫', '画集 脱出編'],
    ['水著', '水着の夏'],
    ['醫 說', '女医の説得'],
  ])('traditional %s finds %s', (q, title) => {
    const works = ['小説家の隠れ家', '悪魔のお姫様', '画集 脱出編', '水着の夏', '女医の説得'].map((t, i) => work(`RJ0100000${i}`, t));
    expect(searchWorks(works, q)).toMatchObject({ found: [{ title }], similar: false });
  });

  it('a short number is an episode number, not part of a work id', () => {
    const works = [work('RJ05000024', '催眠音声 1'), work('RJ05000012', '催眠音声 2')];
    expect(searchWorks(works, '催眠 2').found.map((w) => w.title)).toEqual(['催眠音声 2']);
    expect(searchWorks(works, '催眠音声 4').found).toEqual([]);
    expect(searchWorks(works, '0024').found).toHaveLength(1);
  });

  it.each(['犬', 'cat', 'xyz', '宇宙戦艦', 'RJ999'])('%s matches nothing', (q) => expect(search(q)).toEqual(exact()));

  it('short Latin keywords do not match scattered letters', () => {
    expect(searchWorks([work('RJ01000001', 'chocolate')], 'cat').found).toEqual([]);
  });

  it('stays fast for the longest query over a full tracking list', () => {
    const many = Array.from({ length: 1000 }, (_, i) => work(`RJ${String(i).padStart(8, '0')}`, 'あいうえお'.repeat(20)));
    const started = performance.now();
    searchWorks(many, 'かきくけこ'.repeat(20));
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
