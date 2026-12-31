import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import { linkSync, mkdtempSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

const id = z.string().regex(/^[a-z0-9_-]{1,80}$/);
const draft = z.strictObject({
  action_id: id,
  target: z.literal('release-notes.md'),
  content: z.string().min(1).max(8192),
});
const reply = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

// The fixture outlives the harness. Each immutable draft is its own ledger
// entry. Publishing a single hard link avoids an effect/receipt crash gap.
export function createFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'kneel-fixture-'));
  let offline = false;
  function lookup(actionId) {
    if (offline) throw new Error('Ledger offline');
    const file = join(directory, 'draft-' + id.parse(actionId) + '.json');
    try {
      return { status: 'confirmed', draft: draft.parse(JSON.parse(readFileSync(file, 'utf8'))) };
    } catch (error) {
      if (error.code === 'ENOENT') return { status: 'not_found' };
      throw error;
    }
  }
  function write(input) {
    const value = draft.parse(input);
    const attempt = join(directory, 'attempt-' + randomUUID());
    writeFileSync(attempt, value.action_id, { flag: 'wx', flush: true });
    const temp = join(directory, 'pending-' + randomUUID());
    writeFileSync(temp, JSON.stringify(value), { flag: 'wx', flush: true });
    try {
      linkSync(temp, join(directory, 'draft-' + value.action_id + '.json'));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    } finally {
      unlinkSync(temp);
    }
    const record = lookup(value.action_id);
    if (record.draft?.content !== value.content || record.draft?.target !== value.target) {
      throw new Error('Action ID already used for another draft');
    }
    return record;
  }
  function server() {
    const mcp = new McpServer({ name: 'kneel-fixture', version: '1.0.0' });
    mcp.registerTool('read_history', { inputSchema: {} }, () =>
      reply(['Fix reconnect handling', 'Add draft previews']),
    );
    mcp.registerTool('create_draft', { inputSchema: draft }, input => reply(write(input)));
    mcp.registerTool('lookup_action', { inputSchema: { action_id: id } }, input => reply(lookup(input.action_id)));
    return mcp;
  }
  return {
    directory,
    server,
    setOffline(value) {
      offline = value;
    },
    counts(actionId) {
      const files = readdirSync(directory);
      return {
        attempts: files.filter(
          name => name.startsWith('attempt-') && readFileSync(join(directory, name), 'utf8') === actionId,
        ).length,
        effects: files.filter(name => name === 'draft-' + actionId + '.json').length,
      };
    },
  };
}
