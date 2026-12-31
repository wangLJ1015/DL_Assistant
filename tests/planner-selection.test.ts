import { describe, expect, it } from 'vitest';
import { loadSelection, saveSelection } from '../src/entrypoints/planner/selection';

const EMPTY = { selected: [], manual: [] };
const id = (n: number) => `RJ${String(3_000_000 + n).padStart(8, '0')}`;
const from = (value: string | null) => loadSelection({ getItem: () => value });

describe('planner selection kept while moving between pages (F15, v0.40)', () => {
  it('reads back what was saved', () => {
    let saved = '';
    const selection = { selected: [id(1), id(2)], manual: [id(2)] };
    saveSelection(selection, { setItem: (_key, value) => void (saved = value) });
    expect(from(saved)).toEqual(selection);
  });

  it.each([null, '', '{', 'null', '[]', '1', '{"selected":"RJ01014447"}'])('starts empty with %s', (raw) => {
    expect(from(raw)).toEqual(EMPTY);
  });

  it('drops invalid ids and duplicates, and keeps the limit of 15', () => {
    const many = Array.from({ length: 20 }, (_, i) => id(i));
    expect(from(JSON.stringify({ selected: ['https://evil.example/', 1, id(1), id(1)], manual: [null, id(3)] }))).toEqual({
      selected: [id(1)],
      manual: [id(3)],
    });
    expect(from(JSON.stringify({ selected: many })).selected).toEqual(many.slice(0, 15));
  });

  it('does not throw when the storage is unavailable', () => {
    const fail = () => {
      throw new Error('denied');
    };
    expect(loadSelection({ getItem: fail })).toEqual(EMPTY);
    expect(() => saveSelection(EMPTY, { setItem: fail })).not.toThrow();
  });
});
