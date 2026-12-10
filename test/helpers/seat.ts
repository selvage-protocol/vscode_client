/**
 * The extension-window setups the bundle suites each used to spell out: a room a
 * source engine hosts, the bundle activated in its own storage, and a guest
 * landed on the room's mirror. One copy, so a change to how a window is staged
 * lands in one place.
 */

import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { loadBundle, landStashedJoin, testStoragePath } from './bundle.ts';
import type { LoadedExtension } from './bundle.ts';
import { FakeServer } from './fake-server.ts';
import { LiveSession } from './live-session.ts';
import type { LiveOptions } from './live-session.ts';
import { TEST_KEEPALIVE } from './session.ts';
import { waitFor } from './wait.ts';

/** The bundle, activated, with its recorded state cleared and its own storage. */
export function activated(t: TestContext): { bundle: LoadedExtension; storage: string } {
  const bundle = loadBundle();
  bundle.stub.reset();
  const storage = testStoragePath(t);
  bundle.activate({
    subscriptions: [],
    globalState: bundle.stub.globalState,
    globalStorageUri: bundle.stub.Uri.file(storage),
  });
  t.after(() => {
    bundle.deactivate();
  });
  return { bundle, storage };
}

/** A fake server on the fast test clocks, stopped when the test ends. */
export async function testServer(t: TestContext): Promise<FakeServer> {
  const server = await FakeServer.start({ keepalive: { ...TEST_KEEPALIVE } });
  t.after(async () => {
    await server.stop();
  });
  return server;
}

/** The join a guest acts out and the landing that follows it, as one step. */
export async function joinGuest(
  bundle: LoadedExtension,
  storage: string,
  invite: string,
  roomId: string,
  extraConfig: Record<string, unknown> = {},
): Promise<void> {
  await bundle.stub.commands.executeCommand('selvage.join', { invite, displayName: 'Bob' });
  await landStashedJoin(bundle, storage, roomId, 'Bob', extraConfig);
}

export interface HostedRoom {
  server: FakeServer;
  host: LiveSession;
  invite: string;
  roomId: string;
}

/**
 * A fake server and a host engine `Ada` in a room over it: `paths` opened (the
 * listing names them), `texts` inserted where given. `makeOptions` sees the
 * server, for the suites whose host options name its base URL.
 */
export async function hostedRoom(
  t: TestContext,
  paths: readonly string[] = [],
  texts: Record<string, string> = {},
  makeOptions: (server: FakeServer) => LiveOptions = () => ({}),
): Promise<HostedRoom> {
  const server = await FakeServer.start({ keepalive: { ...TEST_KEEPALIVE } });
  t.after(async () => {
    await server.stop();
  });
  const host = await LiveSession.host(server.wsBase, 'Ada', makeOptions(server));
  t.after(async () => {
    await host.disconnect();
  });
  for (const path of paths) {
    await host.open(path);
  }
  for (const [path, text] of Object.entries(texts)) {
    host.insert(path, 0, text);
  }
  const invite = host.inviteUrl();
  assert.ok(invite !== undefined, 'the host was given no invite link');
  return { server, host, invite, roomId: host.session().roomId };
}

/** A guest window in `bundle`: the join stashes the invite, the landing stages the reload. */
export async function joinAs(
  t: TestContext,
  invite: string,
  roomId: string,
  displayName = 'Bob',
): Promise<{ bundle: LoadedExtension; storage: string; root: string }> {
  const { bundle, storage } = activated(t);
  await bundle.stub.commands.executeCommand('selvage.join', { invite, displayName });
  const root = await landStashedJoin(bundle, storage, roomId, displayName);
  return { bundle, storage, root };
}

/** Another engine in the room, named `name`, with its caret at `at` in `path`. */
export async function peerAt(
  t: TestContext,
  invite: string,
  name: string,
  path: string,
  text: string,
  at: number,
  options: LiveOptions,
): Promise<LiveSession> {
  const peer = await LiveSession.join(invite, name, options);
  t.after(async () => {
    await peer.disconnect();
  });
  await peer.open(path);
  await waitFor(`the peer replica to hold ${path}`, () =>
    peer.text(path) === text ? true : false,
  );
  peer.setSelection(path, { anchor: at, head: at });
  return peer;
}
