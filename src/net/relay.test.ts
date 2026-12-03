import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeRelayPayload,
  DOMESTIC_STUN_SERVERS,
  encodeRelayPayload,
  extractRelayParamFromHash,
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

test('encodeRelayPayload and decodeRelayPayload round-trip cleanly', () => {
  const servers = [
    {
      urls: 'turn:relay.example.org:443',
      username: 'user+test/1',
      credential: 'secret=pass',
    },
  ];
  const encoded = encodeRelayPayload(servers);
  assert.equal(encoded.includes('+'), false);
  assert.equal(encoded.includes('/'), false);
  assert.equal(encoded.includes('='), false);

  const decoded = decodeRelayPayload(encoded);
  assert.deepEqual(decoded, servers);
  assert.equal(decodeRelayPayload('not-valid-base64!!!'), null);
});

test('extractRelayParamFromHash reads #relay= cleanly', () => {
  assert.equal(extractRelayParamFromHash('#relay=abc123'), 'abc123');
  assert.equal(extractRelayParamFromHash('#foo=1&relay=xyz'), 'xyz');
  assert.equal(extractRelayParamFromHash(''), null);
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
  assert.equal(enabled.iceServers.length, DOMESTIC_STUN_SERVERS.length + 1);
});

test('resolveGuestIceServers strictly isolates boundRoomId and lanOnly', () => {
  const bound = {
    boundRoomId: '4829',
    iceServers: [{ urls: 'turn:relay.example.org:443', username: 'u', credential: 'p' }],
  };

  // Matching room gets domestic STUN + bound TURN
  const matched = resolveGuestIceServers('4829', bound, false);
  assert.equal(matched.length, DOMESTIC_STUN_SERVERS.length + 1);

  // Different room gets strictly []
  assert.deepEqual(resolveGuestIceServers('9999', bound, false), []);

  // lanOnly forces [] even for matching room
  assert.deepEqual(resolveGuestIceServers('4829', bound, true), []);
});
