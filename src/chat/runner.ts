import { type Context, msg, seg } from '@fraqjs/fraq';
import { ai } from '@fraqjs/plugin-ai';

import { type ActivityRegistry, summarizeMessage, type ToolActivityRecord } from '../activity';
import type { AutoReply } from '../auto/scheduler';
import { cacheLatestStepMessage } from '../cache';
import type { ResolvedConfig } from '../config';
import type { MemoryStore } from '../memory';
import { parseMilkyCodes } from '../milky';
import { buildPromptMessage, extractSenderName } from '../prompt';
import { appendPendingImages, buildChatTools, type PendingImage, type WebSearchRuntime } from '../tool';
import { stringifyError } from '../utils';
import { ChatReactions } from './reactions';
import { buildThreadContext, type ChatMessage, type ThreadContext } from './thread';

export interface ChatHooks {
  /** Checked right before sending an auto-mode group reply to decide whether to quote the target message. */
  hasNewerMessage?: (groupId: number, messageSeq: number) => boolean;
  /** Called after a group reply is sent so external coordinators (e.g. AutoScheduler) can observe bot output. */
  onGroupMessageSent?: (groupId: number, messageSeq: number, plainText: string) => void;
}

export interface ChatRunnerDeps {
  ctx: Context;
  config: ResolvedConfig;
  chatModel: ai.LanguageModel;
  visionModel?: ai.LanguageModel;
  webSearch: WebSearchRuntime;
  systemPrompt: ai.SystemModelMessage;
  memoryStore?: MemoryStore;
  activity: ActivityRegistry;
  hooks?: ChatHooks;
  /** Overridable for testing. */
  generateText?: typeof ai.generateText;
  /** Overridable for testing. */
  buildThread?: typeof buildThreadContext;
}

interface RecordContext {
  selfId: number;
  scene: 'friend' | 'group';
  peerId: number;
  senderId: number;
  senderName: string;
  messageSeq: number;
}

interface ConversationContext extends RecordContext {
  input: string;
  autoReason?: string;
  autoIntent?: string;
}

class ChatMetricsTracker {
  private readonly startedAt = performance.now();
  private toolCallCount = 0;
  private toolDurationMs = 0;
  private readonly toolActivity = new Map<string, { callCount: number; durationMs: number }>();

  recordToolCall(name: string, durationMs: number): void {
    this.toolCallCount += 1;
    this.toolDurationMs += durationMs;
    const entry = this.toolActivity.get(name);
    if (entry) {
      entry.callCount += 1;
      entry.durationMs += durationMs;
    } else {
      this.toolActivity.set(name, { callCount: 1, durationMs });
    }
  }

  snapshot(): {
    durationMs: number;
    toolCallCount: number;
    toolDurationMs: number;
    toolActivity: ToolActivityRecord[];
  } {
    return {
      durationMs: performance.now() - this.startedAt,
      toolCallCount: this.toolCallCount,
      toolDurationMs: this.toolDurationMs,
      toolActivity: Array.from(this.toolActivity, ([name, metrics]) => ({ name, ...metrics })),
    };
  }
}

export class ChatRunner {
  private readonly generateText: typeof ai.generateText;
  private readonly buildThread: typeof buildThreadContext;

  constructor(private readonly deps: ChatRunnerDeps) {
    this.generateText = deps.generateText ?? ai.generateText;
    this.buildThread = deps.buildThread ?? buildThreadContext;
  }

  /**
   * Generates and sends a reply to `data`. With `autoReply`, auto mode decided to speak: no reactions are
   * shown, `no_reply` always suppresses the reply, and shadow mode records the reply without sending it.
   */
  async run(selfId: number, data: ChatMessage, autoReply?: AutoReply): Promise<void> {
    const { ctx, config, chatModel, visionModel, webSearch, systemPrompt, memoryStore, activity } = this.deps;
    const isAuto = autoReply !== undefined;
    const metrics = new ChatMetricsTracker();
    const reactions = new ChatReactions(ctx, data, !isAuto);

    const senderName = extractSenderName(data);
    const recordContext: RecordContext = {
      selfId,
      scene: data.message_scene,
      peerId: data.peer_id,
      senderId: data.sender_id,
      senderName,
      messageSeq: data.message_seq,
    };
    const conversationContext: ConversationContext = {
      ...recordContext,
      input: summarizeMessage(data),
      autoReason: autoReply?.reason,
      autoIntent: autoReply?.intent,
    };

    try {
      await reactions.markProcessing();

      // An auto-mode target may be slightly older than the newest message; the model should see what
      // followed it, such as someone having answered already.
      const endSeq = Math.max(autoReply?.latestSeq ?? data.message_seq, data.message_seq);
      const threadCtx = await this.buildThread({
        ctx,
        message: data,
        endSeq,
        contextWindow: config.contextWindow,
        contextStep: config.contextStep,
        maxForwardDepth: config.maxForwardDepth,
      });

      const memoryScope = {
        selfId,
        scene: data.message_scene,
        peerId: data.peer_id,
      };
      const pendingImages: PendingImage[] = [];
      const tools = buildChatTools({
        ctx,
        selfId,
        message: data,
        thread: threadCtx.thread,
        pendingImages,
        visionModel,
        memoryStore,
        memoryScope,
        webSearch,
        webPage: config.webPage.enabled ? config.webPage.options : undefined,
        githubToken: config.github.enabled ? config.github.token : undefined,
      });

      const { text } = await this.generateText({
        model: chatModel,
        instructions: systemPrompt,
        messages: [
          buildPromptMessage({
            selfId,
            scene: data.message_scene,
            peerId: data.peer_id,
            senderId: data.sender_id,
            senderName,
            messageSeq: data.message_seq,
            targetIsLatest: threadCtx.targetIsLatest,
            thread: threadCtx.threadXml,
            memories: await memoryStore?.recall(memoryScope),
            auto: autoReply
              ? {
                  reason: autoReply.reason,
                  intent: autoReply.intent,
                  intentEnabled: autoReply.intentEnabled,
                  expertise: config.auto?.expertise ?? '',
                }
              : undefined,
          }),
        ],
        tools,
        temperature: config.temperature,
        ...(config.reasoning !== undefined ? { reasoning: config.reasoning } : {}),
        stopWhen: ai.stepCountIs(config.maxToolSteps),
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
          if (config.debug.logAllToolCalls) {
            ctx.logger.debug(`Tool call (${e.toolCall.toolName}) <- ${JSON.stringify(e.toolCall.input)}`);
          }
          void reactions.reactForTool(e.toolCall.toolName);
        },
        onToolExecutionEnd: (e) => {
          metrics.recordToolCall(e.toolCall.toolName, e.toolExecutionMs);
          if (e.toolOutput.type === 'tool-error') {
            ctx.logger.warn(`Tool call (${e.toolCall.toolName}) failed`, e.toolOutput.error);
            activity.recordWarning({
              ...recordContext,
              kind: 'tool',
              message: `工具 ${e.toolCall.toolName} 调用失败`,
              detail: stringifyError(e.toolOutput.error),
            });
          } else if (config.debug.logAllToolCalls) {
            ctx.logger.debug(
              `Tool call (${e.toolCall.toolName}) -> ${JSON.stringify(e.toolOutput.output)} (${e.toolExecutionMs}ms)`,
            );
          }
        },
      });

      await this.deliverReply({
        selfId,
        data,
        text,
        isAuto,
        threadCtx,
        recordContext,
        conversationContext,
        metrics,
        reactions,
      });
    } catch (error) {
      activity.recordWarning({
        ...recordContext,
        kind: 'generation',
        message: isAuto ? '自动模式对话处理失败' : '对话处理失败',
        detail: stringifyError(error),
      });
      void reactions.markError();
      ctx.logger.error('对话处理失败', error);
    }
  }

  private async deliverReply(params: {
    selfId: number;
    data: ChatMessage;
    text: string;
    isAuto: boolean;
    threadCtx: ThreadContext;
    recordContext: RecordContext;
    conversationContext: ConversationContext;
    metrics: ChatMetricsTracker;
    reactions: ChatReactions;
  }): Promise<void> {
    const { ctx, config, activity, hooks } = this.deps;
    const { selfId, data, text, isAuto, threadCtx, recordContext, conversationContext, metrics, reactions } = params;

    const declined = text.trimStart().startsWith('no_reply');
    if (isAuto && declined) {
      // Declining is the expected way out of an auto-mode interjection, not a warning.
      activity.recordConversation({
        ...conversationContext,
        output: text,
        outcome: 'skipped',
        ...metrics.snapshot(),
      });
      return;
    }
    if (declined && !config.debug.respondRejectedMessages) {
      ctx.logger.warn(`Rejected message from ${data.sender_id} in ${data.message_scene} ${data.peer_id}: ${text}`);
      activity.recordConversation({
        ...conversationContext,
        output: text,
        outcome: 'rejected',
        ...metrics.snapshot(),
      });
      activity.recordWarning({
        ...recordContext,
        kind: 'rejected',
        message: '模型拒绝回复',
        detail: text,
      });
      void reactions.markRejected();
      return;
    }

    if (isAuto && (config.auto?.shadow ?? false)) {
      activity.recordConversation({
        ...conversationContext,
        output: text,
        outcome: 'shadow',
        ...metrics.snapshot(),
      });
      return;
    }

    threadCtx.mentionable.delete(selfId);
    const parsed = config.richText.enabled
      ? parseMilkyCodes(text, { scene: data.message_scene, mentions: threadCtx.mentionable })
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
        ...metrics.snapshot(),
      });
      return;
    }

    // An interjection on the newest message reads more naturally without a quote.
    const quote =
      !isAuto || data.message_scene !== 'group' || Boolean(hooks?.hasNewerMessage?.(data.peer_id, data.message_seq));
    const message = quote ? [seg.reply(data.message_seq), ...parsed.segments] : parsed.segments;
    switch (data.message_scene) {
      case 'friend':
        await ctx.client.send_private_message({ user_id: data.sender_id, message });
        break;
      case 'group': {
        const sent = await ctx.client.send_group_message({ group_id: data.peer_id, message });
        hooks?.onGroupMessageSent?.(data.peer_id, sent.message_seq, parsed.plain);
        break;
      }
    }
    activity.recordConversation({
      ...conversationContext,
      output: text,
      outcome: 'replied',
      ...metrics.snapshot(),
    });
  }
}
