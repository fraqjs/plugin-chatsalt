import { type Context, definePlugin, type milky, msg, param, seg, serviceToken } from '@fraqjs/fraq';
import { AiService, ai, xmlify } from '@fraqjs/plugin-ai';
import { KyselyService } from '@fraqjs/plugin-kysely';
import type { WebuiGatewayService } from '@fraqjs/plugin-webui-gateway';
import { createGithubTools as githubTools } from '@github-tools/sdk';

import pkg from '../package.json';
import { ActivityRegistry, summarizeMessage } from './activity';
import { DecisionsClient, type DecisionsOptions } from './auto/decisions';
import {
  defaultInterjectRules,
  defaultThresholds,
  INTENTS,
  type IntentHints,
  type InterjectRules,
  type Thresholds,
} from './auto/judge';
import { type AutoReply, AutoScheduler } from './auto/scheduler';
import { cacheBreakpoint, cacheLatestStepMessage } from './cache';
import { DeepSeekSearchClient, type DeepSeekSearchOptions } from './deepseek-search';
import { MemoryStore } from './memory';
import { DEFAULT_RECOMMENDED_FACES, faceName, parseMilkyCodes } from './milky';
import { PeerNameCache } from './peer-cache';
import { buildPromptMessage, buildSystemPrompt, extractSenderName } from './prompt';
import {
  appendPendingImages,
  deepseekWebSearchTool,
  describeImageTool,
  externalWebSearchTool,
  extractQuestionText,
  getMessageTool,
  memoryTools,
  openWebPageTool,
  type PendingImage,
  providerWebSearchToolForModel,
  type ThreadResources,
  viewImageTool,
} from './tool';

export const REASONING_LEVELS = [
  'provider-default',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

export interface ChatsaltPluginOptions {
  persona: string;
  chatModel?: string;
  visionModel?: string;

  owners?: number[];
  contextWindow?: number;
  contextStep?: number;
  maxForwardDepth?: number;
  temperature?: number;
  /** Reasoning effort level for the main chat model; omitted leaves the provider default unchanged. */
  reasoning?: ReasoningLevel;
  maxToolSteps?: number;
  disableBuiltinSecurityPrompt?: boolean;
  extraPrompt?: string;
  trigger?: {
    keywords?: string[];
  };
  richText?: {
    /** Lets the model send faces and mentions with `[milky:face-ID]` and `[milky:mention-QQ]` codes. */
    enabled?: boolean;
    /**
     * Face IDs listed in the prompt as recommendations; defaults to a small set of common faces.
     * The model may still send any other known face, such as one it saw in the thread.
     */
    recommendedFaces?: number[];
  };
  memory?: {
    enabled?: boolean;
    maxWindow?: number;
    maxScopeCount?: number;
  };
  builtinWebSearch?: {
    enabled?: boolean;
  };
  externalWebSearch?: {
    enabled?: boolean;
    model?: string;
  };
  deepseekWebSearch?: { enabled?: boolean } & Partial<DeepSeekSearchOptions>;
  webPage?: {
    enabled?: boolean;
    timeoutMs?: number;
    maxResponseBytes?: number;
    maxContentLength?: number;
    maxRedirects?: number;
  };
  github?: {
    enabled?: boolean;
    token?: string;
  };
  webui?: {
    enabled?: boolean;
    conversationLimit?: number;
    warningLimit?: number;
    memoryLimit?: number;
    autoDecisionLimit?: number;
  };
  auto?: {
    enabled?: boolean;
    groups: number[];
    shadow?: boolean;
    decisions: DecisionsOptions;
    names: string[];
    expertise: string;
    avoidTopics?: string[];
    stateMessages?: number;
    debounceMs?: number;
    maxBurstWaitMs?: number;
    interject?: InterjectRules;
    intentHints?: IntentHints;
    interjectWithin?: number;
    budget?: {
      perHour?: number;
      minIntervalMs?: number;
      perUserIntervalMs?: number;
    };
    muteOnComplaintMs?: number;
    thresholds?: Partial<Thresholds>;
  };

  debug?: {
    respondRejectedMessages?: boolean;
    logAllToolCalls?: boolean;
  };
}

function stringifyModel(model: ai.LanguageModel | ai.ImageModel) {
  if (typeof model === 'string') {
    return model;
  }
  return model.modelId;
}

function stringifyError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

const HISTORY_PAGE_LIMIT = 30; // upper bound of get_history_messages' `limit` in the Milky protocol

/**
 * Fetches the history ending at `message`, starting after a seq anchor that only advances every
 * `contextStep` messages. Between advances, consecutive requests share the same oldest message and
 * the thread only grows at its end, so its serialized prefix stays cacheable. The window spans
 * `contextWindow` to `contextWindow + contextStep - 1` seqs; seqs missing from storage (such as
 * recalled messages) shrink it without moving the anchor.
 */
async function fetchAnchoredHistory(
  ctx: Context,
  message: milky.IncomingFriendMessage | milky.IncomingGroupMessage,
  contextWindow: number,
  contextStep: number,
): Promise<milky.IncomingMessage[]> {
  const anchor = Math.floor((message.message_seq - contextWindow) / contextStep) * contextStep;
  const history: milky.IncomingMessage[] = [];
  let startSeq = message.message_seq;
  while (startSeq > anchor) {
    const { messages, next_message_seq } = await ctx.client.get_history_messages({
      message_scene: message.message_scene,
      peer_id: message.peer_id,
      start_message_seq: startSeq,
      limit: Math.min(HISTORY_PAGE_LIMIT, startSeq - anchor),
    });
    const oldestSeq = history[0]?.message_seq ?? Number.POSITIVE_INFINITY;
    history.unshift(...messages.filter((m) => m.message_seq > anchor && m.message_seq < oldestSeq));
    if (next_message_seq == null || next_message_seq >= startSeq) {
      break;
    }
    startSeq = next_message_seq;
  }
  return history;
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
    const chatModel = ctx.ai.model(options.chatModel);
    const visionModel = ctx.ai.model(options.visionModel ?? options.chatModel);

    const owners = options.owners ?? [];
    const contextWindow = options.contextWindow ?? 20;
    const contextStep = options.contextStep ?? 10;
    if (!Number.isInteger(contextWindow) || contextWindow < 1) {
      throw new Error('contextWindow must be a positive integer.');
    }
    if (!Number.isInteger(contextStep) || contextStep < 1) {
      throw new Error('contextStep must be a positive integer.');
    }
    const maxForwardDepth = options.maxForwardDepth ?? 0;
    const temperature = options.temperature ?? 0.8;
    const reasoning = options.reasoning;
    if (reasoning !== undefined && !(REASONING_LEVELS as readonly string[]).includes(reasoning)) {
      throw new Error(`Invalid reasoning level "${reasoning}"; expected one of ${REASONING_LEVELS.join(', ')}.`);
    }
    const maxToolSteps = options.maxToolSteps ?? 10;
    const disableBuiltinSecurityPrompt = options.disableBuiltinSecurityPrompt ?? false;

    const triggerKeywords = options.trigger?.keywords ?? [];

    const memoryEnabled = options.memory?.enabled ?? true;
    const maxMemoryWindow = options.memory?.maxWindow ?? 20;
    const maxMemoryScopeCount = options.memory?.maxScopeCount ?? 50;

    const builtinWebSearchEnabled = options.builtinWebSearch?.enabled ?? false;
    const externalWebSearchEnabled = options.externalWebSearch?.enabled ?? false;
    const externalWebSearchModel = ctx.ai.model(options.externalWebSearch?.model ?? options.chatModel);
    const deepseekWebSearchEnabled = options.deepseekWebSearch?.enabled ?? false;
    if ([builtinWebSearchEnabled, externalWebSearchEnabled, deepseekWebSearchEnabled].filter(Boolean).length > 1) {
      throw new Error('Only one of builtinWebSearch, externalWebSearch and deepseekWebSearch can be enabled.');
    }
    const deepseekSearchClient = deepseekWebSearchEnabled
      ? new DeepSeekSearchClient(options.deepseekWebSearch as DeepSeekSearchOptions)
      : undefined;

    const webPageEnabled = options.webPage?.enabled ?? false;
    const webPageTimeoutMs = options.webPage?.timeoutMs ?? 10_000;
    const webPageMaxResponseBytes = options.webPage?.maxResponseBytes ?? 2 * 1024 * 1024;
    const webPageMaxContentLength = options.webPage?.maxContentLength ?? 20_000;
    const webPageMaxRedirects = options.webPage?.maxRedirects ?? 3;

    const githubEnabled = options.github?.enabled ?? false;
    if (githubEnabled && !options.github?.token) {
      throw new Error('GitHub token is required when GitHub integration is enabled.');
    }
    const githubToken = options.github?.token;

    const richTextEnabled = options.richText?.enabled ?? true;
    const recommendedFaces = options.richText?.recommendedFaces ?? DEFAULT_RECOMMENDED_FACES;
    for (const faceId of recommendedFaces) {
      if (faceName(faceId) === undefined) {
        throw new Error(`Unknown face ID ${faceId} in richText.recommendedFaces.`);
      }
    }

    const debug_respondRejectedMessages = options.debug?.respondRejectedMessages ?? false;
    const debug_logAllToolCalls = options.debug?.logAllToolCalls ?? false;

    const systemPrompt: ai.SystemModelMessage = {
      role: 'system',
      content: buildSystemPrompt({
        persona: options.persona,
        disableBuiltinSecurityPrompt,
        memoryEnabled,
        webSearchEnabled: builtinWebSearchEnabled || externalWebSearchEnabled || deepseekWebSearchEnabled,
        webPageEnabled,
        githubEnabled,
        richTextEnabled,
        recommendedFaces: recommendedFaces.map((id) => ({ id, name: faceName(id) as string })),
        extraPrompt: options.extraPrompt,
      }),
      providerOptions: cacheBreakpoint,
    };

    let memoryStore: MemoryStore | undefined;
    if (memoryEnabled) {
      memoryStore = new MemoryStore(ctx.kysely, {
        maxWindow: maxMemoryWindow,
        maxScopeCount: maxMemoryScopeCount,
      });
    }

    const activity = new ActivityRegistry({
      conversationLimit: options.webui?.conversationLimit ?? 100,
      warningLimit: options.webui?.warningLimit ?? 100,
      autoDecisionLimit: options.webui?.autoDecisionLimit ?? 300,
    });
    const peerNames = new PeerNameCache();
    const autoEnabled = options.auto?.enabled ?? false;
    const autoShadow = options.auto?.shadow ?? false;
    let autoScheduler: AutoScheduler | undefined;
    let autoExpertise = '';
    if (autoEnabled && options.auto) {
      const auto = options.auto;
      if (!auto.expertise?.trim()) {
        throw new Error('auto.expertise is required when auto mode is enabled.');
      }
      if (!Array.isArray(auto.groups) || auto.groups.length === 0) {
        throw new Error('auto.groups must list at least one group when auto mode is enabled.');
      }
      autoExpertise = auto.expertise.trim();
      const interject = auto.interject ?? defaultInterjectRules;
      const isProbability = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 1;
      for (const [intent, rule] of Object.entries(interject)) {
        if (!(INTENTS as readonly string[]).includes(intent)) {
          throw new Error(`Unknown intent "${intent}" in auto.interject; expected one of ${INTENTS.join(', ')}.`);
        }
        const valid =
          isProbability(rule) ||
          (typeof rule === 'object' &&
            rule !== null &&
            isProbability(rule.probability) &&
            (rule.topicFit === undefined ||
              (typeof rule.topicFit === 'number' && rule.topicFit >= 0 && rule.topicFit <= 3)));
        if (!valid) {
          throw new Error(
            `auto.interject.${intent} must be a probability between 0 and 1, or { probability, topicFit? } with topicFit between 0 and 3.`,
          );
        }
      }
      const intentHints = auto.intentHints ?? {};
      for (const [intent, hints] of Object.entries(intentHints)) {
        if (!(INTENTS as readonly string[]).includes(intent)) {
          throw new Error(`Unknown intent "${intent}" in auto.intentHints; expected one of ${INTENTS.join(', ')}.`);
        }
        if (!Array.isArray(hints) || hints.some((h) => typeof h !== 'string')) {
          throw new Error(`auto.intentHints.${intent} must be a list of strings.`);
        }
      }
      const interjectWithin = auto.interjectWithin ?? 3;
      if (!Number.isInteger(interjectWithin) || interjectWithin < 1) {
        throw new Error('auto.interjectWithin must be a positive integer.');
      }
      const decisions = new DecisionsClient(auto.decisions);
      autoScheduler = new AutoScheduler(
        decisions,
        activity,
        ctx.logger,
        (selfId, message, reply) => runChat(selfId, message, reply),
        (delayMs, callback) => ctx.timeout(delayMs, callback),
        {
          groups: new Set(auto.groups),
          profile: {
            names: auto.names ?? [],
            expertise: autoExpertise,
            avoidTopics: auto.avoidTopics ?? ['politics', 'history', 'romance or sexual content'],
          },
          thresholds: { ...defaultThresholds, ...auto.thresholds },
          interject,
          intentHints,
          interjectWithin,
          stateMessages: auto.stateMessages ?? 8,
          debounceMs: auto.debounceMs ?? 3_000,
          maxBurstWaitMs: auto.maxBurstWaitMs ?? 10_000,
          perHour: auto.budget?.perHour ?? 3,
          minIntervalMs: auto.budget?.minIntervalMs ?? 10 * 60_000,
          perUserIntervalMs: auto.budget?.perUserIntervalMs ?? 30 * 60_000,
          muteOnComplaintMs: auto.muteOnComplaintMs ?? 6 * 3_600_000,
        },
      );
      ctx.logger.info(
        `Chatsalt auto mode enabled for ${auto.groups.length} group(s) with ${auto.decisions.type}/${decisions.model}${autoShadow ? ' (shadow)' : ''}`,
      );
    }

    const memoryRecordLimit = options.webui?.memoryLimit ?? 500;
    const autoThresholds =
      autoEnabled && options.auto ? { ...defaultThresholds, ...options.auto.thresholds } : undefined;
    const autoGroups = autoEnabled && options.auto ? [...options.auto.groups] : [];
    const autoInterject = autoEnabled && options.auto ? (options.auto.interject ?? defaultInterjectRules) : undefined;
    if (ctx.webui && (options.webui?.enabled ?? true)) {
      ctx.webui.mount({
        assets: new URL('../dist/webui', import.meta.url),
        routes(api) {
          api.get('/activity', (c) =>
            c.json({
              version: pkg.version,
              chatModel: stringifyModel(chatModel),
              conversations: activity.listConversations(),
              warnings: activity.listWarnings(),
              peerNames: peerNames.snapshot(),
            }),
          );
          api.get('/auto', (c) =>
            c.json({
              enabled: autoScheduler !== undefined,
              shadow: autoShadow,
              groups: autoGroups,
              thresholds: autoThresholds,
              interject: autoInterject,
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
            const id = Number(c.req.param('id'));
            if (!Number.isSafeInteger(id) || id <= 0) {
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
            const id = Number(c.req.param('id'));
            if (!Number.isSafeInteger(id) || id <= 0) {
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
      ctx.logger.info('Chatsalt WebUI registered at /webui/chatsalt/');
    }

    function shouldTriggerChat(selfId: number, message: milky.IncomingMessage): boolean {
      if (message.sender_id === selfId) {
        return false;
      }
      if (message.message_scene === 'temp') {
        return false;
      }
      if (message.message_scene === 'friend' && message.peer_id !== selfId) {
        return true;
      }
      // group
      if (message.message_scene === 'group') {
        const [first] = message.segments;
        if (!first) {
          return false;
        }
        if (first.type === 'reply' && first.data.sender_id === selfId) {
          return true;
        }
        if (message.segments.some((seg) => seg.type === 'mention' && seg.data.user_id === selfId)) {
          return true;
        }
      }
      // keyword trigger
      if (triggerKeywords.length > 0) {
        if (
          message.segments.some(
            (seg) => seg.type === 'text' && triggerKeywords.some((kw) => seg.data.text.includes(kw)),
          )
        ) {
          return true;
        }
      }
      return false;
    }

    ctx.on('group_name_change', ({ data }) => {
      peerNames.set('group', data.group_id, data.new_group_name);
    });

    ctx.on('message_receive', async ({ self_id, data }) => {
      peerNames.observeMessage(data);
      const triggered = shouldTriggerChat(self_id, data);
      if (data.message_scene === 'group') {
        autoScheduler?.observe(self_id, data, triggered);
      }
      if (!triggered || data.message_scene === 'temp') {
        return;
      }
      if (data.message_scene === 'group' && autoScheduler) {
        await autoScheduler.runExclusive(data.peer_id, () => runChat(self_id, data));
      } else {
        await runChat(self_id, data);
      }
    });

    /**
     * Generates and sends a reply to `data`. With `autoReply`, auto mode decided to speak: no reactions are
     * shown, `no_reply` always suppresses the reply, and shadow mode records the reply without sending it.
     */
    async function runChat(
      self_id: number,
      data: milky.IncomingFriendMessage | milky.IncomingGroupMessage,
      autoReply?: AutoReply,
    ): Promise<void> {
      const isAuto = autoReply !== undefined;
      const startedAt = performance.now();
      let toolCallCount = 0;
      let toolDurationMs = 0;
      const toolActivity = new Map<string, { callCount: number; durationMs: number }>();

      const reactedFaces = new Set<number>();
      const face_PressButton = 424; // processing
      const face_OpenEyes = 289; // calling vision
      const face_Learn = 481; // calling memory
      const face_Busy = 373; // calling web search, github, get message
      const face_Reject = 479; // rejected
      const face_Tremble = 41; // error

      async function reactFaceIfNotReacted(faceId: number) {
        if (data.message_scene === 'group' && !isAuto && !reactedFaces.has(faceId)) {
          try {
            await ctx.client.send_group_message_reaction({
              group_id: data.peer_id,
              message_seq: data.message_seq,
              reaction: String(faceId),
            });
          } catch (error) {
            ctx.logger.warn(
              `Failed to react with face ${faceId} to message ${data.message_seq} in group ${data.peer_id}`,
              error,
            );
          }
          reactedFaces.add(faceId);
        }
      }

      const senderName = extractSenderName(data);
      const recordContext = {
        selfId: self_id,
        scene: data.message_scene,
        peerId: data.peer_id,
        senderId: data.sender_id,
        senderName,
        messageSeq: data.message_seq,
      };
      const conversationContext = {
        ...recordContext,
        input: summarizeMessage(data),
        autoReason: autoReply?.reason,
        autoIntent: autoReply?.intent,
      };
      const getActivityMetrics = () => ({
        durationMs: performance.now() - startedAt,
        toolCallCount,
        toolDurationMs,
        toolActivity: Array.from(toolActivity, ([name, metrics]) => ({ name, ...metrics })),
      });

      try {
        if (data.message_scene === 'group' && !isAuto) {
          await ctx.client.send_group_message_reaction({
            group_id: data.peer_id,
            message_seq: data.message_seq,
            reaction: String(face_PressButton),
          }); // this react does not catch, to test message ability
        }
        // An auto-mode target may be slightly older than the newest message; the model should see what
        // followed it, such as someone having answered already.
        const endSeq = Math.max(autoReply?.latestSeq ?? data.message_seq, data.message_seq);
        const history = await fetchAnchoredHistory(ctx, { ...data, message_seq: endSeq }, contextWindow, contextStep);
        // The history normally contains the triggering message; add it if storage has not caught up.
        const threadMessages = history.some((message) => message.message_seq === data.message_seq)
          ? history
          : [...history, data].sort((a, b) => a.message_seq - b.message_seq);
        const targetIsLatest = threadMessages.at(-1)?.message_seq === data.message_seq;
        const thread: ThreadResources = { resources: {}, files: {}, forwards: {} };
        const threadXml: string[] = [];
        // Only users seen in the thread may be mentioned, so the model cannot be talked into pinging strangers.
        const mentionable = new Map<number, string>();
        for (const message of threadMessages) {
          mentionable.set(message.sender_id, extractSenderName(message));
          for (const segment of message.segments) {
            if (segment.type === 'mention' && !mentionable.has(segment.data.user_id)) {
              mentionable.set(segment.data.user_id, segment.data.name);
            }
          }
          const rendered = await xmlify(ctx, message, { maxForwardDepth, inThread: true });
          threadXml.push(rendered.xmlContent);
          Object.assign(thread.resources, rendered.resources);
          Object.assign(thread.files, rendered.files);
          Object.assign(thread.forwards, rendered.forwards);
        }
        const memoryScope = {
          selfId: self_id,
          scene: data.message_scene,
          peerId: data.peer_id,
        };

        const pendingImages: PendingImage[] = [];
        const tools: Record<string, ai.Tool> = {};
        if (!options.visionModel || options.visionModel === options.chatModel) {
          tools.view_image = viewImageTool({ ctx, thread, pendingImages });
        } else {
          tools.describe_image = describeImageTool({ ctx, thread, visionModel });
        }
        tools.get_message = getMessageTool({
          ctx,
          scene: data.message_scene,
          peerId: data.peer_id,
          thread,
        });
        if (memoryStore) {
          Object.assign(tools, memoryTools(memoryStore, memoryScope));
        }
        if (builtinWebSearchEnabled) {
          if (typeof chatModel === 'string') {
            throw new Error('Assertion failed: chatModel must be an object when builtinWebSearch is enabled.');
          } else {
            tools.web_search = providerWebSearchToolForModel(chatModel);
          }
        }
        if (externalWebSearchEnabled) {
          tools.web_search = externalWebSearchTool({ ctx, model: externalWebSearchModel });
        }
        if (deepseekSearchClient) {
          tools.web_search = deepseekWebSearchTool({
            ctx,
            client: deepseekSearchClient,
            question: extractQuestionText(data, self_id),
          });
        }
        if (webPageEnabled) {
          tools.open_web_page = openWebPageTool({
            ctx,
            timeoutMs: webPageTimeoutMs,
            maxResponseBytes: webPageMaxResponseBytes,
            maxContentLength: webPageMaxContentLength,
            maxRedirects: webPageMaxRedirects,
          });
        }
        if (githubEnabled) {
          Object.assign(tools, githubTools({ token: githubToken, preset: 'repo-explorer' }));
        }

        const { text } = await ai.generateText({
          model: chatModel,
          instructions: systemPrompt,
          messages: [
            buildPromptMessage({
              selfId: self_id,
              scene: data.message_scene,
              peerId: data.peer_id,
              senderId: data.sender_id,
              senderName,
              messageSeq: data.message_seq,
              targetIsLatest,
              thread: threadXml,
              memories: await memoryStore?.recall(memoryScope),
              auto: autoReply
                ? {
                    reason: autoReply.reason,
                    intent: autoReply.intent,
                    intentEnabled: autoReply.intentEnabled,
                    expertise: autoExpertise,
                  }
                : undefined,
            }),
          ],
          tools: tools,
          temperature: temperature,
          ...(reasoning !== undefined ? { reasoning } : {}),
          stopWhen: ai.stepCountIs(maxToolSteps),
          prepareStep: ({ stepNumber, messages }) => {
            const nextMessages = appendPendingImages(messages, pendingImages);
            const cached = cacheLatestStepMessage({ stepNumber, messages: nextMessages });
            if (cached) {
              return cached;
            }
            return nextMessages === messages ? undefined : { messages: nextMessages };
          },
          // Keep multi-step Responses API calls stateless so follow-up steps send full items
          // (including encrypted reasoning) instead of server-stored `item_reference` pointers.
          providerOptions: {
            openai: { store: false },
          },
          onToolExecutionStart: (e) => {
            if (debug_logAllToolCalls) {
              ctx.logger.debug(`Tool call (${e.toolCall.toolName}) <- ${JSON.stringify(e.toolCall.input)}`);
            }
            switch (e.toolCall.toolName) {
              case 'describe_image':
              case 'view_image':
                reactFaceIfNotReacted(face_OpenEyes);
                break;
              case 'add_memory':
              case 'update_memory':
              case 'delete_memory':
                reactFaceIfNotReacted(face_Learn);
                break;
              default: // get_message, web_search, github tools
                reactFaceIfNotReacted(face_Busy);
                break;
            }
          },
          onToolExecutionEnd: (e) => {
            toolCallCount += 1;
            toolDurationMs += e.toolExecutionMs;
            const metrics = toolActivity.get(e.toolCall.toolName);
            if (metrics) {
              metrics.callCount += 1;
              metrics.durationMs += e.toolExecutionMs;
            } else {
              toolActivity.set(e.toolCall.toolName, {
                callCount: 1,
                durationMs: e.toolExecutionMs,
              });
            }
            if (e.toolOutput.type === 'tool-error') {
              ctx.logger.warn(`Tool call (${e.toolCall.toolName}) failed`, e.toolOutput.error);
              activity.recordWarning({
                ...recordContext,
                kind: 'tool',
                message: `工具 ${e.toolCall.toolName} 调用失败`,
                detail: stringifyError(e.toolOutput.error),
              });
            } else {
              // toolOutput.type === 'tool-success'
              if (debug_logAllToolCalls) {
                ctx.logger.debug(
                  `Tool call (${e.toolCall.toolName}) -> ${JSON.stringify(e.toolOutput.output)} (${e.toolExecutionMs}ms)`,
                );
              }
            }
          },
        });

        const declined = text.trimStart().startsWith('no_reply');
        if (isAuto && declined) {
          // Declining is the expected way out of an auto-mode interjection, not a warning.
          activity.recordConversation({
            ...conversationContext,
            output: text,
            outcome: 'skipped',
            ...getActivityMetrics(),
          });
          return;
        }
        if (declined && !debug_respondRejectedMessages) {
          ctx.logger.warn(`Rejected message from ${data.sender_id} in ${data.message_scene} ${data.peer_id}: ${text}`);
          activity.recordConversation({
            ...conversationContext,
            output: text,
            outcome: 'rejected',
            ...getActivityMetrics(),
          });
          activity.recordWarning({
            ...recordContext,
            kind: 'rejected',
            message: '模型拒绝回复',
            detail: text,
          });
          reactFaceIfNotReacted(face_Reject);
          return;
        }

        if (isAuto && autoShadow) {
          activity.recordConversation({
            ...conversationContext,
            output: text,
            outcome: 'shadow',
            ...getActivityMetrics(),
          });
          return;
        }

        mentionable.delete(self_id);
        const parsed = richTextEnabled
          ? parseMilkyCodes(text, { scene: data.message_scene, mentions: mentionable })
          : { segments: msg`${text}`, plain: text, dropped: [] };
        if (parsed.dropped.length > 0) {
          ctx.logger.warn(`Dropped milky codes from reply to ${data.message_seq}: ${parsed.dropped.join(' ')}`);
          activity.recordWarning({
            ...recordContext,
            kind: 'generation',
            message: '回复中有无效的 milky 码，已丢弃',
            detail: parsed.dropped.join(' '),
          });
        }
        if (parsed.segments.length === 0) {
          activity.recordConversation({
            ...conversationContext,
            output: text,
            outcome: 'skipped',
            ...getActivityMetrics(),
          });
          return;
        }

        // An interjection on the newest message reads more naturally without a quote.
        const quote =
          !isAuto || data.message_scene !== 'group' || autoScheduler?.hasNewerMessage(data.peer_id, data.message_seq);
        const message = quote ? [seg.reply(data.message_seq), ...parsed.segments] : parsed.segments;
        switch (data.message_scene) {
          case 'friend':
            await ctx.client.send_private_message({ user_id: data.sender_id, message });
            break;
          case 'group': {
            const sent = await ctx.client.send_group_message({ group_id: data.peer_id, message });
            autoScheduler?.recordBotMessage(data.peer_id, sent.message_seq, parsed.plain);
            break;
          }
        }
        activity.recordConversation({
          ...conversationContext,
          output: text,
          outcome: 'replied',
          ...getActivityMetrics(),
        });
      } catch (error) {
        activity.recordWarning({
          ...recordContext,
          kind: 'generation',
          message: isAuto ? '自动模式对话处理失败' : '对话处理失败',
          detail: stringifyError(error),
        });
        reactFaceIfNotReacted(face_Tremble);
        ctx.logger.error('对话处理失败', error);
      }
    }

    const chatsalt = ctx.router.group('chatsalt');

    chatsalt.command('inspect').execute(async (session) => {
      const information: string[] = [];
      information.push(`===== Chatsalt 信息 =====`);
      information.push(`版本: ${pkg.version}`);
      information.push(`对话模型: ${stringifyModel(chatModel)}`);
      if (reasoning) {
        information.push(`推理等级: ${reasoning}`);
      }
      if (options.visionModel && options.visionModel !== options.chatModel) {
        information.push(`视觉模型: ${stringifyModel(visionModel)}`);
      }
      if (externalWebSearchEnabled) {
        information.push(`网页搜索模型: ${stringifyModel(externalWebSearchModel)}`);
      }
      if (deepseekWebSearchEnabled) {
        information.push('网页搜索: DeepSeek Search API');
      }
      await session.reply(msg`${information.join('\n')}`);
    });

    chatsalt
      .filter((session) => session.raw.message_scene === 'group' && owners.includes(session.raw.sender_id))
      .command('rename')
      .arg('newName', param.greedy())
      .execute(async (session, { newName }) => {
        await ctx.client.set_group_member_card({
          group_id: session.raw.peer_id,
          user_id: session.selfId,
          card: newName,
        });
        await session.reply(msg`已将机器人昵称修改为 ${newName}`);
      });
  },
});

export default ChatsaltPlugin;
