import type { ActivityResponse, AutoData, MemoriesResponse, MemoryRecord } from './types';

const apiBase = '/webui/chatsalt/api/';

export class ApiUnauthorizedError extends Error {
  constructor() {
    super('登录会话已过期，请重新登录。');
    this.name = 'ApiUnauthorizedError';
  }
}

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

async function fetchJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, {
    credentials: 'same-origin',
    signal,
  });
  if (response.status === 401) {
    throw new ApiUnauthorizedError();
  }
  if (!response.ok) {
    throw new ApiRequestError(`请求 ${path} 失败 (HTTP ${response.status})`, response.status);
  }
  return (await response.json()) as T;
}

export interface DashboardFetchResult {
  activity?: ActivityResponse;
  auto?: AutoData;
  memories?: MemoriesResponse;
  errors: string[];
  unauthorized: boolean;
}

export async function fetchDashboardSnapshot(signal?: AbortSignal): Promise<DashboardFetchResult> {
  const [activityRes, autoRes, memoriesRes] = await Promise.allSettled([
    fetchJson<ActivityResponse>('activity', signal),
    fetchJson<AutoData>('auto', signal),
    fetchJson<MemoriesResponse>('memories', signal),
  ]);

  const results = [
    { key: '活动记录', res: activityRes },
    { key: '自动判断', res: autoRes },
    { key: '记忆', res: memoriesRes },
  ] as const;

  let unauthorized = false;
  const errors: string[] = [];

  for (const { key, res } of results) {
    if (res.status === 'rejected') {
      if (res.reason instanceof DOMException && res.reason.name === 'AbortError') {
        throw res.reason;
      }
      if (res.reason instanceof ApiUnauthorizedError) {
        unauthorized = true;
      } else {
        const message = res.reason instanceof Error ? res.reason.message : '网络错误';
        errors.push(`${key}加载失败（${message}）`);
      }
    }
  }

  return {
    activity: activityRes.status === 'fulfilled' ? activityRes.value : undefined,
    auto: autoRes.status === 'fulfilled' ? autoRes.value : undefined,
    memories: memoriesRes.status === 'fulfilled' ? memoriesRes.value : undefined,
    errors,
    unauthorized,
  };
}

export async function updateMemoryById(id: number, content: string): Promise<MemoryRecord> {
  const response = await fetch(`${apiBase}memories/${id}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  });
  if (response.status === 401) {
    throw new ApiUnauthorizedError();
  }
  if (!response.ok) {
    throw new ApiRequestError(`修改记忆 #${id} 失败 (HTTP ${response.status})`, response.status);
  }
  const payload = (await response.json()) as { memory: MemoryRecord };
  return payload.memory;
}

export async function deleteMemoryById(id: number): Promise<void> {
  const response = await fetch(`${apiBase}memories/${id}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  if (response.status === 401) {
    throw new ApiUnauthorizedError();
  }
  if (!response.ok) {
    throw new ApiRequestError(`删除记忆 #${id} 失败 (HTTP ${response.status})`, response.status);
  }
}

export function getLoginUrl(): string {
  const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return `/webui/login/?returnTo=${encodeURIComponent(returnTo)}`;
}
