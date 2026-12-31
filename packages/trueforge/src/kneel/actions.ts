import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';

const draft = z.strictObject({ content: z.string().min(1).max(8192), target: z.literal('release-notes.md') });
const scope = z.strictObject({ session: z.string().min(1), turn: z.string().min(1), operator: z.string().min(1) });
const receipt = z.object({ status: z.literal('confirmed'), draft: draft.extend({ action_id: z.string() }) });
const row = scope.extend({
  action_id: z.string(),
  server: z.literal('fixture'),
  tool: z.literal('create_draft'),
  args: z.string(),
  digest: z.string(),
  expires: z.number(),
  authorization: z.enum(['pending', 'approved', 'rejected', 'expired']),
  execution: z.enum(['not_started', 'dispatching', 'unknown', 'confirmed', 'failed']),
  evidence: z.string(),
});
type Scope = z.infer<typeof scope>;
type Action = z.infer<typeof row>;
type Send = (tool: string, args: Record<string, string>) => Promise<unknown>;

// The only permitted argument schema has two string fields, in canonical key order.
function canonical(input: unknown) {
  const { content, target } = draft.parse(input);
  return JSON.stringify({ content, target });
}
function digest(args: string) {
  return createHash('sha256').update(args).digest('hex');
}

export class Actions {
  private readonly db: Database.Database;
  constructor(
    filename: string,
    private readonly clock: () => number = Date.now,
  ) {
    this.db = new Database(filename);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = FULL');
    this.db.exec(`CREATE TABLE IF NOT EXISTS keel_actions_v1(
     action_id TEXT PRIMARY KEY, session TEXT NOT NULL, turn TEXT NOT NULL, operator TEXT NOT NULL,
     server TEXT NOT NULL DEFAULT 'fixture', tool TEXT NOT NULL DEFAULT 'create_draft',
     args TEXT NOT NULL, digest TEXT NOT NULL, expires INTEGER NOT NULL,
     authorization TEXT NOT NULL DEFAULT 'pending', execution TEXT NOT NULL DEFAULT 'not_started',
     evidence TEXT NOT NULL DEFAULT 'Awaiting decision',
     CHECK (execution='not_started' OR authorization='approved')
   ) STRICT`);
  }
  close() {
    this.db.close();
  }
  propose(context: Scope, input: unknown) {
    const args = canonical(input);
    const action_id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO keel_actions_v1(action_id,session,turn,operator,args,digest,expires)
    VALUES (@action_id,@session,@turn,@operator,@args,@digest,@expires)`,
      )
      .run({ ...scope.parse(context), action_id, args, digest: digest(args), expires: this.clock() + 900000 });
    return action_id;
  }
  private expire() {
    this.db
      .prepare(
        `UPDATE keel_actions_v1 SET authorization='expired', evidence='Consent expired'
    WHERE execution='not_started' AND authorization IN ('pending','approved') AND expires<=?`,
      )
      .run(this.clock());
  }
  list(context: Scope) {
    this.expire();
    return this.db
      .prepare(
        'SELECT * FROM keel_actions_v1 WHERE session=@session AND turn=@turn AND operator=@operator ORDER BY rowid',
      )
      .all(scope.parse(context))
      .map(value => row.parse(value));
  }
  get(context: Scope, id: string) {
    const action = this.list(context).find(entry => entry.action_id === id);
    if (!action) {
      throw new Error('No evidence for this action');
    }
    return action;
  }
  decide(context: Scope, id: string, choice: 'approved' | 'rejected', expectedDigest: string) {
    this.expire();
    const decision = z.enum(['approved', 'rejected']).parse(choice);
    const result = this.db
      .prepare(
        `UPDATE keel_actions_v1 SET authorization=@decision,evidence=@decision
    WHERE action_id=@id AND session=@session AND turn=@turn AND operator=@operator AND digest=@expectedDigest
    AND authorization='pending' AND execution='not_started' AND expires>@now`,
      )
      .run({ ...scope.parse(context), id, expectedDigest, decision, now: this.clock() });
    if (!result.changes) {
      throw new Error('Stale or unauthorized decision');
    }
  }
  private async observe(action: Action, send: Send, lookup: boolean) {
    const id = action.action_id;
    let confirmed = false;
    try {
      const args = draft.parse(JSON.parse(action.args));
      const raw = await send(
        lookup ? 'lookup_action' : 'create_draft',
        lookup ? { action_id: id } : { ...args, action_id: id },
      );
      const parsed = receipt.safeParse(raw);
      if (parsed.success) {
        const { action_id, ...fields } = parsed.data.draft;
        confirmed = action_id === id && digest(canonical(fields)) === action.digest;
      }
    } catch {
      // A transport failure cannot prove the absence of an external effect.
    }
    this.db
      .prepare(
        `UPDATE keel_actions_v1 SET execution=?,evidence=? WHERE action_id=? AND execution IN ('unknown','dispatching')`,
      )
      .run(
        confirmed ? 'confirmed' : 'unknown',
        confirmed
          ? lookup
            ? 'Matched ledger receipt'
            : 'Matched write receipt'
          : 'No matching receipt. Check the action record. Do not retry.',
        id,
      );
  }
  async dispatch(context: Scope, id: string, input: unknown, send: Send) {
    const action = this.get(context, id);
    const args = canonical(input);
    // Autocommit finishes before the first external call, including with competing connections.
    const result = this.db
      .prepare(
        `UPDATE keel_actions_v1 SET execution='dispatching',evidence='Dispatch claimed'
     WHERE action_id=? AND authorization='approved' AND execution='not_started' AND expires>? AND digest=? AND args=?`,
      )
      .run(id, this.clock(), digest(args), args);
    if (!result.changes) {
      throw new Error('Action cannot be claimed');
    }
    await this.observe(action, send, false);
    return this.get(context, id);
  }
  async check(context: Scope, id: string, send: Send) {
    const action = this.get(context, id);
    if (action.execution === 'unknown') {
      await this.observe(action, send, true);
    }
    return this.get(context, id);
  }
  // Call once during exclusive process startup, before accepting work.
  async recover(send: Send) {
    this.expire();
    this.db
      .prepare(
        "UPDATE keel_actions_v1 SET execution='unknown',evidence='Interrupted dispatch' WHERE execution='dispatching'",
      )
      .run();
    for (const value of this.db.prepare("SELECT * FROM keel_actions_v1 WHERE execution='unknown'").all()) {
      await this.observe(row.parse(value), send, true);
    }
  }
}
