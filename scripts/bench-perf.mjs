// Performance bench for CRLF offset conversion, the bridge work that runs per
// caret report and remote cursor. Dependency free beyond this repo's own
// sources.
//
// Run with: node scripts/bench-perf.mjs
//
// The case checks its result before timing the runs that count. The reported
// time is the median of the timed runs with one warmup run before them.

import assert from 'node:assert/strict';
import { toReplicaOffset, toBufferOffset } from '../src/bridge/editing.ts';

function median(times) {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function bench(name, runs, fn) {
  const expected = await fn();
  const times = [];
  for (let run = 0; run <= runs; run += 1) {
    const start = performance.now();
    const value = await fn();
    const elapsed = performance.now() - start;
    assert.equal(value, expected, `${name}: result changed between runs`);
    if (run > 0) times.push(elapsed);
  }
  console.log(`${name}: median ${median(times).toFixed(2)} ms over ${runs} runs`);
  return median(times);
}

// --- CRLF offset conversion over a large buffer ---------------------------
// 15000 CRLF lines, about 0.93 MB. The bridge converts two offsets per
// caret report and two per remote cursor, always against the same buffer
// snapshot, so this case converts 400 offsets in each direction against
// one buffer, the way a burst of presence reports does.
const CRLF_LINE = 'const value = someFunction(argument1, argument2); // comment\r\n';
const crlfDoc = CRLF_LINE.repeat(15000);
const OFFSETS = [];
for (let i = 0; i < 400; i += 1) OFFSETS.push(Math.floor((crlfDoc.length * i) / 400));
assert.equal(toReplicaOffset(crlfDoc, CRLF_LINE.length, true), CRLF_LINE.length - 1);
assert.equal(toBufferOffset(crlfDoc, CRLF_LINE.length - 1, true), CRLF_LINE.length);
assert.equal(toReplicaOffset(crlfDoc, crlfDoc.length, true), crlfDoc.length - 15000);

await bench(`crlf-offsets (${crlfDoc.length} chars, 400 offsets each direction)`, 5, () => {
  let sum = 0;
  for (const offset of OFFSETS) {
    sum += toReplicaOffset(crlfDoc, offset, true);
    sum += toBufferOffset(crlfDoc, offset, true);
  }
  return sum;
});
console.log('bench done');
