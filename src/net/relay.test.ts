import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PUBLIC_STUN_SERVERS,
  parseIceServersJson,
  resolveGuestIceServers,
  resolveHostIceConfig,
} from './relay.ts';

test('parseIceServersJson validates array and rejects invalid payloads', () => {
  const sample = JSON.stringify([
    { urls: 'stun:stun.example.org:80' },
    {
      urls: 'turn:relay.example.org:443?transport=tcp',
      username: 'u1',
      credential: 'p1',
    },
  ]);
  const ok = parseIceServersJson(sample);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.servers.length, 2);
    assert.equal(ok.servers[1].username, 'u1');
  }

  assert.equal(parseIceServersJson('').ok, false);
  assert.equal(parseIceServersJson('[]').ok, false);
  assert.equal(parseIceServersJson('{"urls":"turn:a"}').ok, false);
  assert.equal(parseIceServersJson('[{"urls":"https://not-ice"}]').ok, false);
});

test('resolveHostIceConfig forces empty iceServers when disabled or unconfigured', () => {
  const sampleTurn = [{ urls: 'turn:relay.example.org:443', username: 'u', credential: 'p' }];
  assert.deepEqual(resolveHostIceConfig(false, sampleTurn), {
    isRelayMode: false,
    iceServers: [],
  });
  assert.deepEqual(resolveHostIceConfig(true, null), {
    isRelayMode: false,
    iceServers: [],
  });

  const enabled = resolveHostIceConfig(true, sampleTurn);
  assert.equal(enabled.isRelayMode, true);
  assert.equal(enabled.iceServers.length, PUBLIC_STUN_SERVERS.length + 1);
  assert.deepEqual(enabled.iceServers.slice(0, PUBLIC_STUN_SERVERS.length), PUBLIC_STUN_SERVERS);
});

test('resolveGuestIceServers defaults to public STUN unless lanOnly is true', () => {
  const defaultServers = resolveGuestIceServers(false);
  assert.equal(defaultServers.length, 4);
  assert.deepEqual(defaultServers, PUBLIC_STUN_SERVERS);

  const sampleTurn = [{ urls: 'turn:relay.example.org:443', username: 'u', credential: 'p' }];
  const withOwnTurn = resolveGuestIceServers(false, sampleTurn);
  assert.equal(withOwnTurn.length, PUBLIC_STUN_SERVERS.length + 1);

  // lanOnly=true forces [] even if localStorage had TURN
  assert.deepEqual(resolveGuestIceServers(true, sampleTurn), []);
  assert.deepEqual(resolveGuestIceServers(true), []);
});
