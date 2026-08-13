import test from 'node:test';
import assert from 'node:assert/strict';
import { PiRequester } from '../src/ai/requester.ts';

const request = (requester: PiRequester, options: Record<string, unknown> = {}) => requester.request('test', {
  purpose: 'generate-si', sessionKey: 'setup-test', maxOutputTokens: 10, ...options,
} as any);

function failingRequester() {
  const requester = new PiRequester({ onMetric: () => {} });
  let setups = 0;
  (requester as any).createSession = async () => { setups++; throw new Error('planned session setup failure'); };
  return { requester, setups: () => setups };
}

test('invalid timeout and pre-aborted cancellation do not create sessions', async () => {
  const { requester, setups } = failingRequester();
  await assert.rejects(request(requester, { timeoutMs: 0 }), /Invalid model request timeout/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(request(requester, { signal: controller.signal }), /cancelled before session creation/);
  assert.equal(setups(), 0);
  await requester.dispose();
});

test('actual session model identity is persisted and fallback changes fail closed', async () => {
  const requester = new PiRequester({ model: { provider: 'requested', id: 'model-a' }, onMetric: () => {} });
  let identity = { provider: 'fallback', id: 'model-b' };
  (requester as any).createSession = async (_key: string, _bio: string, cap: number) => ({
    session: { model: identity, dispose() {} }, buffer: '', compactions: 0, retries: 0, maxOutputTokens: cap,
    modelIdentity: `${identity.provider}/${identity.id}`,
  });
  assert.equal(await requester.resolveModelIdentity('bio'), 'fallback/model-b');
  await requester.disposePrefix('__syntegration:model-identity');
  identity = { provider: 'fallback', id: 'model-c' };
  await assert.rejects(requester.resolveModelIdentity('bio'), /Model identity changed/);
  await requester.dispose();
});

test('rejected session setup is removed and dispose continues', async () => {
  const { requester, setups } = failingRequester();
  await assert.rejects(request(requester), /planned session setup failure/);
  await assert.doesNotReject(() => requester.dispose());
  await assert.rejects(request(requester), /planned session setup failure/);
  assert.equal(setups(), 2);
  await requester.dispose();
});
