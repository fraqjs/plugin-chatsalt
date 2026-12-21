import { anthropic } from '@ai-sdk/anthropic';
import { google } from '@ai-sdk/google';
import { openai } from '@ai-sdk/openai';
import type { Context, milky } from '@fraqjs/fraq';
import { ai, type XmlifyContext, xmlify } from '@fraqjs/plugin-ai';
import { createGithubTools as githubTools } from '@github-tools/sdk';
import z from 'zod';

import { truncateWorkingText, type WorkingContextScope, type WorkingContextStore } from './chat/working-context';
import { type DeepSeekSearchClient, DeepSeekSearchError } from './deepseek-search';
import { type FetchedImage, fetchImage } from './image';
import type { MemoryScope, MemoryStore } from './memory';
import { stringifyError } from './utils';
import { fetchWebPage, type WebPageContent, type WebPageOptions } from './web-page';

/** Resources referenced by the thread, keyed by the stable ids that appear in its XML. */
export type ThreadResources = Omit<XmlifyContext, 'xmlContent'>;

export interface PendingImage extends FetchedImage {
  imageId: string;
}

export type ImageFetcher = (url: string, options?: { signal?: AbortSignal }) => Promise<FetchedImage>;

function resolveImageUrl(
  thread: ThreadResources,
  imageId: string,
): { ok: true; url: string } | { ok: false; error: string } {
  if (imageId.startsWith('avatar:')) {
    const uin = imageId.slice('avatar:'.length).trim();
    if (!/^\d+$/.test(uin)) {
      return { ok: false, error: `无效的头像 id: ${imageId}` };
    }
    return { ok: true, url: `https://q1.qlogo.cn/g?b=qq&nk=${uin}&s=640` };
  }
  const imageInfo = thread.resources[imageId];
  if (!imageInfo) {
    return { ok: false, error: `找不到 id 为 ${imageId} 的图片资源。` };
  }
  return { ok: true, url: imageInfo.url };
}

/**
 * Drains images queued by `view_image` during the previous tool step and appends them as a single
 * `user` message so vision models receive them via universal user-message image parts instead of
 * provider-dependent multimodal `tool-result` payloads.
 */
export function appendPendingImages(messages: ai.ModelMessage[], pendingImages: PendingImage[]): ai.ModelMessage[] {
  if (pendingImages.length === 0) {
    return messages;
  }
  const batch = pendingImages.splice(0);
  return [
    ...messages,
    {
      role: 'user',
      content: batch.flatMap((image) => [
        { type: 'text', text: `[图片 ${image.imageId}]` },
        { type: 'file', mediaType: image.mediaType, data: { type: 'data', data: image.data } },
      ]),
    },
  ];
}

export interface ViewImageToolOptions {
  ctx?: Context;
  thread: ThreadResources;
  pendingImages: PendingImage[];
  fetchImage?: ImageFetcher;
  workingContext?: WorkingContextStore;
  workingScope?: WorkingContextScope;
  triggerSeq?: number;
  viewedImageIds?: Set<string>;
}

type ViewImageToolOutput = { ok: true; result: string } | { ok: false; error: string };

export function viewImageTool({
  ctx,
  thread,
  pendingImages,
  fetchImage: downloadImage = fetchImage,
  workingContext,
  workingScope,
  triggerSeq,
  viewedImageIds,
}: ViewImageToolOptions): ai.Tool {
  return ai.tool({
    description: '查看图片内容',
    inputSchema: z.object({
      imageId: z.string().describe('图片的 id，可以是普通图片 id 或 avatar:QQ号 格式'),
    }),
    execute: async (input, { abortSignal }): Promise<ViewImageToolOutput> => {
      try {
        let image =
          workingContext && workingScope ? workingContext.getCachedImage(workingScope, input.imageId) : undefined;
        if (!image) {
          const resolved = resolveImageUrl(thread, input.imageId);
          if (!resolved.ok) {
            return resolved;
          }
          image = await downloadImage(resolved.url, { signal: abortSignal });
        }
        if (workingContext && workingScope) {
          workingContext.rememberImage(workingScope, input.imageId, image, {
            triggerSeq,
            markViewed: true,
          });
        }
        viewedImageIds?.add(input.imageId);
        pendingImages.push({ imageId: input.imageId, ...image });
        return { ok: true, result: `图片 ${input.imageId} 已加载，请查看紧随其后的图片内容。` };
      } catch (error) {
        ctx?.logger.error(`查看图片失败：${error}`);
        return { ok: false, error: `查看图片失败: ${stringifyError(error)}` };
      }
    },
  });
}

export interface DescribeImageToolOptions {
  ctx: Context;
  thread: ThreadResources;
  visionModel: ai.LanguageModel;
  fetchImage?: ImageFetcher;
  workingContext?: WorkingContextStore;
  workingScope?: WorkingContextScope;
  triggerSeq?: number;
}

export function describeImageTool({
  ctx,
  thread,
  visionModel,
  fetchImage: downloadImage = fetchImage,
  workingContext,
  workingScope,
  triggerSeq,
}: DescribeImageToolOptions): ai.Tool {
  return ai.tool({
    description: '描述图片内容，或对图片内容提出特定的问题。',
    inputSchema: z.object({
      imageId: z.string().describe('图片的 id，可以是普通图片 id 或 avatar:QQ号 格式'),
      question: z.string().optional().describe('对图片提出的问题'),
    }),
    execute: async (input, { abortSignal }) => {
      const trimmedQuestion = input.question?.trim();
      const noteKey = `image_description:${input.imageId}`;
      const existingNote = workingContext && workingScope ? workingContext.getNote(workingScope, noteKey) : undefined;

      if (!trimmedQuestion && existingNote) {
        return { ok: true, result: existingNote.content };
      }

      try {
        let image =
          workingContext && workingScope ? workingContext.getCachedImage(workingScope, input.imageId) : undefined;
        if (!image) {
          const resolved = resolveImageUrl(thread, input.imageId);
          if (!resolved.ok) {
            return resolved;
          }
          image = await downloadImage(resolved.url, { signal: abortSignal });
        }
        if (workingContext && workingScope) {
          workingContext.rememberImage(workingScope, input.imageId, image, {
            triggerSeq,
            markViewed: false,
          });
        }

        // On the first pass for an image, ask for a concise overview alongside any specific question so
        // subsequent follow-up turns can reuse it without invoking the vision model again.
        let promptText: string;
        if (!existingNote) {
          promptText = trimmedQuestion
            ? `请先简明客观地概括这张图片的整体内容和关键可见文字（不超过 200 字），再重点回答以下问题：${trimmedQuestion}`
            : '请简明客观地描述这张图片的整体内容、主体细节和关键可见文字（不超过 300 字）。';
        } else {
          promptText = trimmedQuestion || '请描述这张图片的内容。';
        }

        const { text } = await ai.generateText({
          model: visionModel,
          abortSignal,
          providerOptions: {
            openai: { store: false },
          },
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: promptText },
                { type: 'file', mediaType: image.mediaType, data: { type: 'data', data: image.data } },
              ],
            },
          ],
        });

        if (workingContext && workingScope && text.trim()) {
          if (!existingNote) {
            workingContext.recordNote(workingScope, {
              key: noteKey,
              kind: 'image_description',
              title: `图片 ${input.imageId} 内容`,
              content: text,
              imageId: input.imageId,
            });
          } else {
            workingContext.appendNote(workingScope, {
              key: noteKey,
              kind: 'image_description',
              title: `图片 ${input.imageId} 内容`,
              addition: trimmedQuestion ? `追问「${trimmedQuestion}」：${text}` : text,
              imageId: input.imageId,
            });
          }
        }

        return { ok: true, result: text };
      } catch (error) {
        ctx.logger.error(`描述图片失败：${error}`);
        return { ok: false, error: `描述图片失败: ${stringifyError(error)}` };
      }
    },
  });
}

export interface GetMessageToolOptions {
  ctx: Context;
  scene: 'friend' | 'group';
  peerId: number;
  thread: ThreadResources;
  workingContext?: WorkingContextStore;
  workingScope?: WorkingContextScope;
}

export function getMessageTool({
  ctx,
  scene,
  peerId,
  thread,
  workingContext,
  workingScope,
}: GetMessageToolOptions): ai.Tool {
  return ai.tool({
    description: '获取指定消息的内容，包括合并转发消息的具体内容',
    inputSchema: z.object({
      seq: z.number().describe('消息的 seq'),
    }),
    execute: async (input) => {
      const cached =
        workingContext && workingScope ? workingContext.getCachedMessage(workingScope, input.seq) : undefined;
      if (cached && workingContext && workingScope) {
        Object.assign(thread.resources, cached.resources);
        Object.assign(thread.files, cached.files);
        Object.assign(thread.forwards, cached.forwards);
        workingContext.recordNote(workingScope, {
          key: `message:${input.seq}`,
          kind: 'message',
          title: `消息 seq=${input.seq}`,
          content: cached.xmlContent,
        });
        return { ok: true, result: cached.xmlContent };
      }

      const { message } = await ctx.client.get_message({
        message_scene: scene,
        peer_id: peerId,
        message_seq: input.seq,
      });
      const { xmlContent, resources, files, forwards } = await xmlify(ctx, message, {
        maxForwardDepth: 1,
        inThread: true,
      });
      // Resource keys depend only on the message and their position in it, so merging never
      // reassigns a key the thread already uses to a different resource.
      Object.assign(thread.resources, resources);
      Object.assign(thread.files, files);
      Object.assign(thread.forwards, forwards);
      if (workingContext && workingScope) {
        workingContext.rememberMessage(workingScope, input.seq, { xmlContent, resources, files, forwards });
        workingContext.recordNote(workingScope, {
          key: `message:${input.seq}`,
          kind: 'message',
          title: `消息 seq=${input.seq}`,
          content: xmlContent,
        });
      }
      return { ok: true, result: xmlContent };
    },
  });
}

export function memoryTools(
  store: MemoryStore,
  scope: MemoryScope,
): Record<'add_memory' | 'update_memory' | 'delete_memory', ai.Tool> {
  return {
    add_memory: ai.tool({
      description: '新增一条有关当前会话对象的记忆',
      inputSchema: z.object({
        content: z.string().describe('记忆的内容'),
      }),
      execute: async (input) => {
        if (!input.content.trim()) {
          return { ok: false, error: '记忆内容不能为空。' };
        }
        const entry = await store.add(scope, input.content);
        return { ok: true, result: entry };
      },
    }),
    update_memory: ai.tool({
      description: '修改一条有关当前会话对象的已有记忆',
      inputSchema: z.object({
        id: z.number().describe('要修改的记忆 ID'),
        content: z.string().describe('修改后的完整记忆内容'),
      }),
      execute: async (input) => {
        if (!input.content.trim()) {
          return { ok: false, error: '记忆内容不能为空。' };
        }
        const entry = await store.update(scope, input.id, input.content);
        if (!entry) {
          return { ok: false, error: `找不到 id 为 ${input.id} 的记忆。` };
        }
        return { ok: true, result: entry };
      },
    }),
    delete_memory: ai.tool({
      description: '删除一条有关当前会话对象的记忆',
      inputSchema: z.object({
        id: z.number().describe('要删除的记忆 ID'),
      }),
      execute: async (input) => {
        const success = await store.delete(scope, input.id);
        if (!success) {
          return { ok: false, error: `找不到 id 为 ${input.id} 的记忆。` };
        }
        return { ok: true };
      },
    }),
  };
}

export function providerWebSearchToolForModel(model: ai.LanguageModel): ai.Tool {
  if (typeof model === 'string') {
    throw new Error('Type assertion failed: chatModel must be an object when builtinWebSearch is enabled.');
  }
  switch (model.provider) {
    case 'anthropic.messages':
      return anthropic.tools.webSearch_20250305();
    case 'google.generative-ai':
      return google.tools.googleSearch({});
    case 'openai.responses':
      return openai.tools.webSearch();
  }
  throw new Error(`Unsupported model provider: ${model.provider}`);
}

function normalizeSearchQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeSearchKeywords(keywords: string[]): string {
  return keywords
    .map((item) => normalizeSearchQuery(item))
    .filter(Boolean)
    .sort()
    .join('|');
}

function normalizePageUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hash = '';
    return parsed.href;
  } catch {
    return rawUrl.trim();
  }
}

interface DeepSeekToolResultItem {
  title: string;
  url: string;
  site?: string;
  date?: string;
  summary: string;
}

function formatDeepSeekResultsNote(items: DeepSeekToolResultItem[]): string {
  return items
    .slice(0, 5)
    .map((item) => {
      const meta = [item.site, item.date].filter(Boolean).join(', ');
      const header = meta ? `${item.title} (${meta})` : item.title || item.url;
      const summary = truncateWorkingText(item.summary.replace(/\s+/g, ' '), 240);
      return `- ${header}: ${summary}`;
    })
    .join('\n');
}

export interface ExternalWebSearchToolOptions {
  ctx: Context;
  model: ai.LanguageModel;
  workingContext?: WorkingContextStore;
  workingScope?: WorkingContextScope;
}

export function externalWebSearchTool({
  ctx,
  model,
  workingContext,
  workingScope,
}: ExternalWebSearchToolOptions): ai.Tool {
  return ai.tool({
    description: '通过外部大模型进行网页搜索',
    inputSchema: z.object({
      keywords: z.array(z.string()).describe('搜索关键词'),
    }),
    execute: async (input) => {
      const normalized = normalizeSearchKeywords(input.keywords);
      const displayQuery = input.keywords
        .map((k) => k.trim())
        .filter(Boolean)
        .join(' ');
      const cacheKey = `web_search:external:${normalized}`;

      try {
        let text = normalized ? workingContext?.getCachedToolResult<string>(cacheKey) : undefined;
        if (text === undefined) {
          const response = await ai.generateText({
            model,
            providerOptions: {
              openai: { store: false },
            },
            prompt: `
请使用内置工具对如下关键词进行网页搜索并且给出摘要：
${input.keywords.join(', ')}

最多执行两次网页工具调用：先搜索，再按需打开一个最权威的官方页面，不要打开第二个页面。
返回不超过 300 字的摘要。
            `.trim(),
            tools: {
              web_search: providerWebSearchToolForModel(model),
            },
            reasoning: 'none',
            maxRetries: 1,
          });
          text = response.text;
          if (normalized && text.trim()) {
            workingContext?.setCachedToolResult(cacheKey, text);
          }
        }
        if (workingContext && workingScope && text.trim()) {
          workingContext.recordNote(workingScope, {
            key: `web_search:${normalized || displayQuery}`,
            kind: 'web_search',
            title: `网页搜索「${displayQuery || input.keywords.join(' ')}」`,
            content: text,
          });
        }
        return { ok: true, result: text };
      } catch (error) {
        ctx.logger.error(`网页搜索失败：${error}`);
        return { ok: false, error: `网页搜索失败: ${stringifyError(error)}` };
      }
    },
  });
}

/**
 * The plain-text question in a triggering message, used as DeepSeek's `ori_question`. Mentions of the
 * bot itself and reply markers are dropped; non-text content such as images is ignored.
 */
export function extractQuestionText(message: milky.IncomingMessage, selfId: number): string {
  return message.segments
    .map((segment) => {
      switch (segment.type) {
        case 'text':
          return segment.data.text;
        case 'mention':
          return segment.data.user_id === selfId ? '' : `@${segment.data.name || segment.data.user_id}`;
        case 'markdown':
          return segment.data.content;
        default:
          return '';
      }
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface DeepSeekWebSearchToolOptions {
  ctx: Context;
  client: DeepSeekSearchClient;
  /** The user's original question, sent as `ori_question` so the search engine understands the intent. */
  question?: string;
  workingContext?: WorkingContextStore;
  workingScope?: WorkingContextScope;
}

export function deepseekWebSearchTool({
  ctx,
  client,
  question,
  workingContext,
  workingScope,
}: DeepSeekWebSearchToolOptions): ai.Tool {
  return ai.tool({
    description: '使用搜索引擎搜索网页，返回相关网页的标题、链接、发布时间和摘要',
    inputSchema: z.object({
      query: z
        .string()
        .min(1)
        .max(128)
        .describe(
          '搜索词，不超过 128 个字符。支持搜索语法：site:域名 限定站点（多个用 OR 连接），-site:域名 排除站点，' +
            '-词 排除关键词，"短语" 精确匹配，lang:zh,en 限定语言，after:2025-01-01 / before:2026 限定发布时间',
        ),
    }),
    execute: async ({ query }) => {
      const normalized = normalizeSearchQuery(query);
      const cacheKey = `web_search:deepseek:${normalized}`;

      try {
        let items = normalized ? workingContext?.getCachedToolResult<DeepSeekToolResultItem[]>(cacheKey) : undefined;
        if (!items) {
          const results = await client.search({ query, oriQuestion: question });
          items = results.map((result) => ({
            title: result.title,
            url: result.url,
            site: result.siteName ?? undefined,
            date: result.date ?? undefined,
            summary: result.summary || result.snippet,
          }));
          if (normalized && items.length > 0) {
            workingContext?.setCachedToolResult(cacheKey, items);
          }
        }
        if (workingContext && workingScope && items.length > 0) {
          workingContext.recordNote(workingScope, {
            key: `web_search:${normalized}`,
            kind: 'web_search',
            title: `网页搜索「${query.trim()}」`,
            content: formatDeepSeekResultsNote(items),
          });
        }
        return {
          ok: true,
          result: items,
        };
      } catch (error) {
        // An invalid key or an empty balance needs the operator's attention: throw so it is recorded as a
        // tool warning in the WebUI. The model still receives the error text.
        if (error instanceof DeepSeekSearchError && (error.status === 401 || error.status === 402)) {
          throw error;
        }
        ctx.logger.error(`网页搜索失败：${error}`);
        return { ok: false, error: `网页搜索失败：${stringifyError(error)}` };
      }
    },
  });
}

export interface OpenWebPageToolOptions extends WebPageOptions {
  ctx: Context;
  workingContext?: WorkingContextStore;
  workingScope?: WorkingContextScope;
}

export function openWebPageTool({ ctx, workingContext, workingScope, ...options }: OpenWebPageToolOptions): ai.Tool {
  return ai.tool({
    description: '打开指定的 HTTP 或 HTTPS URL，并读取 HTML、JSON、XML、Markdown、CSV 或纯文本内容',
    inputSchema: z.object({
      url: z.url().describe('要打开的网页 URL'),
    }),
    execute: async ({ url }) => {
      const normalized = normalizePageUrl(url);
      const cacheKey = `web_page:${normalized}`;

      try {
        let page = workingContext?.getCachedToolResult<WebPageContent>(cacheKey);
        if (!page) {
          page = await fetchWebPage(url, options);
          workingContext?.setCachedToolResult(cacheKey, page);
        }
        if (workingContext && workingScope) {
          workingContext.recordNote(workingScope, {
            key: `web_page:${normalized}`,
            kind: 'web_page',
            title: `网页「${page.title}」(${page.url})`,
            content: page.content,
          });
        }
        return { ok: true, result: page };
      } catch (error) {
        ctx.logger.error(`打开网页失败：${error}`);
        return { ok: false, error: `打开网页失败：${stringifyError(error)}` };
      }
    },
  });
}

export type ToolReactionKind = 'vision' | 'memory' | 'busy';

export function toolReactionKind(toolName: string): ToolReactionKind {
  switch (toolName) {
    case 'describe_image':
    case 'view_image':
      return 'vision';
    case 'add_memory':
    case 'update_memory':
    case 'delete_memory':
      return 'memory';
    default:
      return 'busy';
  }
}

export type WebSearchRuntime =
  | { mode: 'none' }
  | { mode: 'builtin'; model: ai.LanguageModel }
  | { mode: 'external'; model: ai.LanguageModel }
  | { mode: 'deepseek'; client: DeepSeekSearchClient };

export interface BuildChatToolsOptions {
  ctx: Context;
  selfId: number;
  message: milky.IncomingFriendMessage | milky.IncomingGroupMessage;
  thread: ThreadResources;
  pendingImages: PendingImage[];
  visionModel?: ai.LanguageModel;
  memoryStore?: MemoryStore;
  memoryScope: MemoryScope;
  workingContext?: WorkingContextStore;
  viewedImageIds?: Set<string>;
  webSearch: WebSearchRuntime;
  webPage?: WebPageOptions;
  githubToken?: string;
}

export function buildChatTools({
  ctx,
  selfId,
  message,
  thread,
  pendingImages,
  visionModel,
  memoryStore,
  memoryScope,
  workingContext,
  viewedImageIds,
  webSearch,
  webPage,
  githubToken,
}: BuildChatToolsOptions): Record<string, ai.Tool> {
  const tools: Record<string, ai.Tool> = {};
  const workingScope: WorkingContextScope = memoryScope;

  if (visionModel) {
    tools.describe_image = describeImageTool({
      ctx,
      thread,
      visionModel,
      workingContext,
      workingScope,
      triggerSeq: message.message_seq,
    });
  } else {
    tools.view_image = viewImageTool({
      ctx,
      thread,
      pendingImages,
      workingContext,
      workingScope,
      triggerSeq: message.message_seq,
      viewedImageIds,
    });
  }

  tools.get_message = getMessageTool({
    ctx,
    scene: message.message_scene,
    peerId: message.peer_id,
    thread,
    workingContext,
    workingScope,
  });

  if (memoryStore) {
    Object.assign(tools, memoryTools(memoryStore, memoryScope));
  }

  switch (webSearch.mode) {
    case 'builtin':
      tools.web_search = providerWebSearchToolForModel(webSearch.model);
      break;
    case 'external':
      tools.web_search = externalWebSearchTool({
        ctx,
        model: webSearch.model,
        workingContext,
        workingScope,
      });
      break;
    case 'deepseek':
      tools.web_search = deepseekWebSearchTool({
        ctx,
        client: webSearch.client,
        question: extractQuestionText(message, selfId),
        workingContext,
        workingScope,
      });
      break;
    case 'none':
      break;
  }

  if (webPage) {
    tools.open_web_page = openWebPageTool({ ctx, workingContext, workingScope, ...webPage });
  }

  if (githubToken) {
    Object.assign(tools, githubTools({ token: githubToken, preset: 'repo-explorer' }));
  }

  return tools;
}
