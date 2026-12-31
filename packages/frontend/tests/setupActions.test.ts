import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveSetupLookups, setupCardModel, setupNextAction } from '../src/setupActions';

describe('setupNextAction', () => {
  it('opens Models when no model provider is connected', () => {
    assert.deepEqual(setupNextAction({ model: false, tools: false }), {
      href: '/settings?section=models',
      label: 'Connect a model provider',
      optional: false,
      section: 'models',
    });
  });

  it('opens Connectors for optional tools after a model provider is connected', () => {
    assert.deepEqual(setupNextAction({ model: true, tools: false }), {
      href: '/settings?section=connectors',
      label: 'Connect tools',
      optional: true,
      section: 'connectors',
    });
  });

  it('hides setup after a model provider and tools are both present', () => {
    assert.equal(setupNextAction({ model: true, tools: true }), null);
  });
});

describe('resolveSetupLookups', () => {
  it('keeps a successful model lookup when connectors fail', async () => {
    const lookup = await resolveSetupLookups({
      listModels: async () => [{ name: 'google-gemini/gemini-3-1-flash-lite' }],
      listTools: async () => {
        throw new Error('connectors unavailable');
      },
    });
    assert.equal(lookup.model, true);
    assert.equal(lookup.tools, null);
    assert.equal(lookup.toolsError, 'connectors unavailable');
    assert.deepEqual(setupCardModel({ lookup }), {
      kind: 'error',
      message: 'connectors unavailable',
    });
  });

  it('does not treat a failed model lookup as an empty workspace', async () => {
    const lookup = await resolveSetupLookups({
      listModels: async () => {
        throw new Error('models unavailable');
      },
      listTools: async () => [],
    });
    assert.equal(lookup.model, null);
    assert.equal(lookup.tools, false);
    assert.deepEqual(setupCardModel({ lookup }), {
      kind: 'error',
      message: 'models unavailable',
    });
  });
});
