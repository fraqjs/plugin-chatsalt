import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiUnauthorizedError, deleteMemoryById, fetchDashboardSnapshot, updateMemoryById } from './api';
import type { DashboardData } from './types';

const POLL_INTERVAL_MS = 15_000;
const VISIBILITY_REFRESH_COOLDOWN_MS = 5_000;

export interface DashboardState {
  data?: DashboardData;
  initialLoading: boolean;
  manualRefreshing: boolean;
  backgroundRefreshing: boolean;
  updatedAt?: number;
  unauthorized: boolean;
  errors: string[];
  autoRefresh: boolean;
  toggleAutoRefresh: () => void;
  refresh: (manual?: boolean) => Promise<void>;
  updateMemory: (id: number, content: string) => Promise<void>;
  removeMemory: (id: number) => Promise<void>;
}

export function useDashboard(): DashboardState {
  const [data, setData] = useState<DashboardData>();
  const [initialLoading, setInitialLoading] = useState(true);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [backgroundRefreshing, setBackgroundRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number>();
  const [unauthorized, setUnauthorized] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [autoRefresh, setAutoRefresh] = useState(true);

  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const lastFetchedAtRef = useRef(0);

  const refresh = useCallback(async (manual = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestId = ++requestIdRef.current;

    if (manual) {
      setManualRefreshing(true);
    } else {
      setBackgroundRefreshing(true);
    }

    try {
      const result = await fetchDashboardSnapshot(controller.signal);
      if (requestId !== requestIdRef.current) {
        return;
      }

      if (result.unauthorized) {
        setUnauthorized(true);
        setErrors([]);
        return;
      }

      setUnauthorized(false);
      setErrors(result.errors);

      const hasAnySuccess = result.activity !== undefined || result.auto !== undefined || result.memories !== undefined;
      if (hasAnySuccess) {
        setData((prev) => ({
          version: result.activity?.version ?? prev?.version,
          chatModel: result.activity?.chatModel ?? prev?.chatModel,
          conversations: result.activity?.conversations ?? prev?.conversations ?? [],
          warnings: result.activity?.warnings ?? prev?.warnings ?? [],
          memories: result.memories?.memories ?? prev?.memories ?? [],
          memoryEnabled: result.memories?.enabled ?? prev?.memoryEnabled ?? false,
          auto: result.auto ?? prev?.auto ?? { enabled: false, shadow: false, decisions: [] },
          peerNames: result.activity?.peerNames ?? prev?.peerNames ?? {},
        }));
        const now = Date.now();
        lastFetchedAtRef.current = now;
        setUpdatedAt(now);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }
      if (requestId !== requestIdRef.current) {
        return;
      }
      setErrors(['无法连接 Chatsalt 服务，请检查网络或服务状态。']);
    } finally {
      if (requestId === requestIdRef.current) {
        setInitialLoading(false);
        setManualRefreshing(false);
        setBackgroundRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [refresh]);

  useEffect(() => {
    if (!autoRefresh || unauthorized) {
      return;
    }

    const tick = () => {
      if (document.visibilityState === 'visible') {
        void refresh(false);
      }
    };

    const interval = window.setInterval(tick, POLL_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastFetchedAtRef.current >= VISIBILITY_REFRESH_COOLDOWN_MS
      ) {
        void refresh(false);
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [autoRefresh, unauthorized, refresh]);

  const toggleAutoRefresh = useCallback(() => {
    setAutoRefresh((prev) => !prev);
  }, []);

  const updateMemory = useCallback(async (id: number, content: string) => {
    try {
      const updated = await updateMemoryById(id, content);
      setData((prev) =>
        prev
          ? {
              ...prev,
              memories: prev.memories
                .map((item) => (item.id === id ? updated : item))
                .sort((a, b) => b.updated_at - a.updated_at || b.id - a.id),
            }
          : prev,
      );
    } catch (error) {
      if (error instanceof ApiUnauthorizedError) {
        setUnauthorized(true);
      }
      throw error;
    }
  }, []);

  const removeMemory = useCallback(async (id: number) => {
    try {
      await deleteMemoryById(id);
      setData((prev) => (prev ? { ...prev, memories: prev.memories.filter((item) => item.id !== id) } : prev));
    } catch (error) {
      if (error instanceof ApiUnauthorizedError) {
        setUnauthorized(true);
      }
      throw error;
    }
  }, []);

  return {
    data,
    initialLoading,
    manualRefreshing,
    backgroundRefreshing,
    updatedAt,
    unauthorized,
    errors,
    autoRefresh,
    toggleAutoRefresh,
    refresh,
    updateMemory,
    removeMemory,
  };
}
