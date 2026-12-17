const {
  boundaryOffsets,
  compareStrings,
  normalize,
} = require('../../../tools/parity/boundaries.mjs');
import {
  inspectSnapshot,
  convertRendered,
} from '../../../src/core/content/extractors/spaExtractor';

const sample = (text: string) => ({ text, boundaries: [5] });
const spaced = sample('Hello bright world');
const joined = sample('Hellobright world');

test.each([
  ['changed word', 'Hellobright earth'],
  ['deleted word', 'Hellobright'],
  ['swapped words', 'Helloworld bright'],
  ['missing word next to a boundary', 'Helloworld'],
  ['different spacing inside a run', 'Hellobri ght world'],
])('rejects %s', (_, text) => {
  expect(() => compareStrings(spaced, sample(text))).toThrow('text differs');
});

test('one space on the local side compares equal', () => {
  expect(compareStrings(spaced, joined)).toBe(spaced.text.length);
});

test('one space on the worker side compares equal', () => {
  expect(compareStrings(joined, spaced)).toBe(spaced.text.length);
});

test('normalization is idempotent and preserves every non-whitespace character', () => {
  const input = sample('  HelloBRIGHT\n\tworld!  ');
  const text = normalize(input);
  expect(text).toBe('Hello BRIGHT world!');
  expect(normalize({ ...input, text })).toBe(text);
  expect(compareStrings(input, input)).toBe(text.length);
});

test('DOM boundaries come from inline elements, including nested and styled ones', () => {
  const html = '<main>A<span>B<i>C</i></span>D<div style="display:inline">E</div>F</main>';
  const marked = convertRendered(inspectSnapshot(html, 4096, '~edge~'), true).textContent;
  const text = 'ABCDEF';
  const boundaries = boundaryOffsets(text, marked, '~edge~');
  expect(normalize({ text, boundaries })).toBe('A B C D E F');
  expect(() => boundaryOffsets('ABDEF', marked, '~edge~')).toThrow('cannot align');
});
