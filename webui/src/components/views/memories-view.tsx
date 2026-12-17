import { BrainIcon, CheckIcon, CircleAlertIcon, LoaderCircleIcon, PencilIcon, Trash2Icon, XIcon } from 'lucide-react';
import { useMemo, useState } from 'react';

import { CopyButton } from '@/components/common/copy-button';
import { EmptyState } from '@/components/common/empty-state';
import { FilterBar, PopoverFilterSection, SegmentedControl } from '@/components/common/filter-bar';
import { SceneIcon } from '@/components/common/scene-badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Tip } from '@/components/ui/tooltip';
import { formatFullTime, formatPeerFilterLabel, formatTime, resolvePeerName } from '@/lib/format';
import type { MemoryRecord, Scene } from '@/lib/types';

export interface MemoriesFilter {
  query: string;
  scene: 'all' | Scene;
  scope: string;
}

export const defaultMemoriesFilter: MemoriesFilter = {
  query: '',
  scene: 'all',
  scope: 'all',
};

function scopeKey(record: Pick<MemoryRecord, 'scene' | 'peer_id'>): string {
  return `${record.scene}:${record.peer_id}`;
}

export function MemoriesView({
  records,
  peerNames,
  enabled,
  filter,
  onFilterChange,
  onUpdateMemory,
  onDeleteMemory,
}: {
  records: MemoryRecord[];
  peerNames: Readonly<Record<string, string>>;
  enabled: boolean;
  filter: MemoriesFilter;
  onFilterChange: (next: MemoriesFilter) => void;
  onUpdateMemory: (id: number, content: string) => Promise<void>;
  onDeleteMemory: (id: number) => Promise<void>;
}) {
  const [editingId, setEditingId] = useState<number>();
  const [draftContent, setDraftContent] = useState('');
  const [savingId, setSavingId] = useState<number>();
  const [confirmId, setConfirmId] = useState<number>();
  const [deletingId, setDeletingId] = useState<number>();
  const [actionError, setActionError] = useState<string>();

  const hasMultipleBots = useMemo(() => {
    return new Set(records.map((r) => r.self_id)).size > 1;
  }, [records]);

  const scopeOptions = useMemo(() => {
    const map = new Map<string, { scene: Scene; peerId: number; count: number }>();
    for (const record of records) {
      if (filter.scene !== 'all' && record.scene !== filter.scene) {
        continue;
      }
      const key = scopeKey(record);
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, { scene: record.scene, peerId: record.peer_id, count: 1 });
      }
    }
    return Array.from(map.entries()).sort((a, b) => b[1].count - a[1].count);
  }, [records, filter.scene]);

  const filtered = useMemo(() => {
    const keyword = filter.query.trim().toLowerCase();
    return records.filter((record) => {
      if (filter.scene !== 'all' && record.scene !== filter.scene) {
        return false;
      }
      if (filter.scope !== 'all' && scopeKey(record) !== filter.scope) {
        return false;
      }
      if (keyword) {
        const peerName = resolvePeerName(peerNames, record.scene, record.peer_id) ?? '';
        const haystack = [
          record.content,
          peerName,
          String(record.id),
          `#${record.id}`,
          String(record.peer_id),
          String(record.self_id),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(keyword)) {
          return false;
        }
      }
      return true;
    });
  }, [records, peerNames, filter]);

  const popoverActiveCount = filter.scope !== 'all' ? 1 : 0;
  const hasActiveFilters = filter.query.trim().length > 0 || filter.scene !== 'all' || popoverActiveCount > 0;

  const handleStartEdit = (record: MemoryRecord) => {
    setConfirmId(undefined);
    setActionError(undefined);
    setEditingId(record.id);
    setDraftContent(record.content);
  };

  const handleCancelEdit = () => {
    setEditingId(undefined);
    setDraftContent('');
  };

  const handleSaveEdit = async (record: MemoryRecord) => {
    const trimmed = draftContent.trim();
    if (!trimmed) {
      return;
    }
    if (trimmed === record.content) {
      handleCancelEdit();
      return;
    }
    setSavingId(record.id);
    setActionError(undefined);
    try {
      await onUpdateMemory(record.id, trimmed);
      handleCancelEdit();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : `修改记忆 #${record.id} 失败`);
    } finally {
      setSavingId(undefined);
    }
  };

  const handleConfirmDelete = async (id: number) => {
    setDeletingId(id);
    setActionError(undefined);
    try {
      await onDeleteMemory(id);
      setConfirmId(undefined);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : `删除记忆 #${id} 失败`);
    } finally {
      setDeletingId(undefined);
    }
  };

  if (!enabled) {
    return (
      <EmptyState
        icon={BrainIcon}
        title="记忆功能未启用"
        description="启用 memory.enabled 后，持久化的群聊与好友记忆将展示在这里。"
      />
    );
  }

  if (records.length === 0) {
    return (
      <EmptyState
        icon={BrainIcon}
        title="暂无记忆记录"
        description="机器人在对话中调用 add_memory 工具后，记忆将显示在这里。"
      />
    );
  }

  return (
    <div className="space-y-3">
      {actionError ? (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}

      <FilterBar
        query={filter.query}
        onQueryChange={(query) => onFilterChange({ ...filter, query })}
        placeholder="搜索记忆内容、#ID 或群号/QQ…"
        totalCount={records.length}
        filteredCount={filtered.length}
        hasActiveFilters={hasActiveFilters}
        onReset={() => onFilterChange(defaultMemoriesFilter)}
        quickFilter={
          <SegmentedControl
            value={filter.scene}
            onChange={(scene) => onFilterChange({ ...filter, scene, scope: 'all' })}
            ariaLabel="按场景筛选"
            options={[
              { value: 'all', label: '全部' },
              { value: 'group', label: '群聊' },
              { value: 'friend', label: '好友' },
            ]}
          />
        }
        popoverActiveCount={popoverActiveCount}
        popoverContent={
          scopeOptions.length > 1 ? (
            <PopoverFilterSection
              title="会话范围"
              value={filter.scope}
              onChange={(scope) => onFilterChange({ ...filter, scope })}
              options={[
                { value: 'all', label: `全部会话 (${scopeOptions.reduce((sum, [, item]) => sum + item.count, 0)})` },
                ...scopeOptions.map(([key, item]) => ({
                  value: key,
                  label: formatPeerFilterLabel(peerNames, item.scene, item.peerId, item.count),
                })),
              ]}
            />
          ) : undefined
        }
      />

      {filtered.length === 0 ? (
        <EmptyState
          icon={BrainIcon}
          title="没有匹配的记忆记录"
          description={`共 ${records.length} 条记录被当前条件过滤。`}
          action={
            <Button type="button" variant="outline" size="sm" onClick={() => onFilterChange(defaultMemoriesFilter)}>
              重置筛选
            </Button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card divide-y">
          {filtered.map((record) => {
            const isEditing = editingId === record.id;
            const isSaving = savingId === record.id;
            const isConfirming = confirmId === record.id;
            const isDeleting = deletingId === record.id;
            const displayTime = record.updated_at || record.created_at;
            const timeTooltip =
              record.updated_at && record.updated_at !== record.created_at
                ? `更新于 ${formatFullTime(record.updated_at)} · 创建于 ${formatFullTime(record.created_at)}`
                : formatFullTime(record.created_at);
            return (
              <article key={record.id} className="group px-4 py-3 transition-colors hover:bg-surface/40">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
                    <span className="font-mono tabular-nums text-muted-foreground/80">#{record.id}</span>
                    <SceneIcon
                      scene={record.scene}
                      peerId={record.peer_id}
                      peerName={resolvePeerName(peerNames, record.scene, record.peer_id)}
                    />
                    {hasMultipleBots ? (
                      <span className="font-mono text-[11px] tabular-nums">Bot {record.self_id}</span>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Tip content={timeTooltip}>
                      <time
                        className="mr-1 font-mono text-xs tabular-nums text-muted-foreground"
                        dateTime={new Date(displayTime).toISOString()}
                      >
                        {formatTime(displayTime, { includeYear: true })}
                      </time>
                    </Tip>

                    {isEditing ? (
                      <>
                        <Tip content="保存修改 (⌘/Ctrl+Enter)">
                          <Button
                            type="button"
                            variant="default"
                            size="icon-xs"
                            disabled={isSaving || draftContent.trim().length === 0}
                            aria-label={`保存记忆 #${record.id}`}
                            onClick={() => void handleSaveEdit(record)}
                          >
                            {isSaving ? <LoaderCircleIcon className="animate-spin" /> : <CheckIcon />}
                          </Button>
                        </Tip>
                        <Tip content="取消">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={isSaving}
                            aria-label="取消修改"
                            onClick={handleCancelEdit}
                          >
                            <XIcon />
                          </Button>
                        </Tip>
                      </>
                    ) : isConfirming ? (
                      <>
                        <Tip content="确认删除">
                          <Button
                            type="button"
                            variant="destructive"
                            size="icon-xs"
                            disabled={isDeleting}
                            aria-label={`确认删除记忆 #${record.id}`}
                            onClick={() => void handleConfirmDelete(record.id)}
                          >
                            {isDeleting ? <LoaderCircleIcon className="animate-spin" /> : <CheckIcon />}
                          </Button>
                        </Tip>
                        <Tip content="取消">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={isDeleting}
                            aria-label="取消删除"
                            onClick={() => setConfirmId(undefined)}
                          >
                            <XIcon />
                          </Button>
                        </Tip>
                      </>
                    ) : (
                      <div className="flex items-center gap-0.5 sm:opacity-65 sm:transition-opacity sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                        <CopyButton text={record.content} label="复制记忆" />
                        <Tip content="修改记忆">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => handleStartEdit(record)}
                            className="text-muted-foreground hover:text-foreground"
                            aria-label={`修改记忆 #${record.id}`}
                          >
                            <PencilIcon />
                          </Button>
                        </Tip>
                        <Tip content="删除记忆">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => {
                              setEditingId(undefined);
                              setActionError(undefined);
                              setConfirmId(record.id);
                            }}
                            className="text-muted-foreground hover:text-destructive"
                            aria-label={`删除记忆 #${record.id}`}
                          >
                            <Trash2Icon />
                          </Button>
                        </Tip>
                      </div>
                    )}
                  </div>
                </div>

                {isEditing ? (
                  <textarea
                    value={draftContent}
                    onChange={(event) => setDraftContent(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        handleCancelEdit();
                      } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                        event.preventDefault();
                        void handleSaveEdit(record);
                      }
                    }}
                    disabled={isSaving}
                    rows={Math.max(2, Math.min(6, draftContent.split('\n').length + 1))}
                    aria-label={`编辑记忆 #${record.id} 内容`}
                    className="mt-2 w-full min-w-0 resize-y rounded-md border border-input bg-background px-2.5 py-1.5 text-sm leading-6 text-foreground placeholder:text-muted-foreground transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50"
                  />
                ) : (
                  <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-6 text-foreground">
                    {record.content}
                  </p>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
