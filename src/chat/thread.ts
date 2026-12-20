import type { Context, milky } from '@fraqjs/fraq';
import { xmlify } from '@fraqjs/plugin-ai';

import { extractSenderName } from '../prompt';
import type { ThreadResources } from '../tool';

const HISTORY_PAGE_LIMIT = 30; // upper bound of get_history_messages' `limit` in the Milky protocol

export type ChatMessage = milky.IncomingFriendMessage | milky.IncomingGroupMessage;

/**
 * Fetches the history ending at `message`, starting after a seq anchor that only advances every
 * `contextStep` messages. Between advances, consecutive requests share the same oldest message and
 * the thread only grows at its end, so its serialized prefix stays cacheable. The window spans
 * `contextWindow` to `contextWindow + contextStep - 1` seqs; seqs missing from storage (such as
 * recalled messages) shrink it without moving the anchor.
 */
export async function fetchAnchoredHistory(
  ctx: Context,
  message: ChatMessage,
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

export interface BuildThreadContextOptions {
  ctx: Context;
  message: ChatMessage;
  endSeq: number;
  contextWindow: number;
  contextStep: number;
  maxForwardDepth: number;
}

export interface ThreadContext {
  threadMessages: milky.IncomingMessage[];
  targetIsLatest: boolean;
  threadXml: string[];
  thread: ThreadResources;
  /** Users seen in the thread, used to restrict `[milky:mention-QQ]` so the model cannot ping strangers. */
  mentionable: Map<number, string>;
}

export async function buildThreadContext({
  ctx,
  message,
  endSeq,
  contextWindow,
  contextStep,
  maxForwardDepth,
}: BuildThreadContextOptions): Promise<ThreadContext> {
  const history = await fetchAnchoredHistory(ctx, { ...message, message_seq: endSeq }, contextWindow, contextStep);
  // The history normally contains the triggering message; add it if storage has not caught up.
  const threadMessages = history.some((m) => m.message_seq === message.message_seq)
    ? history
    : [...history, message].sort((a, b) => a.message_seq - b.message_seq);
  const targetIsLatest = threadMessages.at(-1)?.message_seq === message.message_seq;

  const thread: ThreadResources = { resources: {}, files: {}, forwards: {} };
  const threadXml: string[] = [];
  const mentionable = new Map<number, string>();

  for (const item of threadMessages) {
    mentionable.set(item.sender_id, extractSenderName(item));
    for (const segment of item.segments) {
      if (segment.type === 'mention' && !mentionable.has(segment.data.user_id)) {
        mentionable.set(segment.data.user_id, segment.data.name);
      }
    }
    const rendered = await xmlify(ctx, item, { maxForwardDepth, inThread: true });
    threadXml.push(rendered.xmlContent);
    Object.assign(thread.resources, rendered.resources);
    Object.assign(thread.files, rendered.files);
    Object.assign(thread.forwards, rendered.forwards);
  }

  return {
    threadMessages,
    targetIsLatest,
    threadXml,
    thread,
    mentionable,
  };
}
