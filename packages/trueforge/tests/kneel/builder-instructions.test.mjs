import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../src/mcp/server/trueforge/server.ts', import.meta.url), 'utf8');

test('builder instructions refuse a sub-agent reply as a registry save', () => {
  assert.match(source, /Creating a sub-agent or updating/);
  assert.match(source, /does not save an agent to the registry/);
  assert.match(source, /Call create_agent and wait for/);
  assert.match(source, /draft is unsaved and ask the user to use Save Agent/);
});
