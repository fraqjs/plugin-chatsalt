export interface DeepSeekSearchOptions {
  apiKey: string;
  /** API root, e.g. https://api.deepseek.com. A trailing /v1 is accepted. */
  baseURL?: string;
  /** Results per search, 1–50. */
  count?: number;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface DeepSeekSearchRequest {
  query: string;
  /** The user's original question that led to the search; helps DeepSeek understand the intent. */
  oriQuestion?: string;
}

export interface DeepSeekSearchResult {
  /** 0–3; 1.5 and above is considered a good result. */
  rerankScore: number;
  title: string;
  url: string;
  /** Short summary for display, usually 100–200 characters. */
  snippet: string;
  /** Long summary meant for models, usually 600–800 characters. */
  summary: string;
  siteName: string | null;
  /** RFC 3339 UTC publish time, or null when unknown. */
  date: string | null;
  /** 0–4, or -1 when unknown; 3 and above is highly authoritative. */
  authority: number;
}

export class DeepSeekSearchError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'DeepSeekSearchError';
  }
}

const DEFAULT_BASE_URL = 'https://api.deepseek.com';
/** Both query and ori_question are limited to 128 Unicode characters. */
const MAX_TEXT_CHARS = 128;

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export function normalizeDeepSeekBaseURL(baseURL: string): string {
  let url: URL;
  try {
    url = new URL(baseURL.trim());
  } catch {
    throw new Error(`Invalid deepseekWebSearch.baseURL: ${baseURL}`);
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.search || url.hash || url.username || url.password) {
    throw new Error('deepseekWebSearch.baseURL must be an http(s) URL without credentials, query or fragment.');
  }
  return url.href.replace(/\/+$/, '').replace(/\/v1$/, '');
}

/** Truncates to at most `max` Unicode characters, so surrogate pairs are never split. */
export function truncateChars(text: string, max = MAX_TEXT_CHARS): string {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') : text;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function decodeResult(raw: unknown): DeepSeekSearchResult | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const item = raw as Record<string, unknown>;
  if (typeof item.url !== 'string' || !item.url) return undefined;
  return {
    rerankScore: typeof item.rerank_score === 'number' ? item.rerank_score : 0,
    title: typeof item.title === 'string' ? item.title : '',
    url: item.url,
    snippet: typeof item.snippet === 'string' ? item.snippet : '',
    summary: typeof item.summary === 'string' ? item.summary : '',
    siteName: stringOrNull(item.site_name),
    date: stringOrNull(item.date),
    authority: typeof item.authority === 'number' ? item.authority : -1,
  };
}

function describeErrorBody(body: string): string {
  try {
    const message = (JSON.parse(body) as { error?: { message?: unknown } }).error?.message;
    if (typeof message === 'string' && message) return message;
  } catch {
    // not JSON; fall back to the raw text
  }
  return body.slice(0, 500);
}

/** Client for DeepSeek's Search API (POST /v1/tools/search). */
export class DeepSeekSearchClient {
  private readonly endpoint: string;
  private readonly count: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(private readonly options: DeepSeekSearchOptions) {
    if (!options?.apiKey?.trim()) throw new Error('deepseekWebSearch.apiKey is required.');
    this.count = options.count ?? 5;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxRetries = options.maxRetries ?? 1;
    if (!Number.isInteger(this.count) || this.count < 1 || this.count > 50) {
      throw new Error('deepseekWebSearch.count must be an integer between 1 and 50.');
    }
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs <= 0 || this.timeoutMs > 2_147_483_647) {
      throw new Error('deepseekWebSearch.timeoutMs must be a positive integer no greater than 2147483647.');
    }
    if (!Number.isSafeInteger(this.maxRetries) || this.maxRetries < 0) {
      throw new Error('deepseekWebSearch.maxRetries must be a nonnegative integer.');
    }
    this.endpoint = `${normalizeDeepSeekBaseURL(options.baseURL ?? DEFAULT_BASE_URL)}/v1/tools/search`;
  }

  async search({ query, oriQuestion }: DeepSeekSearchRequest): Promise<DeepSeekSearchResult[]> {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) throw new DeepSeekSearchError('Search query must not be blank.');
    const trimmedQuestion = oriQuestion?.trim();
    const body = JSON.stringify({
      query: truncateChars(trimmedQuery),
      count: this.count,
      ...(trimmedQuestion ? { ori_question: truncateChars(trimmedQuestion) } : {}),
    });

    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(500 * 2 ** (attempt - 1), 4_000)));
      let response: Response;
      let text: string;
      try {
        response = await fetch(this.endpoint, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.options.apiKey}`, 'Content-Type': 'application/json' },
          body,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        // Read the body within the timeout/retry boundary as well as the headers.
        text = await response.text();
      } catch (error) {
        lastError = error;
        continue;
      }
      if (response.ok) {
        let data: unknown;
        try {
          data = JSON.parse(text);
        } catch {
          throw new DeepSeekSearchError('DeepSeek search returned invalid JSON.', response.status);
        }
        const results = (data as { results?: unknown } | null)?.results;
        if (!Array.isArray(results)) {
          throw new DeepSeekSearchError('DeepSeek search response is missing the results array.', response.status);
        }
        return results.map(decodeResult).filter((result) => result !== undefined);
      }
      lastError = new DeepSeekSearchError(
        `DeepSeek search failed with HTTP ${response.status}: ${describeErrorBody(text)}`,
        response.status,
      );
      if (!isRetryableStatus(response.status)) break;
    }
    throw lastError instanceof Error ? lastError : new DeepSeekSearchError(String(lastError));
  }
}
