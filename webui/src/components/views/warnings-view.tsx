import { AlertCircleIcon, AlertTriangleIcon, BellOffIcon, ShieldBanIcon, WrenchIcon } from 'lucide-react';
import { useMemo } from 'react';

import { CopyButton } from '@/components/common/copy-button';
import { EmptyState } from '@/components/common/empty-state';
import { FilterBar, PopoverFilterSection, SegmentedControl } from '@/components/common/filter-bar';
import { SceneIcon, SeqTag } from '@/components/common/scene-badge';
import { Button } from '@/components/ui/button';
import { Tip } from '@/components/ui/tooltip';
import { formatFullTime, formatPeerFilterLabel, formatSender, formatTime, resolvePeerName } from '@/lib/format';
import { warningKindMeta } from '@/lib/labels';
import type { MessageRef, WarningKind, WarningRecord } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface WarningsFilter {
  query: string;
  kind: 'all' | WarningKind;
  scope: string;
}

export const defaultWarningsFilter: WarningsFilter = {
  query: '',
  kind: 'all',
  scope: 'all',
};

function scopeKey(record: WarningRecord): string | undefined {
  if (!record.scene || record.peerId === undefined) {
    return undefined;
  }
  return `${record.scene}:${record.peerId}`;
}

const kindIconMap: Record<WarningKind, { icon: typeof AlertCircleIcon; className: string }> = {
  generation: { icon: AlertCircleIcon, className: 'text-destructive' },
  tool: { icon: WrenchIcon, className: 'text-destructive' },
  rejected: { icon: ShieldBanIcon, className: 'text-warning' },
  auto: { icon: BellOffIcon, className: 'text-info' },
};

export function WarningsView({
  records,
  peerNames,
  filter,
  onFilterChange,
  onJumpToConversation,
}: {
  records: WarningRecord[];
  peerNames: Readonly<Record<string, string>>;
  filter: WarningsFilter;
  onFilterChange: (next: WarningsFilter) => void;
  onJumpToConversation?: (ref: MessageRef) => void;
}) {
  const scopeOptions = useMemo(() => {
    const map = new Map<string, { scene: NonNullable<WarningRecord['scene']>; peerId: number; count: number }>();
    for (const record of records) {
      const key = scopeKey(record);
      if (!key || !record.scene || record.peerId === undefined) {
        continue;
      }
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, { scene: record.scene, peerId: record.peerId, count: 1 });
      }
    }
    return Array.from(map.entries()).sort((a, b) => b[1].count - a[1].count);
  }, [records]);

  const filtered = useMemo(() => {
    const keyword = filter.query.trim().toLowerCase();
    return records.filter((record) => {
      if (filter.kind !== 'all' && record.kind !== filter.kind) {
        return false;
      }
      if (filter.scope !== 'all' && scopeKey(record) !== filter.scope) {
        return false;
      }
      if (keyword) {
        const peerName = record.scene ? (resolvePeerName(peerNames, record.scene, record.peerId) ?? '') : '';
        const haystack = [
          record.message,
          record.detail ?? '',
          record.senderName ?? '',
          peerName,
          record.senderId !== undefined ? String(record.senderId) : '',
          record.peerId !== undefined ? String(record.peerId) : '',
          record.messageSeq !== undefined ? `#${record.messageSeq} ${record.messageSeq}` : '',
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
  const hasActiveFilters = filter.query.trim().length > 0 || filter.kind !== 'all' || popoverActiveCount > 0;

  if (records.length === 0) {
    return (
      <EmptyState
        icon={AlertTriangleIcon}
        title="暂无警告记录"
        description="模型报错、工具失败、拒绝回复或自动模式静音事件会汇总于此。"
      />
    );
  }

  return (
    <div className="space-y-3">
      <FilterBar
        query={filter.query}
        onQueryChange={(query) => onFilterChange({ ...filter, query })}
        placeholder="搜索警告内容、详情、发送者或群号…"
        totalCount={records.length}
        filteredCount={filtered.length}
        hasActiveFilters={hasActiveFilters}
        onReset={() => onFilterChange(defaultWarningsFilter)}
        quickFilter={
          <SegmentedControl
            value={filter.kind}
            onChange={(kind) => onFilterChange({ ...filter, kind })}
            ariaLabel="按警告类型筛选"
            options={[
              { value: 'all', label: '全部' },
              { value: 'tool', label: '工具' },
              { value: 'generation', label: '失败' },
              { value: 'rejected', label: '拒绝' },
              { value: 'auto', label: '自动' },
            ]}
          />
        }
        popoverActiveCount={popoverActiveCount}
        popoverContent={
          scopeOptions.length > 1 ? (
            <PopoverFilterSection
              title="会话"
              value={filter.scope}
              onChange={(scope) => onFilterChange({ ...filter, scope })}
              options={[
                { value: 'all', label: `全部会话 (${records.length})` },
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
          icon={AlertTriangleIcon}
          title="没有匹配的警告记录"
          description={`共 ${records.length} 条记录被当前条件过滤。`}
          action={
            <Button type="button" variant="outline" size="sm" onClick={() => onFilterChange(defaultWarningsFilter)}>
              重置筛选
            </Button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card divide-y">
          {filtered.map((record) => {
            const kindMeta = warningKindMeta[record.kind];
            const KindIcon = kindIconMap[record.kind].icon;
            const hasSender = record.senderName || record.senderId !== undefined;
            const sender = hasSender ? formatSender(record.senderName, record.senderId) : undefined;

            return (
              <article key={record.id} className="flex items-start gap-3 px-4 py-3.5">
                <Tip content={kindMeta.label}>
                  <span className="mt-0.5 shrink-0">
                    <KindIcon
                      className={cn('size-4', kindIconMap[record.kind].className)}
                      aria-label={kindMeta.label}
                    />
                  </span>
                </Tip>

                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <p className="break-words text-sm font-medium text-foreground">{record.message}</p>
                    <Tip content={formatFullTime(record.createdAt)}>
                      <time
                        className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground"
                        dateTime={new Date(record.createdAt).toISOString()}
                      >
                        {formatTime(record.createdAt)}
                      </time>
                    </Tip>
                  </div>

                  {record.scene || sender || record.messageSeq !== undefined ? (
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
                      {record.scene ? (
                        <SceneIcon
                          scene={record.scene}
                          peerId={record.peerId}
                          peerName={resolvePeerName(peerNames, record.scene, record.peerId)}
                        />
                      ) : null}
                      {sender ? (
                        <Tip content={sender.secondary ? `QQ ${sender.secondary}` : undefined}>
                          <span className="max-w-40 truncate">{sender.primary}</span>
                        </Tip>
                      ) : null}
                      {record.messageSeq !== undefined ? (
                        <SeqTag
                          seq={record.messageSeq}
                          onClick={
                            record.peerId !== undefined && onJumpToConversation
                              ? () =>
                                  onJumpToConversation({
                                    peerId: record.peerId as number,
                                    messageSeq: record.messageSeq as number,
                                  })
                              : undefined
                          }
                          tip="在「对话」中查找对应消息"
                        />
                      ) : null}
                    </div>
                  ) : null}

                  {record.detail ? (
                    <div className="relative rounded-md bg-surface/75 py-2 pr-9 pl-3">
                      <p className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-muted-foreground">
                        {record.detail}
                      </p>
                      <CopyButton text={record.detail} label="复制详情" className="absolute top-1.5 right-1.5" />
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
