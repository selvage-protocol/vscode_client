/**
 * The document policy, on its own: line endings, the smallest change between two texts,
 * and the comparison that replaces an echo guard. All of it is pure, which is the point —
 * `npm run test:fast` runs these with no editor, no socket and no server.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  applyChange,
  diff,
  hasCarriageReturn,
  matchesReplica,
  render,
  toBufferOffset,
  toCrdt,
  toReplicaOffset,
} from '../src/bridge/editing.ts';

/**
 * The positions in `text` that hold unpaired surrogate code units rather than Unicode scalar
 * values. This oracle walks code units independently of the production Unicode-mode regexp.
 */
function loneSurrogates(text: string): number[] {
  const found: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        index += 1;
      } else {
        found.push(index);
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      found.push(index);
    }
  }
  return found;
}

/** Whether `offset` is between the two code units of one astral character in `text`. */
function splitsPair(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) {
    return false;
  }
  const high = text.charCodeAt(offset - 1);
  const low = text.charCodeAt(offset);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

/**
 * Everything wrong with a change between well-formed texts: it must reproduce the target,
 * keep both boundaries outside surrogate pairs, carry no lone surrogates and give up no more
 * common context than necessary.
 */
function faults(from: string, to: string): string[] {
  const change = diff(from, to);
  const endTo = change.start + change.text.length;
  const found: string[] = [];
  if (applyChange(from, change) !== to) found.push('does not reproduce the second text');
  if (change.text !== to.slice(change.start, endTo)) found.push('text is not from the second text');
  if (splitsPair(from, change.start)) found.push('start inside a character of the first text');
  if (splitsPair(from, change.end)) found.push('end inside a character of the first text');
  if (splitsPair(to, change.start)) found.push('start inside a character of the second text');
  if (splitsPair(to, endTo)) found.push('text ends inside a character of the second text');
  if (loneSurrogates(change.text).length > 0) found.push('text holds a lone surrogate');
  if (change.text.length > 0) {
    if (
      change.start < change.end &&
      from[change.start] === to[change.start] &&
      !splitsPair(from, change.start + 1) &&
      !splitsPair(to, change.start + 1)
    ) {
      found.push('start could have been one code unit later');
    }
    if (
      change.end > change.start &&
      from[change.end - 1] === to[endTo - 1] &&
      !splitsPair(from, change.end - 1) &&
      !splitsPair(to, endTo - 1)
    ) {
      found.push('end could have been one code unit earlier');
    }
  }
  return found;
}

/** A deterministic source of numbers in [0, 1), so the property below is the same every run. */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

test('the replica holds LF, and a document renders with its own line endings', () => {
  assert.equal(toCrdt('a\r\nb\r\n'), 'a\nb\n');
  assert.equal(toCrdt('a\nb\n'), 'a\nb\n');
  assert.equal(toCrdt(''), '');
  // A lone CR is not a line ending an editor here produces, and inventing one would edit a
  // document the user cannot see changed.
  assert.equal(toCrdt('a\rb'), 'a\rb');

  assert.equal(render('a\nb\n', '\n'), 'a\nb\n');
  assert.equal(render('a\nb\n', '\r\n'), 'a\r\nb\r\n');
  assert.equal(render('', '\r\n'), '');

  // The round trip a CRLF document lives in: its buffer keeps CRLF, the replica never sees
  // one, and the difference does not make the buffer look like a change.
  const buffer = 'line one\r\nline two\r\n';
  assert.equal(render(toCrdt(buffer), '\r\n'), buffer);
  assert.equal(matchesReplica(buffer, toCrdt(buffer)), true);
});

test('a diff replaces only what differs, wherever it is', () => {
  assert.deepEqual(diff('abc', 'abc'), { start: 0, end: 0, text: '' });
  assert.deepEqual(diff('abc', 'abd'), { start: 2, end: 3, text: 'd' });
  assert.deepEqual(diff('abc', 'abc def'), { start: 3, end: 3, text: ' def' });
  assert.deepEqual(diff('abc def', 'abc'), { start: 3, end: 7, text: '' });
  assert.deepEqual(diff('', 'whole'), { start: 0, end: 0, text: 'whole' });
  assert.deepEqual(diff('whole', ''), { start: 0, end: 5, text: '' });
  assert.deepEqual(diff('aaa', 'aaaa'), { start: 3, end: 3, text: 'a' });
  assert.deepEqual(diff('aaaa', 'aaa'), { start: 3, end: 4, text: '' });

  // A change in the middle leaves both ends alone: this is what keeps a remote edit from
  // collapsing undo granularity or resetting folding.
  const from = 'one\ntwo\nthree\nfour\n';
  const to = 'one\ntwo\nTHREE\nfour\n';
  const change = diff(from, to);
  assert.deepEqual(change, { start: 8, end: 13, text: 'THREE' });
  assert.equal(applyChange(from, change), to);
});

test('a change is never cut through the middle of a surrogate pair', () => {
  // Two astral characters that share a high surrogate leave the boundary between the halves,
  // and the change carried the low surrogate on its own — `{"start":2,"end":3,"text":"\ude00"}`
  // — which a strict decoder (`vim.json.decode`) refuses. The range gives up one code unit
  // at each end instead, so the change is still an edit an editor can make.
  assert.deepEqual(diff('a\u{1F601}b\n', 'a\u{1F600}b\n'), { start: 1, end: 3, text: '\u{1F600}' });
  // The same character at the start of a text, at its end, and two of them together.
  assert.deepEqual(diff('\u{1F601}x', '\u{1F600}x'), { start: 0, end: 2, text: '\u{1F600}' });
  assert.deepEqual(diff('x\u{1F601}', 'x\u{1F600}'), { start: 1, end: 3, text: '\u{1F600}' });
  assert.deepEqual(diff('a\u{1F601}\u{1F601}b', 'a\u{1F600}\u{1F600}b'), {
    start: 1,
    end: 5,
    text: '\u{1F600}\u{1F600}',
  });
  // An insertion next to one, and a deletion of one: the boundary moves at both ends, then
  // at neither, because the range already covers the whole character.
  assert.deepEqual(diff('a\u{1F600}b', 'a\u{1F601}\u{1F600}b'), { start: 1, end: 3, text: '\u{1F601}\u{1F600}' });
  assert.deepEqual(diff('a\u{1F600}\u{1F601}b', 'a\u{1F600}b'), { start: 3, end: 5, text: '' });
  // Shared low surrogates exercise the suffix boundary as well as the shared-high prefix.
  assert.deepEqual(diff('a\u{10000}b', 'a\u{10400}b'), { start: 1, end: 3, text: '\u{10400}' });
  assert.deepEqual(diff('a\u{1F600}b', 'a\u{1F600}b'), { start: 0, end: 0, text: '' });
});

test('every pair of texts over a small alphabet is rejected or gets a whole-character change', () => {
  // Individual halves also combine into valid pairs: judge the completed strings, not symbols.
  const symbols = ['a', 'b', '\u{1F600}', '\u{1F601}', '\ud83d', '\ude00'];
  const texts = [''];
  for (let length = 1; length <= 3; length += 1) {
    const build = (prefix: string, left: number): void => {
      if (left === 0) {
        texts.push(prefix);
        return;
      }
      for (const symbol of symbols) {
        build(prefix + symbol, left - 1);
      }
    };
    build('', length);
  }
  assert.equal(texts.length, 259, 'the sweep is smaller than it reads');
  for (const from of texts) {
    for (const to of texts) {
      if (loneSurrogates(from).length > 0 || loneSurrogates(to).length > 0) {
        assert.throws(() => diff(from, to), RangeError, `${JSON.stringify(from)} → ${JSON.stringify(to)}`);
      } else {
        assert.deepEqual(faults(from, to), [], `${JSON.stringify(from)} → ${JSON.stringify(to)}`);
      }
    }
  }
});

test('random pairs of texts, astral characters included, get a whole-character change', () => {
  // The sweep is small and exhaustive; this is long and sampled, and half of the pairs are a
  // mutated copy of the other text — a shared context is where a boundary falls inside a
  // character. A seed rather than a clock, so a failure is a case anyone can rerun.
  const symbols = ['a', 'b', ' ', '\n', 'é', '日', '\u{1F600}', '\u{1F601}', '\u{1F603}', '\u{1F680}', '\u{1F9F5}', '𝔘', '𝕏'];
  const random = lcg(0x5e1a9e);
  const pick = (): string => symbols[Math.floor(random() * symbols.length)] ?? 'a';
  const make = (length: number): string[] => Array.from({ length }, () => pick());
  let pairs = 0;
  for (let round = 0; round < 2000; round += 1) {
    const parts = make(1 + Math.floor(random() * 24));
    let other: string[];
    if (round % 2 === 0) {
      other = [...parts];
      const edits = 1 + Math.floor(random() * 3);
      for (let edit = 0; edit < edits; edit += 1) {
        const at = Math.floor(random() * (other.length + 1));
        const kind = random();
        if (kind < 0.4) other.splice(at, 0, pick());
        else if (kind < 0.7) other.splice(at, 1);
        else if (at < other.length) other[at] = pick();
      }
    } else {
      other = make(1 + Math.floor(random() * 24));
    }
    const from = parts.join('');
    const to = other.join('');
    pairs += 1;
    assert.deepEqual(faults(from, to), [], `${JSON.stringify(from)} → ${JSON.stringify(to)}`);
  }
  assert.equal(pairs, 2000);
});

test('diff refuses malformed UTF-16 in either input, including equal malformed texts', () => {
  const malformed = [
    '\ud800', '\udbff', '\udc00', '\udfff',
    'a\ud83db\n', '\ude00suffix', 'prefix\ud83d',
    '\ud83d\ud83d', '\ude00\ud83d', 'a\ud83d' + '\u{1F600}b',
  ];
  for (const text of malformed) {
    for (const [from, to] of [[text, 'valid'], ['valid', text], [text, text], [text, `${text}!`]]) {
      assert.throws(() => diff(from, to), {
        name: 'RangeError',
        message: 'cannot diff text containing an unpaired UTF-16 surrogate',
      });
    }
  }
});

test('a buffer that already holds the replica is not a change, in either line ending', () => {
  assert.equal(matchesReplica('a\n', 'a\n'), true);
  assert.equal(matchesReplica('a\r\n', 'a\n'), true);
  assert.equal(matchesReplica('a\n', 'a'), false);
  assert.equal(matchesReplica('', ''), true);
});

test('a buffer offset maps onto the replica and back, CRLF included', () => {
  const buffer = 'line one\r\nline two\r\n';
  const replica = toCrdt(buffer);
  assert.equal(replica.length, 18);
  assert.equal(buffer.length, 20);

  // Every replica offset round-trips, which is what a caret placed and then read back does.
  for (let offset = 0; offset <= replica.length; offset += 1) {
    assert.equal(toReplicaOffset(buffer, toBufferOffset(buffer, offset)), offset);
  }
  assert.equal(toReplicaOffset(buffer, 10), 9, 'the caret after the first line break');
  assert.equal(toReplicaOffset(buffer, 20), 18, 'the caret at end of file is the replica end');
  assert.equal(toBufferOffset(buffer, 9), 10);
  assert.equal(toBufferOffset(buffer, 18), 20);

  // LF is the identity, so an LF document is not taxed by the conversion.
  assert.equal(toReplicaOffset('abc', 2), 2);
  assert.equal(toBufferOffset('abc', 2), 2);
  assert.equal(toReplicaOffset('', 0), 0);
  assert.equal(toBufferOffset('', 0), 0);
});

test('an offset conversion told a document has no carriage return is the loop\'s own answer', () => {
  // `hasCarriageReturn` is what a caller that has already looked at the whole buffer passes
  // down, and the conversion then has no loop to run. The answer it gives has to be the
  // answer the loop gives: a mixed document, a lone `\r`, astral characters and an empty one.
  const mixed = 'one\r\ntwo\nthree\rfour\r\n\u{1f600}five\n';
  const cases = [mixed, mixed.replaceAll('\r', ''), 'a\rb\r\nc', '', '\r\n\r\n', 'no endings at all'];
  for (const text of cases) {
    const carriageReturn = hasCarriageReturn(text);
    assert.equal(carriageReturn, text.indexOf('\r') !== -1, JSON.stringify(text));
    for (let offset = 0; offset <= text.length; offset += 1) {
      assert.equal(
        toReplicaOffset(text, offset, carriageReturn),
        toReplicaOffset(text, offset),
        `toReplicaOffset(${JSON.stringify(text)}, ${offset})`,
      );
      assert.equal(
        toBufferOffset(text, offset, carriageReturn),
        toBufferOffset(text, offset),
        `toBufferOffset(${JSON.stringify(text)}, ${offset})`,
      );
    }
  }
  // A document with no `\r` in it: every offset is its own, no code unit moves.
  assert.equal(hasCarriageReturn('one\ntwo\n'), false);
  assert.equal(toReplicaOffset('one\ntwo\n', 7, false), 7);
  assert.equal(toBufferOffset('one\ntwo\n', 7, false), 7);
  assert.equal(toReplicaOffset('', 0, false), 0);
  assert.equal(toBufferOffset('', 0, false), 0);
  // Past the end of the text is the end of the text, and before its start is its start —
  // the two bounds the loop cannot walk beyond.
  assert.equal(toReplicaOffset('one\n', 99, false), 4);
  assert.equal(toBufferOffset('one\n', 99, false), 4);
  assert.equal(toReplicaOffset('one\n', -3, false), 0);
  assert.equal(toBufferOffset('one\n', -3, false), 0);
});

test('offset conversions interleaved between buffers answer for the buffer given', () => {
  // The CRLF index behind the conversions is kept for one buffer at a time, so converting
  // against a second buffer and coming back must not carry the first buffer's pairs across.
  const first = 'one\r\ntwo\r\nthree\r\n';
  const second = 'x\r\nyy\r\nzzzz\r\n';
  for (let round = 0; round < 3; round += 1) {
    for (const buffer of [first, second, first, second.slice(0), first]) {
      const pairs = buffer.split('\r\n').length - 1;
      for (let offset = 0; offset <= buffer.length; offset += 1) {
        const replica = offset - (buffer.slice(0, offset).split('\r\n').length - 1);
        assert.equal(
          toReplicaOffset(buffer, offset, true),
          replica,
          `toReplicaOffset(${JSON.stringify(buffer)}, ${offset})`,
        );
      }
      for (let replica = 0; replica <= buffer.length - pairs; replica += 1) {
        assert.equal(
          toReplicaOffset(buffer, toBufferOffset(buffer, replica, true), true),
          replica,
          `round trip at replica offset ${replica} in ${JSON.stringify(buffer)}`,
        );
      }
    }
  }
});
test('a cold buffer-direction conversion near the start does not need the next pair', () => {
  // Nothing has indexed this buffer: the first pair counts toward a replica offset of 2,
  // the pair after the long line does not, and the answer must not wait on finding it.
  const buffer = '\r\n' + 'a'.repeat(5000) + '\r\ntail\r\n';
  assert.equal(toBufferOffset(buffer, 2, true), 3);
  assert.equal(toBufferOffset(buffer, 1, true), 2);
  assert.equal(toBufferOffset(buffer, 3, true), 4);
});
test('conversions around a long line between sparse pairs resume correctly', () => {
  // The index searches only the prefix a conversion reads, so a near-start conversion
  // does not need the pair after the long line. Asking further afterwards, against the
  // same buffer, must still find that pair and answer for the whole text.
  const replicaOf = (buffer: string, offset: number) =>
    offset - (buffer.slice(0, offset).split('\r\n').length - 1);
  for (const buffer of ['\r\n' + 'a'.repeat(5000) + '\r\ntail\r\n', 'a'.repeat(5000) + '\r\ntail']) {
    for (const offset of [0, 1, 2, 3, 4, 100, 5002, 5003, 5004, buffer.length]) {
      assert.equal(toReplicaOffset(buffer, offset, true), replicaOf(buffer, offset), `toReplicaOffset(${offset})`);
    }
    const pairs = buffer.split('\r\n').length - 1;
    for (let replica = 0; replica <= buffer.length - pairs; replica += 1) {
      assert.equal(
        toReplicaOffset(buffer, toBufferOffset(buffer, replica, true), true),
        replica,
        `round trip at replica offset ${replica}`,
      );
    }
    assert.equal(toBufferOffset(buffer, buffer.length - pairs, true), buffer.length);
  }
});
test('an offset conversion told there is no carriage return does not read the text again', () => {
  // The whole point of the answer being passed down: a caller that has already looked at the
  // buffer is not made to look at it again, one code unit at a time, per endpoint per peer.
  // A text that throws when it is read is what says the conversion read nothing.
  const reads: string[] = [];
  const unreadable: Record<string, unknown> = { length: 5 };
  for (let index = 0; index < 5; index += 1) {
    Object.defineProperty(unreadable, String(index), {
      get() {
        reads.push(String(index));
        return 'x';
      },
    });
  }
  Object.defineProperty(unreadable, 'indexOf', {
    value: () => {
      reads.push('indexOf');
      return -1;
    },
  });
  assert.equal(toReplicaOffset(unreadable as unknown as string, 3, false), 3);
  assert.equal(toBufferOffset(unreadable as unknown as string, 3, false), 3);
  assert.deepEqual(reads, [], 'the conversion scanned a text it was told needed no scan');
});
