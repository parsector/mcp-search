import assert from 'node:assert/strict';

// Count non-whitespace UTF-16 units so offsets survive whitespace folding.
// The marked DOM is only an index. Never substitute its text for either sample.
export function boundaryOffsets(text, marked, marker) {
  const runs = marked.split(marker).map(run => run.replace(/\s/gu, ''));
  assert.ok(runs.join('') === text.replace(/\s/gu, ''), 'cannot align inline boundaries');
  let offset = 0;
  return runs.slice(0, -1).map(run => (offset += run.length));
}

export function normalize({ text, boundaries }) {
  assert.ok(Array.isArray(boundaries), 'missing inline boundary map');
  const edges = new Set(boundaries);
  let offset = 0;
  return text
    .replace(/\S/gu, char => {
      const prefix = edges.has(offset) ? ' ' : '';
      offset += char.length;
      return prefix + char;
    })
    .replace(/\s+/gu, ' ')
    .trim();
}

export function compareStrings(local, worker) {
  const left = normalize(local);
  const right = normalize(worker);
  assert.ok(left && right);
  if (left !== right) {
    let i = 0;
    while (left[i] === right[i]) i++;
    throw new Error('text differs at ' + i);
  }
  return left.length;
}
