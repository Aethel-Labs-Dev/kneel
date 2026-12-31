const PROVIDER_DISPLAY_NAMES = new Map([
  ['alibaba', 'Alibaba Cloud'],
  ['anthropic', 'Anthropic'],
  ['fireworks', 'Fireworks AI'],
  ['google-gemini', 'Google Gemini'],
  ['moonshot', 'Moonshot AI'],
  ['openai', 'OpenAI'],
  ['openrouter', 'OpenRouter'],
  ['together', 'Together AI'],
  ['xai', 'xAI'],
  ['zai', 'Z.ai'],
]);

export function modelProviderDisplayName(name: string): string {
  return PROVIDER_DISPLAY_NAMES.get(name) ?? name;
}
