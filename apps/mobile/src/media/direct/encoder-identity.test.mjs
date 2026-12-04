import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createDirectCapture, fixture, storage } from './capture-fixture.mjs';

for (const provider of ['wetype', 'doubao-ime']) {
  for (const message of ['语音服务拒识了本机设备', '连接超时']) {
    test(`${provider} preserves the device and stops on ${message}`, async () => {
      const failure = new Error(message);
      const session = async () => 'unused';
      session.handshake = async ({ identity }, transport) => {
        assert.equal((await identity.load()).deviceID, 'saved-device');
        transport.ready = Promise.reject(failure);
      };
      const f = fixture([session]);
      f.options.provider = provider;
      const scope = ['v2', provider, f.options.origin, f.options.userID];
      const key = 'deeix.mobile.speech-identity.v2.' + createHash('sha256').update(JSON.stringify(scope)).digest('hex');
      const saved = JSON.stringify({ deviceID: 'saved-device' });
      storage.set(key, saved);
      await assert.rejects(createDirectCapture(f.options), err => err === failure);
      assert.equal(f.made.length, 1);
      assert.equal(f.made[0].closed, true);
      assert.equal(storage.get(key), saved);
    });
  }
}
