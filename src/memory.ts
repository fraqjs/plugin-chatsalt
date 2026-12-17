import type { FraqDatabase, KyselyService } from '@fraqjs/plugin-kysely';
import type { Generated, Selectable } from 'kysely';

const MEMORY_TABLE = 'chatsalt_memory';

declare module '@fraqjs/plugin-kysely' {
  interface FraqDatabase {
    chatsalt_memory: {
      id: Generated<number>;
      self_id: number;
      scene: 'friend' | 'group';
      peer_id: number;
      content: string;
      created_at: number;
      updated_at: number;
    };
  }
}

export interface MemoryStoreOptions {
  maxWindow: number;
  maxScopeCount: number;
}

export interface MemoryScope {
  selfId: number;
  scene: 'friend' | 'group';
  peerId: number;
}

export type MemoryEntry = Selectable<FraqDatabase['chatsalt_memory']>;

export class MemoryStore {
  constructor(
    private kysely: KyselyService,
    private options: MemoryStoreOptions,
  ) {
    kysely.schemas.register({
      name: 'chatsalt_memory',
      migrations: {
        '001_create_memory_table': {
          async up(db) {
            await db.schema
              .createTable(MEMORY_TABLE)
              .addColumn('id', 'integer', (column) => column.primaryKey().autoIncrement())
              .addColumn('self_id', 'integer', (column) => column.notNull())
              .addColumn('scene', 'text', (column) => column.notNull())
              .addColumn('peer_id', 'integer', (column) => column.notNull())
              .addColumn('content', 'text', (column) => column.notNull())
              .addColumn('created_at', 'integer', (column) => column.notNull())
              .execute();

            await db.schema
              .createIndex('chatsalt_memory_scope_idx')
              .on(MEMORY_TABLE)
              .columns(['self_id', 'scene', 'peer_id', 'created_at'])
              .execute();
          },
        },
        '002_add_memory_updated_at': {
          async up(db) {
            await db.schema
              .alterTable(MEMORY_TABLE)
              .addColumn('updated_at', 'integer', (column) => column.notNull().defaultTo(0))
              .execute();

            await db
              .updateTable(MEMORY_TABLE)
              .set((eb) => ({ updated_at: eb.ref('created_at') }))
              .execute();

            await db.schema
              .createIndex('chatsalt_memory_scope_updated_idx')
              .on(MEMORY_TABLE)
              .columns(['self_id', 'scene', 'peer_id', 'updated_at'])
              .execute();

            await db.schema.dropIndex('chatsalt_memory_scope_idx').ifExists().execute();
          },
        },
      },
    });
  }

  async recall(scope: MemoryScope): Promise<MemoryEntry[]> {
    const rows = await this.scopeQuery(scope)
      .selectAll()
      .orderBy('updated_at', 'desc')
      .orderBy('id', 'desc')
      .limit(this.options.maxWindow)
      .execute();
    return rows.toReversed();
  }

  async list(limit: number): Promise<MemoryEntry[]> {
    return await this.kysely.db
      .selectFrom(MEMORY_TABLE)
      .selectAll()
      .orderBy('updated_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit)
      .execute();
  }

  async add(scope: MemoryScope, content: string): Promise<MemoryEntry> {
    const now = Date.now();
    const trimmed = content.trim();
    if (!trimmed) {
      throw new Error('memory content must not be empty');
    }

    const result = await this.kysely.db
      .insertInto(MEMORY_TABLE)
      .values({
        self_id: scope.selfId,
        scene: scope.scene,
        peer_id: scope.peerId,
        content: trimmed,
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.prune(scope);
    return result;
  }

  async update(scope: MemoryScope, id: number, content: string): Promise<MemoryEntry | undefined> {
    const trimmed = content.trim();
    if (!trimmed) {
      throw new Error('memory content must not be empty');
    }

    return await this.kysely.db
      .updateTable(MEMORY_TABLE)
      .set({
        content: trimmed,
        updated_at: Date.now(),
      })
      .where('id', '=', id)
      .where('self_id', '=', scope.selfId)
      .where('scene', '=', scope.scene)
      .where('peer_id', '=', scope.peerId)
      .returningAll()
      .executeTakeFirst();
  }

  async updateById(id: number, content: string): Promise<MemoryEntry | undefined> {
    const trimmed = content.trim();
    if (!trimmed) {
      throw new Error('memory content must not be empty');
    }

    return await this.kysely.db
      .updateTable(MEMORY_TABLE)
      .set({
        content: trimmed,
        updated_at: Date.now(),
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
  }

  async delete(scope: MemoryScope, id: number): Promise<boolean> {
    const result = await this.kysely.db
      .deleteFrom(MEMORY_TABLE)
      .where('id', '=', id)
      .where('self_id', '=', scope.selfId)
      .where('scene', '=', scope.scene)
      .where('peer_id', '=', scope.peerId)
      .executeTakeFirst();

    return Number(result.numDeletedRows) > 0;
  }

  async deleteById(id: number): Promise<boolean> {
    const result = await this.kysely.db.deleteFrom(MEMORY_TABLE).where('id', '=', id).executeTakeFirst();
    return Number(result.numDeletedRows) > 0;
  }

  private async prune(scope: MemoryScope): Promise<void> {
    const maxScopeCount = this.options.maxScopeCount;
    if (maxScopeCount <= 0) {
      return;
    }

    const overflow = await this.scopeQuery(scope)
      .select('id')
      .orderBy('updated_at', 'desc')
      .orderBy('id', 'desc')
      .limit(-1)
      .offset(maxScopeCount)
      .execute();

    if (overflow.length === 0) {
      return;
    }

    await this.kysely.db
      .deleteFrom(MEMORY_TABLE)
      .where(
        'id',
        'in',
        overflow.map((row) => row.id),
      )
      .execute();
  }

  private scopeQuery(scope: MemoryScope) {
    return this.kysely.db
      .selectFrom(MEMORY_TABLE)
      .where('self_id', '=', scope.selfId)
      .where('scene', '=', scope.scene)
      .where('peer_id', '=', scope.peerId);
  }
}
