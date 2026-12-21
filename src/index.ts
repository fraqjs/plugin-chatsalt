import { definePlugin, serviceToken } from '@fraqjs/fraq';
import { AiService, type ai } from '@fraqjs/plugin-ai';
import { KyselyService } from '@fraqjs/plugin-kysely';
import type { WebuiGatewayService } from '@fraqjs/plugin-webui-gateway';

import pkg from '../package.json';
import { ActivityRegistry } from './activity';
import { DecisionsClient } from './auto/decisions';
import { AutoScheduler } from './auto/scheduler';
import { cacheBreakpoint } from './cache';
import { ChatRunner } from './chat/runner';
import { shouldTriggerChat } from './chat/trigger';
import { WorkingContextStore } from './chat/working-context';
import { registerCommands } from './commands';
import { type ChatsaltPluginOptions, type ResolvedConfig, resolveConfig } from './config';
import { DeepSeekSearchClient } from './deepseek-search';
import { MemoryStore } from './memory';
import { PeerNameCache } from './peer-cache';
import { buildSystemPrompt } from './prompt';
import type { WebSearchRuntime } from './tool';
import { registerWebui } from './webui';

export { type ChatsaltPluginOptions, REASONING_LEVELS, type ReasoningLevel } from './config';

function createWebSearchRuntime(
  aiService: AiService,
  config: ResolvedConfig,
  chatModel: ai.LanguageModel,
): WebSearchRuntime {
  switch (config.webSearch.mode) {
    case 'none':
      return { mode: 'none' };
    case 'builtin':
      return { mode: 'builtin', model: chatModel };
    case 'external':
      return { mode: 'external', model: aiService.model(config.webSearch.model) };
    case 'deepseek':
      return { mode: 'deepseek', client: new DeepSeekSearchClient(config.webSearch.options) };
  }
}

export const ChatsaltPlugin = definePlugin({
  name: 'chatsalt',
  inject: {
    ai: AiService,
    kysely: KyselyService,
  },
  optionalInject: {
    webui: serviceToken<WebuiGatewayService>('fraqjs/webui-gateway/WebuiGatewayService'),
  },
  apply(ctx, options: ChatsaltPluginOptions) {
    const config = resolveConfig(options);

    const chatModel = ctx.ai.model(config.chatModel);
    const visionModel = config.visionModel ? ctx.ai.model(config.visionModel) : undefined;
    const webSearch = createWebSearchRuntime(ctx.ai, config, chatModel);

    const systemPrompt: ai.SystemModelMessage = {
      role: 'system',
      content: buildSystemPrompt({
        persona: config.persona,
        disableBuiltinSecurityPrompt: config.disableBuiltinSecurityPrompt,
        memoryEnabled: config.memory.enabled,
        workingContextEnabled: config.workingContext.enabled,
        webSearchEnabled: config.webSearch.mode !== 'none',
        webPageEnabled: config.webPage.enabled,
        githubEnabled: config.github.enabled,
        richTextEnabled: config.richText.enabled,
        recommendedFaces: config.richText.recommendedFaces,
        extraPrompt: config.extraPrompt,
      }),
      providerOptions: cacheBreakpoint,
    };

    const memoryStore = config.memory.enabled
      ? new MemoryStore(ctx.kysely, {
          maxWindow: config.memory.maxWindow,
          maxScopeCount: config.memory.maxScopeCount,
        })
      : undefined;

    const workingContext = config.workingContext.enabled ? new WorkingContextStore(config.workingContext) : undefined;

    const activity = new ActivityRegistry({
      conversationLimit: config.webui.conversationLimit,
      warningLimit: config.webui.warningLimit,
      autoDecisionLimit: config.webui.autoDecisionLimit,
    });
    const peerNames = new PeerNameCache();

    let autoScheduler: AutoScheduler | undefined;
    const chatRunner = new ChatRunner({
      ctx,
      config,
      chatModel,
      visionModel,
      webSearch,
      systemPrompt,
      memoryStore,
      workingContext,
      activity,
      hooks: {
        hasNewerMessage: (groupId, messageSeq) => autoScheduler?.hasNewerMessage(groupId, messageSeq) ?? false,
        onGroupMessageSent: (groupId, messageSeq, plainText) =>
          autoScheduler?.recordBotMessage(groupId, messageSeq, plainText),
      },
    });

    if (config.auto) {
      const decisions = new DecisionsClient(config.auto.decisions);
      autoScheduler = new AutoScheduler(
        decisions,
        activity,
        ctx.logger,
        (selfId, message, reply) => chatRunner.run(selfId, message, reply),
        (delayMs, callback) => ctx.timeout(delayMs, callback),
        config.auto.scheduler,
      );
      ctx.logger.info(
        `Chatsalt auto mode enabled for ${config.auto.groups.length} group(s) with ${config.auto.decisions.type}/${decisions.model}${config.auto.shadow ? ' (shadow)' : ''}`,
      );
    }

    if (ctx.webui && config.webui.enabled) {
      registerWebui(ctx.webui, ctx.logger, {
        version: pkg.version,
        chatModel,
        config,
        activity,
        peerNames,
        memoryStore,
      });
    }

    ctx.on('group_name_change', ({ data }) => {
      peerNames.set('group', data.group_id, data.new_group_name);
    });

    ctx.on('message_receive', async ({ self_id, data }) => {
      peerNames.observeMessage(data);
      const triggered = shouldTriggerChat(self_id, data, config.triggerKeywords);
      if (data.message_scene === 'group') {
        autoScheduler?.observe(self_id, data, triggered);
      }
      if (!triggered || data.message_scene === 'temp') {
        return;
      }
      if (data.message_scene === 'group' && autoScheduler) {
        await autoScheduler.runExclusive(data.peer_id, () => chatRunner.run(self_id, data));
      } else {
        await chatRunner.run(self_id, data);
      }
    });

    registerCommands(ctx, {
      version: pkg.version,
      config,
      chatModel,
      visionModel,
      webSearch,
    });
  },
});

export default ChatsaltPlugin;
