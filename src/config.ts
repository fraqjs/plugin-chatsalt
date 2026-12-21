import { type AutoPluginOptions, type ResolvedAutoConfig, resolveAutoConfig } from './auto/config';
import type { DeepSeekSearchOptions } from './deepseek-search';
import { DEFAULT_RECOMMENDED_FACES, faceName } from './milky';
import type { WebPageOptions } from './web-page';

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
  workingContext?: {
    /** Keeps recent viewed images and tool lookups across follow-up turns within the same session. */
    enabled?: boolean;
    /** Retention window for text working notes (ms). Defaults to 20 minutes. */
    noteTtlMs?: number;
    /** Max text working notes kept per conversation scope. Defaults to 8. */
    maxNotes?: number;
    /** Total character budget for working notes injected into the prompt. Defaults to 4000. */
    maxNoteChars?: number;
    /** Window in which a viewed image stays eligible for automatic preloading (ms). Defaults to 10 minutes. */
    imagePreloadTtlMs?: number;
    /** Max message seq gap for automatic image preloading without a direct reply. Defaults to 10. */
    imagePreloadMaxSeqGap?: number;
    /** Max images preloaded automatically per turn (0 disables auto-preloading). Defaults to 2. */
    maxPreloadedImages?: number;
    /** Retention window for cached image binaries (ms). Defaults to 30 minutes. */
    imageCacheTtlMs?: number;
    /** Retention window for deduplicated tool responses (ms). Defaults to 10 minutes. */
    toolCacheTtlMs?: number;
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
  auto?: AutoPluginOptions;

  debug?: {
    respondRejectedMessages?: boolean;
    logAllToolCalls?: boolean;
  };
}

export type WebSearchConfig =
  | { mode: 'none' }
  | { mode: 'builtin' }
  | { mode: 'external'; model?: string }
  | { mode: 'deepseek'; options: DeepSeekSearchOptions };

export interface ResolvedConfig {
  persona: string;
  chatModel?: string;
  /** Set only when a dedicated vision model distinct from `chatModel` is configured. */
  visionModel?: string;
  owners: number[];
  contextWindow: number;
  contextStep: number;
  maxForwardDepth: number;
  temperature: number;
  reasoning?: ReasoningLevel;
  maxToolSteps: number;
  disableBuiltinSecurityPrompt: boolean;
  extraPrompt?: string;
  triggerKeywords: string[];
  richText: {
    enabled: boolean;
    recommendedFaces: Array<{ id: number; name: string }>;
  };
  memory: {
    enabled: boolean;
    maxWindow: number;
    maxScopeCount: number;
  };
  workingContext: {
    enabled: boolean;
    noteTtlMs: number;
    maxNotes: number;
    maxNoteChars: number;
    imagePreloadTtlMs: number;
    imagePreloadMaxSeqGap: number;
    maxPreloadedImages: number;
    imageCacheTtlMs: number;
    toolCacheTtlMs: number;
  };
  webSearch: WebSearchConfig;
  webPage:
    | { enabled: false }
    | {
        enabled: true;
        options: Required<Pick<WebPageOptions, 'timeoutMs' | 'maxResponseBytes' | 'maxContentLength' | 'maxRedirects'>>;
      };
  github: { enabled: false } | { enabled: true; token: string };
  webui: {
    enabled: boolean;
    conversationLimit: number;
    warningLimit: number;
    memoryLimit: number;
    autoDecisionLimit: number;
  };
  auto?: ResolvedAutoConfig;
  debug: {
    respondRejectedMessages: boolean;
    logAllToolCalls: boolean;
  };
}

function resolveWebSearchConfig(options: ChatsaltPluginOptions): WebSearchConfig {
  const builtinEnabled = options.builtinWebSearch?.enabled ?? false;
  const externalEnabled = options.externalWebSearch?.enabled ?? false;
  const deepseekEnabled = options.deepseekWebSearch?.enabled ?? false;
  if ([builtinEnabled, externalEnabled, deepseekEnabled].filter(Boolean).length > 1) {
    throw new Error('Only one of builtinWebSearch, externalWebSearch and deepseekWebSearch can be enabled.');
  }
  if (builtinEnabled) {
    return { mode: 'builtin' };
  }
  if (externalEnabled) {
    return { mode: 'external', model: options.externalWebSearch?.model ?? options.chatModel };
  }
  if (deepseekEnabled) {
    return { mode: 'deepseek', options: options.deepseekWebSearch as DeepSeekSearchOptions };
  }
  return { mode: 'none' };
}

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer.`);
  }
}

function resolveWorkingContextConfig(
  options: ChatsaltPluginOptions['workingContext'],
): ResolvedConfig['workingContext'] {
  const resolved: ResolvedConfig['workingContext'] = {
    enabled: options?.enabled ?? true,
    noteTtlMs: options?.noteTtlMs ?? 20 * 60 * 1000,
    maxNotes: options?.maxNotes ?? 8,
    maxNoteChars: options?.maxNoteChars ?? 4000,
    imagePreloadTtlMs: options?.imagePreloadTtlMs ?? 10 * 60 * 1000,
    imagePreloadMaxSeqGap: options?.imagePreloadMaxSeqGap ?? 10,
    maxPreloadedImages: options?.maxPreloadedImages ?? 2,
    imageCacheTtlMs: options?.imageCacheTtlMs ?? 30 * 60 * 1000,
    toolCacheTtlMs: options?.toolCacheTtlMs ?? 10 * 60 * 1000,
  };
  assertNonNegativeInteger(resolved.noteTtlMs, 'workingContext.noteTtlMs');
  assertNonNegativeInteger(resolved.maxNotes, 'workingContext.maxNotes');
  assertNonNegativeInteger(resolved.maxNoteChars, 'workingContext.maxNoteChars');
  assertNonNegativeInteger(resolved.imagePreloadTtlMs, 'workingContext.imagePreloadTtlMs');
  assertNonNegativeInteger(resolved.imagePreloadMaxSeqGap, 'workingContext.imagePreloadMaxSeqGap');
  assertNonNegativeInteger(resolved.maxPreloadedImages, 'workingContext.maxPreloadedImages');
  assertNonNegativeInteger(resolved.imageCacheTtlMs, 'workingContext.imageCacheTtlMs');
  assertNonNegativeInteger(resolved.toolCacheTtlMs, 'workingContext.toolCacheTtlMs');
  return resolved;
}

export function resolveConfig(options: ChatsaltPluginOptions): ResolvedConfig {
  const contextWindow = options.contextWindow ?? 20;
  const contextStep = options.contextStep ?? 10;
  if (!Number.isInteger(contextWindow) || contextWindow < 1) {
    throw new Error('contextWindow must be a positive integer.');
  }
  if (!Number.isInteger(contextStep) || contextStep < 1) {
    throw new Error('contextStep must be a positive integer.');
  }

  const reasoning = options.reasoning;
  if (reasoning !== undefined && !(REASONING_LEVELS as readonly string[]).includes(reasoning)) {
    throw new Error(`Invalid reasoning level "${reasoning}"; expected one of ${REASONING_LEVELS.join(', ')}.`);
  }

  const webSearch = resolveWebSearchConfig(options);

  const githubEnabled = options.github?.enabled ?? false;
  const githubToken = options.github?.token;
  if (githubEnabled && !githubToken) {
    throw new Error('GitHub token is required when GitHub integration is enabled.');
  }

  const recommendedFaceIds = options.richText?.recommendedFaces ?? DEFAULT_RECOMMENDED_FACES;
  const recommendedFaces = recommendedFaceIds.map((id) => {
    const name = faceName(id);
    if (name === undefined) {
      throw new Error(`Unknown face ID ${id} in richText.recommendedFaces.`);
    }
    return { id, name };
  });

  const webPageEnabled = options.webPage?.enabled ?? false;
  const workingContext = resolveWorkingContextConfig(options.workingContext);

  return {
    persona: options.persona,
    chatModel: options.chatModel,
    visionModel: options.visionModel && options.visionModel !== options.chatModel ? options.visionModel : undefined,
    owners: options.owners ?? [],
    contextWindow,
    contextStep,
    maxForwardDepth: options.maxForwardDepth ?? 0,
    temperature: options.temperature ?? 0.8,
    reasoning,
    maxToolSteps: options.maxToolSteps ?? 10,
    disableBuiltinSecurityPrompt: options.disableBuiltinSecurityPrompt ?? false,
    extraPrompt: options.extraPrompt,
    triggerKeywords: options.trigger?.keywords ?? [],
    richText: {
      enabled: options.richText?.enabled ?? true,
      recommendedFaces,
    },
    memory: {
      enabled: options.memory?.enabled ?? true,
      maxWindow: options.memory?.maxWindow ?? 20,
      maxScopeCount: options.memory?.maxScopeCount ?? 50,
    },
    workingContext,
    webSearch,
    webPage: webPageEnabled
      ? {
          enabled: true,
          options: {
            timeoutMs: options.webPage?.timeoutMs ?? 10_000,
            maxResponseBytes: options.webPage?.maxResponseBytes ?? 2 * 1024 * 1024,
            maxContentLength: options.webPage?.maxContentLength ?? 20_000,
            maxRedirects: options.webPage?.maxRedirects ?? 3,
          },
        }
      : { enabled: false },
    github: githubEnabled ? { enabled: true, token: githubToken as string } : { enabled: false },
    webui: {
      enabled: options.webui?.enabled ?? true,
      conversationLimit: options.webui?.conversationLimit ?? 100,
      warningLimit: options.webui?.warningLimit ?? 100,
      memoryLimit: options.webui?.memoryLimit ?? 500,
      autoDecisionLimit: options.webui?.autoDecisionLimit ?? 300,
    },
    auto: resolveAutoConfig(options.auto),
    debug: {
      respondRejectedMessages: options.debug?.respondRejectedMessages ?? false,
      logAllToolCalls: options.debug?.logAllToolCalls ?? false,
    },
  };
}
