import {
  ArrowLeftIcon,
  BotIcon,
  CircleAlertIcon,
  EyeOffIcon,
  LogInIcon,
  MonitorIcon,
  MoonIcon,
  RefreshCwIcon,
  SunIcon,
  WifiOffIcon,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { EmptyState } from '@/components/common/empty-state';
import { LoadingState } from '@/components/common/loading-state';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tip, TooltipProvider } from '@/components/ui/tooltip';
import { AutoDecisionsView, type AutoFilter, defaultAutoFilter } from '@/components/views/auto-decisions-view';
import {
  type ConversationsFilter,
  ConversationsView,
  defaultConversationsFilter,
} from '@/components/views/conversations-view';
import { defaultMemoriesFilter, type MemoriesFilter, MemoriesView } from '@/components/views/memories-view';
import { defaultWarningsFilter, type WarningsFilter, WarningsView } from '@/components/views/warnings-view';
import { getLoginUrl } from '@/lib/api';
import { formatClock, formatFullTime } from '@/lib/format';
import type { MessageRef, TabId } from '@/lib/types';
import { useDashboard } from '@/lib/use-dashboard';
import { type ThemeMode, useTheme } from '@/lib/use-theme';
import { cn } from '@/lib/utils';

const VALID_TABS: readonly TabId[] = ['conversations', 'warnings', 'auto', 'memories'];

function parseTabFromHash(): TabId {
  const hash = window.location.hash.replace(/^#/, '');
  return (VALID_TABS as readonly string[]).includes(hash) ? (hash as TabId) : 'conversations';
}

const themeMeta: Record<ThemeMode, { label: string; icon: typeof SunIcon }> = {
  system: { label: '主题：跟随系统', icon: MonitorIcon },
  light: { label: '主题：浅色', icon: SunIcon },
  dark: { label: '主题：深色', icon: MoonIcon },
};

export function App() {
  const {
    data,
    initialLoading,
    manualRefreshing,
    updatedAt,
    unauthorized,
    errors,
    autoRefresh,
    toggleAutoRefresh,
    refresh,
    updateMemory,
    removeMemory,
  } = useDashboard();

  const { mode: themeMode, cycleTheme } = useTheme();
  const [activeTab, setActiveTab] = useState<TabId>(parseTabFromHash);

  const [conversationsFilter, setConversationsFilter] = useState<ConversationsFilter>(defaultConversationsFilter);
  const [warningsFilter, setWarningsFilter] = useState<WarningsFilter>(defaultWarningsFilter);
  const [autoFilter, setAutoFilter] = useState<AutoFilter>(defaultAutoFilter);
  const [memoriesFilter, setMemoriesFilter] = useState<MemoriesFilter>(defaultMemoriesFilter);

  const [expandedConversationIds, setExpandedConversationIds] = useState<Set<number>>(() => new Set());
  const [highlightedRef, setHighlightedRef] = useState<MessageRef>();

  useEffect(() => {
    const onHashChange = () => {
      setActiveTab(parseTabFromHash());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const handleTabChange = useCallback((value: string) => {
    const next = (VALID_TABS as readonly string[]).includes(value) ? (value as TabId) : 'conversations';
    setActiveTab(next);
    setHighlightedRef(undefined);
    window.history.replaceState(null, '', `#${next}`);
  }, []);

  const handleToggleConversation = useCallback((id: number) => {
    setExpandedConversationIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleExpandConversationIds = useCallback((ids: number[]) => {
    setExpandedConversationIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleCollapseAllConversations = useCallback(() => {
    setExpandedConversationIds(new Set());
  }, []);

  const handleJumpToConversation = useCallback(
    (ref: MessageRef) => {
      setConversationsFilter({
        ...defaultConversationsFilter,
        query: `#${ref.messageSeq}`,
      });
      const matched = data?.conversations.filter(
        (record) => record.peerId === ref.peerId && record.messageSeq === ref.messageSeq,
      );
      if (matched && matched.length > 0) {
        setExpandedConversationIds((prev) => {
          const next = new Set(prev);
          for (const item of matched) {
            next.add(item.id);
          }
          return next;
        });
      }
      setHighlightedRef(ref);
      setActiveTab('conversations');
      window.history.replaceState(null, '', '#conversations');
    },
    [data?.conversations],
  );

  const handleJumpToAuto = useCallback((ref: MessageRef) => {
    setAutoFilter({
      ...defaultAutoFilter,
      group: String(ref.peerId),
      query: `#${ref.messageSeq}`,
    });
    setHighlightedRef(ref);
    setActiveTab('auto');
    window.history.replaceState(null, '', '#auto');
  }, []);

  const ThemeIcon = themeMeta[themeMode].icon;
  const warningCount = data?.warnings.length ?? 0;
  const brandTip = [data?.version ? `v${data.version}` : undefined, data?.chatModel].filter(Boolean).join(' · ');

  return (
    <TooltipProvider>
      <div className="min-h-dvh bg-background text-foreground">
        <header className="sticky top-0 z-20 border-b bg-background/90 backdrop-blur-sm">
          <div className="mx-auto flex h-12 w-full max-w-5xl items-center justify-between gap-3 px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-2">
              <Tip content="返回 WebUI 导航" side="bottom">
                <Button variant="ghost" size="icon-sm" asChild aria-label="返回 WebUI 导航" className="-ml-1.5">
                  <a href="/webui/">
                    <ArrowLeftIcon />
                  </a>
                </Button>
              </Tip>

              <Tip content={brandTip || undefined} side="bottom">
                <div className="flex min-w-0 items-center gap-1.5">
                  <BotIcon className="size-4 shrink-0 text-foreground" aria-hidden="true" />
                  <h1 className="truncate text-sm font-semibold tracking-tight">Chatsalt</h1>
                </div>
              </Tip>

              {data?.auto.enabled && data.auto.shadow ? (
                <Tip content="自动模式处于影子模式：照常判断与生成，但不发送消息" side="bottom">
                  <span className="inline-flex items-center gap-1 rounded-full bg-warning-surface px-2 py-0.5 text-[11px] font-medium text-warning">
                    <EyeOffIcon className="size-3" aria-hidden="true" />
                    影子
                  </span>
                </Tip>
              ) : null}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <Tip
                content={
                  unauthorized
                    ? '会话已过期，自动刷新已暂停'
                    : autoRefresh
                      ? `自动刷新中（15s）${updatedAt ? ` · 更新于 ${formatFullTime(updatedAt)}` : ''} · 点击暂停`
                      : `自动刷新已暂停${updatedAt ? ` · 上次更新 ${formatFullTime(updatedAt)}` : ''} · 点击恢复`
                }
                side="bottom"
              >
                <button
                  type="button"
                  disabled={unauthorized}
                  onClick={toggleAutoRefresh}
                  aria-label={autoRefresh ? '暂停自动刷新' : '恢复自动刷新'}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 font-mono text-xs tabular-nums text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                >
                  <span
                    className={cn(
                      'size-1.5 rounded-full',
                      unauthorized ? 'bg-warning' : autoRefresh ? 'bg-success' : 'bg-muted-foreground/45',
                    )}
                    aria-hidden="true"
                  />
                  <span>{updatedAt ? formatClock(updatedAt) : autoRefresh ? '实时' : '暂停'}</span>
                </button>
              </Tip>

              <Tip content="立即刷新" side="bottom">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={manualRefreshing}
                  onClick={() => void refresh(true)}
                  aria-label="立即刷新"
                >
                  <RefreshCwIcon className={cn(manualRefreshing && 'animate-spin')} />
                </Button>
              </Tip>

              <Tip content={themeMeta[themeMode].label} side="bottom">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={cycleTheme}
                  aria-label={themeMeta[themeMode].label}
                >
                  <ThemeIcon />
                </Button>
              </Tip>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-5xl px-4 py-4 sm:px-6 sm:py-5">
          {unauthorized ? (
            <Alert variant="warning" className="mb-4">
              <CircleAlertIcon aria-hidden="true" />
              <AlertTitle>登录会话已过期</AlertTitle>
              <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-3">
                <span>WebUI Gateway 鉴权已失效，自动刷新已暂停。</span>
                <Button size="sm" variant="default" asChild>
                  <a href={getLoginUrl()}>
                    <LogInIcon className="size-3.5" />
                    重新登录
                  </a>
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          {!unauthorized && errors.length > 0 ? (
            <Alert variant="destructive" className="mb-4">
              <CircleAlertIcon aria-hidden="true" />
              <AlertTitle>数据加载失败</AlertTitle>
              <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-3">
                <span>{errors.join('；')}</span>
                <Button type="button" size="sm" variant="outline" onClick={() => void refresh(true)}>
                  <RefreshCwIcon className="size-3.5" />
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          <Tabs value={activeTab} onValueChange={handleTabChange} className="gap-4">
            <TabsList>
              <TabsTrigger value="conversations">
                <span>对话</span>
                <span className="font-mono text-xs tabular-nums opacity-60">{data?.conversations.length ?? 0}</span>
              </TabsTrigger>

              <TabsTrigger value="warnings">
                <span>警告</span>
                <span
                  className={cn(
                    'font-mono text-xs tabular-nums',
                    warningCount > 0 ? 'font-semibold text-destructive' : 'opacity-60',
                  )}
                >
                  {warningCount}
                </span>
              </TabsTrigger>

              <TabsTrigger value="auto">
                <span>自动判断</span>
                {data && !data.auto.enabled ? (
                  <span className="text-[11px] opacity-55">未启用</span>
                ) : (
                  <span className="font-mono text-xs tabular-nums opacity-60">{data?.auto.decisions.length ?? 0}</span>
                )}
              </TabsTrigger>

              <TabsTrigger value="memories">
                <span>记忆</span>
                {data && !data.memoryEnabled ? (
                  <span className="text-[11px] opacity-55">未启用</span>
                ) : (
                  <span className="font-mono text-xs tabular-nums opacity-60">{data?.memories.length ?? 0}</span>
                )}
              </TabsTrigger>
            </TabsList>

            {!data && initialLoading ? (
              <LoadingState tab={activeTab} />
            ) : !data ? (
              <EmptyState
                icon={WifiOffIcon}
                title={unauthorized ? '需要重新登录' : '未能载入 Chatsalt 数据'}
                description={unauthorized ? '请先完成 WebUI Gateway 登录验证。' : '请确认服务正在运行后重试。'}
                action={
                  unauthorized ? (
                    <Button size="sm" asChild>
                      <a href={getLoginUrl()}>
                        <LogInIcon className="size-3.5" />
                        前往登录
                      </a>
                    </Button>
                  ) : (
                    <Button type="button" size="sm" variant="outline" onClick={() => void refresh(true)}>
                      <RefreshCwIcon className="size-3.5" />
                      重新载入
                    </Button>
                  )
                }
              />
            ) : (
              <>
                <TabsContent value="conversations">
                  <ConversationsView
                    records={data.conversations}
                    peerNames={data.peerNames}
                    filter={conversationsFilter}
                    onFilterChange={setConversationsFilter}
                    expandedIds={expandedConversationIds}
                    onToggleExpand={handleToggleConversation}
                    onExpandIds={handleExpandConversationIds}
                    onCollapseAll={handleCollapseAllConversations}
                    highlightedRef={highlightedRef}
                    onJumpToAuto={data.auto.enabled ? handleJumpToAuto : undefined}
                  />
                </TabsContent>

                <TabsContent value="warnings">
                  <WarningsView
                    records={data.warnings}
                    peerNames={data.peerNames}
                    filter={warningsFilter}
                    onFilterChange={setWarningsFilter}
                    onJumpToConversation={handleJumpToConversation}
                  />
                </TabsContent>

                <TabsContent value="auto">
                  <AutoDecisionsView
                    data={data.auto}
                    peerNames={data.peerNames}
                    filter={autoFilter}
                    onFilterChange={setAutoFilter}
                    highlightedRef={highlightedRef}
                    onJumpToConversation={handleJumpToConversation}
                  />
                </TabsContent>

                <TabsContent value="memories">
                  <MemoriesView
                    records={data.memories}
                    peerNames={data.peerNames}
                    enabled={data.memoryEnabled}
                    filter={memoriesFilter}
                    onFilterChange={setMemoriesFilter}
                    onUpdateMemory={updateMemory}
                    onDeleteMemory={removeMemory}
                  />
                </TabsContent>
              </>
            )}
          </Tabs>
        </main>
      </div>
    </TooltipProvider>
  );
}
