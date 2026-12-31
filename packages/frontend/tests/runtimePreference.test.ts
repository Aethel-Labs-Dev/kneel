import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  defaultRuntimePreference,
  parseRuntimePreference,
  RUNTIME_PREFERENCE_KEY,
  writeRuntimePreference,
} from '../src/runtimePreference';

describe('runtimePreference', () => {
  it('defaults to local when nothing is stored', () => {
    assert.deepEqual(parseRuntimePreference(null), defaultRuntimePreference);
  });

  it('keeps a saved cloud environment choice', () => {
    assert.deepEqual(parseRuntimePreference('{"mode":"cloud","environmentName":"team-base"}'), {
      mode: 'cloud',
      environmentName: 'team-base',
    });
  });

  it('writes the customer choice for the next session', () => {
    const stored = new Map<string, string>();
    writeRuntimePreference(
      {
        setItem(key, value) {
          stored.set(key, value);
        },
      },
      { mode: 'cloud', environmentName: 'team-base' },
    );
    assert.equal(stored.get(RUNTIME_PREFERENCE_KEY), '{"mode":"cloud","environmentName":"team-base"}');
  });
});
