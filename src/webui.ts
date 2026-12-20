import type { Logger } from '@fraqjs/fraq';
import type { ai } from '@fraqjs/plugin-ai';
import type { WebuiGatewayService } from '@fraqjs/plugin-webui-gateway';

import type { ActivityRegistry } from './activity';
import type { ResolvedConfig } from './config';
import type { MemoryStore } from './memory';
import type { PeerNameCache } from './peer-cache';
import { stringifyModel } from './utils';

export interface WebuiDeps {
  version: string;
  chatModel: ai.LanguageModel;
  config: ResolvedConfig;
  activity: ActivityRegistry;
  peerNames: PeerNameCache;
  memoryStore?: MemoryStore;
}

function parseMemoryId(raw: string): number | undefined {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

export function registerWebui(webui: WebuiGatewayService, logger: Logger, deps: WebuiDeps): void {
  const { version, chatModel, config, activity, peerNames, memoryStore } = deps;
  const memoryRecordLimit = config.webui.memoryLimit;
  const auto = config.auto;

  webui.mount({
    assets: new URL('../dist/webui', import.meta.url),
    routes(api) {
      api.get('/activity', (c) =>
        c.json({
          version,
          chatModel: stringifyModel(chatModel),
          conversations: activity.listConversations(),
          warnings: activity.listWarnings(),
          peerNames: peerNames.snapshot(),
        }),
      );
      api.get('/auto', (c) =>
        c.json({
          enabled: auto !== undefined,
          shadow: auto?.shadow ?? false,
          groups: auto ? [...auto.groups] : [],
          thresholds: auto?.scheduler.thresholds,
          interject: auto?.scheduler.interject,
          decisions: activity.listAutoDecisions(),
        }),
      );
      api.get('/memories', async (c) =>
        c.json({
          enabled: memoryStore !== undefined,
          memories: (await memoryStore?.list(memoryRecordLimit)) ?? [],
        }),
      );
      api.patch('/memories/:id', async (c) => {
        if (!memoryStore) {
          return c.json({ error: 'Memory is not enabled' }, 404);
        }
        const id = parseMemoryId(c.req.param('id'));
        if (id === undefined) {
          return c.json({ error: 'Invalid memory id' }, 400);
        }
        let body: unknown;
        try {
          body = await c.req.json();
        } catch {
          return c.json({ error: 'Invalid JSON body' }, 400);
        }
        const content =
          typeof body === 'object' && body !== null && 'content' in body && typeof body.content === 'string'
            ? body.content.trim()
            : '';
        if (!content) {
          return c.json({ error: 'Memory content must not be empty' }, 400);
        }
        const updated = await memoryStore.updateById(id, content);
        if (!updated) {
          return c.json({ error: 'Memory not found' }, 404);
        }
        return c.json({ ok: true, memory: updated });
      });
      api.delete('/memories/:id', async (c) => {
        if (!memoryStore) {
          return c.json({ error: 'Memory is not enabled' }, 404);
        }
        const id = parseMemoryId(c.req.param('id'));
        if (id === undefined) {
          return c.json({ error: 'Invalid memory id' }, 400);
        }
        const deleted = await memoryStore.deleteById(id);
        if (!deleted) {
          return c.json({ error: 'Memory not found' }, 404);
        }
        return c.json({ ok: true });
      });
    },
  });

  logger.info('Chatsalt WebUI registered at /webui/chatsalt/');
}
