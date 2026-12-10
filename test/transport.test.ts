/**
 * The inbound message bound holds for every socket factory, not only the Node one.
 *
 * `ws` enforces `MAX_INBOUND_MESSAGE_BYTES` as its `maxPayload`, but a browser socket has no
 * such option, so a factory that hands the engine a bare `WebSocket` would deliver a message
 * of any size. The bound is therefore judged in `openSocket`, before delivery, and a message
 * over it ends the socket the way `ws` would have.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MAX_INBOUND_MESSAGE_BYTES, openSocket } from '../src/engine/transport.ts';
import { ControlledSocket } from './helpers/controlled-socket.ts';

function rig() {
  const socket = new ControlledSocket();
  const received = { text: [] as string[], binary: [] as Uint8Array[], closes: 0 };
  const opened = openSocket(
    'ws://example.invalid/session',
    {
      onText: (text) => received.text.push(text),
      onBinary: (bytes) => received.binary.push(bytes),
      onClose: () => {
        received.closes += 1;
      },
      onError: () => {},
    },
    () => socket,
  );
  socket.open();
  return { socket, received, opened };
}

test('a binary message over the bound is not delivered and ends the socket', async () => {
  const { socket, received, opened } = rig();
  await opened;
  socket.deliverBinary(new Uint8Array(MAX_INBOUND_MESSAGE_BYTES + 1));
  assert.equal(received.binary.length, 0);
  assert.equal(socket.closes, 1);
});

test('a text message over the bound in bytes is not delivered and ends the socket', async () => {
  const { socket, received, opened } = rig();
  await opened;
  // Four UTF-8 bytes per character, so the byte count crosses the bound at a quarter of
  // its characters: counting characters would let this through.
  socket.deliver('😀'.repeat(MAX_INBOUND_MESSAGE_BYTES / 4 + 1));
  assert.equal(received.text.length, 0);
  assert.equal(socket.closes, 1);
});

test('a message at the bound is delivered', async () => {
  const { socket, received, opened } = rig();
  await opened;
  socket.deliverBinary(new Uint8Array(MAX_INBOUND_MESSAGE_BYTES));
  assert.equal(received.binary.length, 1);
  assert.equal(socket.closes, 0);
});
