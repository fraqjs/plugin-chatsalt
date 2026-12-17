import { anthropic } from '@ai-sdk/anthropic';
import { google } from '@ai-sdk/google';
import { openai } from '@ai-sdk/openai';
import type { Context, milky } from '@fraqjs/fraq';
import { ai, type XmlifyContext, xmlify } from '@fraqjs/plugin-ai';
import z from 'zod';

import { type DeepSeekSearchClient, DeepSeekSearchError } from './deepseek-search';
import type { MemoryScope, MemoryStore } from './memory';
import { fetchWebPage, type WebPageOptions } from './web-page';

function stringifyError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/** Resources referenced by the thread, keyed by the stable ids that appear in its XML. */
export type ThreadResources = Omit<XmlifyContext, 'xmlContent'>;

export interface ViewImageToolOptions {
  thread: ThreadResources;
}

type ViewImageToolOutput = { ok: true; result: string } | { ok: false; error: string };

export function viewImageTool({ thread }: ViewImageToolOptions): ai.Tool {
  return ai.tool({
    description: '查看图片内容',
    inputSchema: z.object({
      imageId: z.string().describe('图片的 id，可以是普通图片 id 或 avatar:QQ号 格式'),
    }),
    execute: (input): ViewImageToolOutput => {
      if (input.imageId.startsWith('avatar')) {
        const uin = input.imageId.split(':')[1];
        return { ok: true, result: `https://q1.qlogo.cn/g?b=qq&nk=${uin}&s=640` };
      }
      // normal image resource
      const imageInfo = thread.resources[input.imageId];
      if (!imageInfo) {
        return { ok: false, error: `找不到 id 为 ${input.imageId} 的图片资源。` };
      }
      return { ok: true, result: imageInfo.url };
    },
    toModelOutput: ({ output }) => {
      if (output.ok) {
        return {
          type: 'content',
          value: [{ type: 'file', mediaType: 'image', data: { type: 'url', url: new URL(output.result) } }],
        };
      }

      return {
        type: 'error-text',
        value: `查看图片失败: ${output.error}`,
      };
    },
  });
}

export interface DescribeImageToolOptions {
  ctx: Context;
  thread: ThreadResources;
  visionModel: ai.LanguageModel;
}

export function describeImageTool({ ctx, thread, visionModel }: DescribeImageToolOptions): ai.Tool {
  return ai.tool({
    description: '描述图片内容，或对图片内容提出特定的问题。',
    inputSchema: z.object({
      imageId: z.string().describe('图片的 id，可以是普通图片 id 或 avatar:QQ号 格式'),
      question: z.string().optional().describe('对图片提出的问题'),
    }),
    execute: async (input) => {
      let url: string;
      if (input.imageId.startsWith('avatar')) {
        const uin = input.imageId.split(':')[1];
        url = `https://q1.qlogo.cn/g?b=qq&nk=${uin}&s=640`;
      } else {
        const imageInfo = thread.resources[input.imageId];
        if (!imageInfo) {
          return { ok: false, error: `找不到 id 为 ${input.imageId} 的图片资源。` };
        }
        url = imageInfo.url;
      }
      try {
        const question = input.question || '请描述这张图片的内容。';
        const { text } = await ai.generateText({
          model: visionModel,
          providerOptions: {
            openai: { store: false },
          },
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: question },
                { type: 'file', mediaType: 'image', data: { type: 'url', url: new URL(url) } },
              ],
            },
          ],
        });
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
}

export function getMessageTool({ ctx, scene, peerId, thread }: GetMessageToolOptions): ai.Tool {
  return ai.tool({
    description: '获取指定消息的内容，包括合并转发消息的具体内容',
    inputSchema: z.object({
      seq: z.number().describe('消息的 seq'),
    }),
    execute: async (input) => {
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

export interface ExternalWebSearchToolOptions {
  ctx: Context;
  model: ai.LanguageModel;
}

export function externalWebSearchTool({ ctx, model }: ExternalWebSearchToolOptions): ai.Tool {
  return ai.tool({
    description: '通过外部大模型进行网页搜索',
    inputSchema: z.object({
      keywords: z.array(z.string()).describe('搜索关键词'),
    }),
    execute: async (input) => {
      try {
        const { text } = await ai.generateText({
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
}

export function deepseekWebSearchTool({ ctx, client, question }: DeepSeekWebSearchToolOptions): ai.Tool {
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
      try {
        const results = await client.search({ query, oriQuestion: question });
        return {
          ok: true,
          result: results.map((result) => ({
            title: result.title,
            url: result.url,
            site: result.siteName ?? undefined,
            date: result.date ?? undefined,
            summary: result.summary || result.snippet,
          })),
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
}

export function openWebPageTool({ ctx, ...options }: OpenWebPageToolOptions): ai.Tool {
  return ai.tool({
    description: '打开指定的 HTTP 或 HTTPS URL，并读取 HTML、JSON、XML、Markdown、CSV 或纯文本内容',
    inputSchema: z.object({
      url: z.url().describe('要打开的网页 URL'),
    }),
    execute: async ({ url }) => {
      try {
        return { ok: true, result: await fetchWebPage(url, options) };
      } catch (error) {
        ctx.logger.error(`打开网页失败：${error}`);
        return { ok: false, error: `打开网页失败：${stringifyError(error)}` };
      }
    },
  });
}
