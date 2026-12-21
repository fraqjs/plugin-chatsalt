import { type Context, msg, seg } from '@fraqjs/fraq';
import { ai } from '@fraqjs/plugin-ai';

import { type ActivityRegistry, summarizeMessage, type ToolActivityRecord } from '../activity';
import type { AutoReply } from '../auto/scheduler';
import { cacheLatestStepMessage } from '../cache';
import type { ResolvedConfig } from '../config';
import type { MemoryStore } from '../memory';
import { parseMilkyCodes } from '../milky';
import { buildPromptMessage, extractSenderName } from '../prompt';
import {
  appendPendingImages,
  buildChatTools,
  extractQuestionText,
  type PendingImage,
  type WebSearchRuntime,
} from '../tool';
import { stringifyError } from '../utils';
import { ChatReactions } from './reactions';
import { buildThreadContext, type ChatMessage, type ThreadContext } from './thread';
import {
  type PreloadedImage,
  truncateWorkingText,
  type WorkingContextScope,
  type WorkingContextStore,
} from './working-context';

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
  workingContext?: WorkingContextStore;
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

const SELF_RECORDED_TOOLS = new Set([
  'view_image',
  'describe_image',
  'get_message',
  'web_search',
  'open_web_page',
  'add_memory',
  'update_memory',
  'delete_memory',
]);

function extractRepliedSeqs(message: ChatMessage): number[] {
  const seqs: number[] = [];
  for (const segment of message.segments) {
    if (segment.type === 'reply') {
      seqs.push(segment.data.message_seq);
    }
  }
  return seqs;
}

function summarizeExternalToolOutput(output: unknown): string {
  if (typeof output === 'string') {
    return truncateWorkingText(output.replace(/\s+/g, ' '), 1000);
  }
  try {
    return truncateWorkingText(JSON.stringify(output), 1000);
  } catch {
    return '';
  }
}

function formatBuiltinSearchNote(
  question: string,
  replyText: string,
  sources: ReadonlyArray<{ sourceType: string; url?: string; title?: string }>,
): string | undefined {
  const urlSources = sources.filter(
    (source): source is { sourceType: 'url'; url: string; title?: string } =>
      source.sourceType === 'url' && typeof source.url === 'string' && source.url.length > 0,
  );
  if (urlSources.length === 0) {
    return undefined;
  }
  const seen = new Set<string>();
  const lines: string[] = [];
  if (question) {
    lines.push(`问题：${truncateWorkingText(question, 160)}`);
  }
  if (replyText.trim()) {
    lines.push(`要点：${truncateWorkingText(replyText.replace(/\s+/g, ' '), 400)}`);
  }
  lines.push('参考来源：');
  for (const source of urlSources) {
    if (seen.has(source.url)) {
      continue;
    }
    seen.add(source.url);
    lines.push(`- ${source.title ? `${source.title} (${source.url})` : source.url}`);
    if (seen.size >= 5) {
      break;
    }
  }
  return lines.join('\n');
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
    const { ctx, config, chatModel, visionModel, webSearch, systemPrompt, memoryStore, workingContext, activity } =
      this.deps;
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

      const memoryScope: WorkingContextScope = {
        selfId,
        scene: data.message_scene,
        peerId: data.peer_id,
      };
      workingContext?.hydrateCachedResources(memoryScope, threadCtx.thread);

      const repliedSeqs = extractRepliedSeqs(data);
      const preloadedImages: PreloadedImage[] =
        workingContext && !visionModel
          ? workingContext.selectPreloadedImages(memoryScope, {
              currentSeq: data.message_seq,
              repliedSeqs,
              threadResources: threadCtx.thread.resources,
            })
          : [];
      const workingNotes = workingContext ? workingContext.listNotes(memoryScope) : [];
      const viewedImageIds = new Set<string>(preloadedImages.map((image) => image.imageId));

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
        workingContext,
        viewedImageIds,
        webSearch,
        webPage: config.webPage.enabled ? config.webPage.options : undefined,
        githubToken: config.github.enabled ? config.github.token : undefined,
      });

      const generation = await this.generateText({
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
            workingNotes,
            preloadedImages,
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
          } else {
            if (workingContext && !SELF_RECORDED_TOOLS.has(e.toolCall.toolName)) {
              const summary = summarizeExternalToolOutput(e.toolOutput.output);
              if (summary) {
                const inputKey = truncateWorkingText(JSON.stringify(e.toolCall.input ?? {}), 120);
                workingContext.recordNote(memoryScope, {
                  key: `github:${e.toolCall.toolName}:${inputKey}`,
                  kind: 'github',
                  title: `GitHub ${e.toolCall.toolName}(${inputKey})`,
                  content: summary,
                });
              }
            }
            if (config.debug.logAllToolCalls) {
              ctx.logger.debug(
                `Tool call (${e.toolCall.toolName}) -> ${JSON.stringify(e.toolOutput.output)} (${e.toolExecutionMs}ms)`,
              );
            }
          }
        },
      });

      const { text } = generation;
      if (
        workingContext &&
        webSearch.mode === 'builtin' &&
        !text.trimStart().startsWith('no_reply') &&
        Array.isArray(generation.sources) &&
        generation.sources.length > 0
      ) {
        const question = extractQuestionText(data, selfId);
        const content = formatBuiltinSearchNote(question, text, generation.sources);
        if (content) {
          const keySuffix = question ? question.toLowerCase().slice(0, 80) : String(data.message_seq);
          workingContext.recordNote(memoryScope, {
            key: `web_search:builtin:${keySuffix}`,
            kind: 'web_search',
            title: question ? `内置网页搜索「${truncateWorkingText(question, 60)}」` : '内置网页搜索结果',
            content,
          });
        }
      }

      await this.deliverReply({
        selfId,
        data,
        text,
        isAuto,
        threadCtx,
        memoryScope,
        viewedImageIds,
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
    memoryScope: WorkingContextScope;
    viewedImageIds: Set<string>;
    recordContext: RecordContext;
    conversationContext: ConversationContext;
    metrics: ChatMetricsTracker;
    reactions: ChatReactions;
  }): Promise<void> {
    const { ctx, config, workingContext, activity, hooks } = this.deps;
    const {
      selfId,
      data,
      text,
      isAuto,
      threadCtx,
      memoryScope,
      viewedImageIds,
      recordContext,
      conversationContext,
      metrics,
      reactions,
    } = params;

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
      case 'friend': {
        const sent = await ctx.client.send_private_message({ user_id: data.sender_id, message });
        if (workingContext && viewedImageIds.size > 0) {
          workingContext.linkImagesToReplySeq(memoryScope, viewedImageIds, sent.message_seq);
        }
        break;
      }
      case 'group': {
        const sent = await ctx.client.send_group_message({ group_id: data.peer_id, message });
        if (workingContext && viewedImageIds.size > 0) {
          workingContext.linkImagesToReplySeq(memoryScope, viewedImageIds, sent.message_seq);
        }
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
