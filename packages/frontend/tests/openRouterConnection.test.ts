import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const source = readFileSync(new URL('../src/OpenRouterConnection.tsx', import.meta.url), 'utf8');

describe('OpenRouter connection copy', () => {
  it('keeps the connection optional and imports eligible chat models', () => {
    assert.match(source, /Optional\. Authorize OpenRouter to import chat models that output text and support tools/);
    assert.match(source, /Finish importing the chat models available to this OpenRouter account/);
    assert.match(source, /Finding your chat models/);
    assert.doesNotMatch(source, /Grok models/);
  });
});
