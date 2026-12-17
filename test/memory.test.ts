import { type FraqDatabase, KyselyService } from '@fraqjs/plugin-kysely';
import { Kysely, SqliteDialect, sql } from 'kysely';

import { type MemoryScope, MemoryStore } from '../src/memory';
import { buildPromptMessage, buildSystemPrompt } from '../src/prompt';
import { memoryTools } from '../src/tool';

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';

function createInMemoryKysely(): KyselyService {
  const sqlite = new DatabaseSync(':memory:');
  const db = new Kysely<FraqDatabase>({
    dialect: new SqliteDialect({
      database: {
        close() {
          sqlite.close();
        },
        prepare(query) {
          const stmt = sqlite.prepare(query);
          return {
            get reader() {
              return stmt.columns().length > 0;
            },
            all(parameters) {
              return stmt.all(...(parameters as never[]));
            },
            iterate(parameters) {
              return stmt.iterate(...(parameters as never[]));
            },
            run(parameters) {
              return stmt.run(...(parameters as never[])) as never;
            },
          };
        },
      },
    }),
  });
  return new KyselyService(db);
}

const scopeA: MemoryScope = { selfId: 1000, scene: 'group', peerId: 2000 };
const scopeB: MemoryScope = { selfId: 1000, scene: 'group', peerId: 3000 };

describe('MemoryStore', () => {
  it('migrates legacy 001 rows and backfills updated_at from created_at', async () => {
    const kysely = createInMemoryKysely();
    try {
      await sql`
        CREATE TABLE fraq_schema_migrations (
          schema_name TEXT NOT NULL,
          migration_name TEXT NOT NULL,
          migrated_at TEXT NOT NULL,
          PRIMARY KEY (schema_name, migration_name)
        )
      `.execute(kysely.db);
      await sql`
        CREATE TABLE chatsalt_memory (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          self_id INTEGER NOT NULL,
          scene TEXT NOT NULL,
          peer_id INTEGER NOT NULL,
          content TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `.execute(kysely.db);
      await sql`
        CREATE INDEX chatsalt_memory_scope_idx
        ON chatsalt_memory (self_id, scene, peer_id, created_at)
      `.execute(kysely.db);
      await sql`
        INSERT INTO fraq_schema_migrations (schema_name, migration_name, migrated_at)
        VALUES ('chatsalt_memory', '001_create_memory_table', '2026-01-01T00:00:00.000Z')
      `.execute(kysely.db);
      await sql`
        INSERT INTO chatsalt_memory (self_id, scene, peer_id, content, created_at)
        VALUES (1000, 'group', 2000, 'legacy fact', 1700000000000)
      `.execute(kysely.db);

      const store = new MemoryStore(kysely, { maxWindow: 20, maxScopeCount: 50 });
      await kysely.schemas.migrateToLatest();

      const rows = await store.recall(scopeA);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].content, 'legacy fact');
      assert.equal(rows[0].created_at, 1700000000000);
      assert.equal(rows[0].updated_at, 1700000000000);
    } finally {
      await kysely.dispose();
    }
  });

  it('updates memory content, preserves created_at, refreshes updated_at, and enforces scope isolation', async () => {
    const kysely = createInMemoryKysely();
    try {
      const store = new MemoryStore(kysely, { maxWindow: 2, maxScopeCount: 3 });
      await kysely.schemas.migrateToLatest();

      const first = await store.add(scopeA, 'QQ 123 的 rating 是 15000');
      await new Promise((resolve) => setTimeout(resolve, 5));
      const second = await store.add(scopeA, 'QQ 456 喜欢猫');
      await new Promise((resolve) => setTimeout(resolve, 5));
      const third = await store.add(scopeA, '本群每周五拼机');

      // Before update, maxWindow=2 only keeps second and third
      const beforeUpdate = await store.recall(scopeA);
      assert.deepEqual(
        beforeUpdate.map((m) => m.id),
        [second.id, third.id],
      );

      // Wrong scope cannot update
      const wrongScope = await store.update(scopeB, first.id, 'should not apply');
      assert.equal(wrongScope, undefined);

      await new Promise((resolve) => setTimeout(resolve, 5));
      const updated = await store.update(scopeA, first.id, '  QQ 123 的 rating 推到 15500 了  ');
      assert.ok(updated);
      assert.equal(updated.content, 'QQ 123 的 rating 推到 15500 了');
      assert.equal(updated.created_at, first.created_at);
      assert.ok(updated.updated_at > first.updated_at);

      // After update, first is refreshed back into maxWindow=2
      const afterUpdate = await store.recall(scopeA);
      assert.deepEqual(
        afterUpdate.map((m) => m.id),
        [third.id, first.id],
      );

      // Adding a 4th memory with maxScopeCount=3 prunes the stalest (second), keeping updated first
      await new Promise((resolve) => setTimeout(resolve, 5));
      const fourth = await store.add(scopeA, '新记忆');
      const all = await store.list(10);
      assert.deepEqual(
        all.map((m) => m.id),
        [fourth.id, first.id, third.id],
      );

      // updateById updates across scopes and rejects empty content
      await new Promise((resolve) => setTimeout(resolve, 5));
      const adminUpdated = await store.updateById(third.id, '本群每周六晚拼机');
      assert.ok(adminUpdated);
      assert.equal(adminUpdated.content, '本群每周六晚拼机');
      assert.equal(await store.updateById(999999, 'missing'), undefined);
      await assert.rejects(() => store.update(scopeA, first.id, '   '), /must not be empty/);
      await assert.rejects(() => store.updateById(first.id, ''), /must not be empty/);
    } finally {
      await kysely.dispose();
    }
  });
});

describe('memoryTools', () => {
  it('supports add_memory, update_memory, and delete_memory with clean errors', async () => {
    const kysely = createInMemoryKysely();
    try {
      const store = new MemoryStore(kysely, { maxWindow: 20, maxScopeCount: 50 });
      await kysely.schemas.migrateToLatest();

      const toolsA = memoryTools(store, scopeA);
      const toolsB = memoryTools(store, scopeB);
      const execCtx = { toolCallId: 'test', messages: [], context: undefined };

      const emptyAdd = await toolsA.add_memory.execute?.({ content: '   ' }, execCtx);
      assert.deepEqual(emptyAdd, { ok: false, error: '记忆内容不能为空。' });

      const added = (await toolsA.add_memory.execute?.({ content: '旧内容' }, execCtx)) as {
        ok: true;
        result: { id: number; content: string };
      };
      assert.equal(added.ok, true);
      const id = added.result.id;

      const emptyUpdate = await toolsA.update_memory.execute?.({ id, content: '  ' }, execCtx);
      assert.deepEqual(emptyUpdate, { ok: false, error: '记忆内容不能为空。' });

      const crossScopeUpdate = await toolsB.update_memory.execute?.({ id, content: '越权修改' }, execCtx);
      assert.deepEqual(crossScopeUpdate, { ok: false, error: `找不到 id 为 ${id} 的记忆。` });

      const updated = (await toolsA.update_memory.execute?.({ id, content: '新内容' }, execCtx)) as {
        ok: true;
        result: { id: number; content: string };
      };
      assert.equal(updated.ok, true);
      assert.equal(updated.result.content, '新内容');

      const recalled = await store.recall(scopeA);
      assert.equal(recalled.length, 1);
      assert.equal(recalled[0].content, '新内容');

      const crossScopeDelete = await toolsB.delete_memory.execute?.({ id }, execCtx);
      assert.deepEqual(crossScopeDelete, { ok: false, error: `找不到 id 为 ${id} 的记忆。` });

      const deleted = await toolsA.delete_memory.execute?.({ id }, execCtx);
      assert.deepEqual(deleted, { ok: true });
      assert.equal((await store.recall(scopeA)).length, 0);
    } finally {
      await kysely.dispose();
    }
  });
});

describe('prompt memory instructions', () => {
  it('documents update_memory in system and user prompts', () => {
    const system = buildSystemPrompt({
      persona: 'test persona',
      disableBuiltinSecurityPrompt: false,
      memoryEnabled: true,
      webSearchEnabled: false,
      webPageEnabled: false,
      githubEnabled: false,
      richTextEnabled: false,
      recommendedFaces: [],
    });
    assert.match(system, /add_memory/);
    assert.match(system, /update_memory/);
    assert.match(system, /delete_memory/);

    const user = buildPromptMessage({
      selfId: 1000,
      scene: 'group',
      peerId: 2000,
      senderId: 3000,
      senderName: '测试用户',
      messageSeq: 1,
      thread: ['<message seq="1" sender_id="3000"><content>hi</content></message>'],
      memories: [
        {
          id: 1,
          self_id: 1000,
          scene: 'group',
          peer_id: 2000,
          content: 'QQ 3000 喜欢猫',
          created_at: 1000,
          updated_at: 1000,
        },
      ],
    });
    const text = Array.isArray(user.content)
      ? user.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
      : user.content;
    assert.match(text, /id 仅用于 update_memory 和 delete_memory/);
  });
});
