import { describe, expect, it } from 'vitest';

import { modelProviderDisplayName } from '@/utils/modelProviderDisplayName.js';

describe('modelProviderDisplayName', () => {
  it.each([
    ['openai', 'OpenAI'],
    ['google-gemini', 'Google Gemini'],
    ['zai', 'Z.ai'],
    ['xai', 'xAI'],
    ['my-endpoint', 'my-endpoint'],
  ])('displays %s as %s', (id, label) => {
    expect(modelProviderDisplayName(id)).toBe(label);
  });
});
