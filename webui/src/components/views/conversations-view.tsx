import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CornerDownRightIcon,
  EyeOffIcon,
  MessageSquareIcon,
  MinusCircleIcon,
  ShieldBanIcon,
  SparklesIcon,
  WrenchIcon,
} from 'lucide-react';
import { useMemo } from 'react';

import { CopyButton } from '@/components/common/copy-button';
import { EmptyState } from '@/components/common/empty-state';
import { FilterBar, PopoverFilterSection, SegmentedControl } from '@/components/common/filter-bar';
import { SceneIcon, SeqTag } from '@/components/common/scene-badge';
import { Button } from '@/components/ui/button';
import { Tip } from '@/components/ui/tooltip';
import {
  formatDuration,
  formatFullTime,
  formatPeerFilterLabel,
  formatSender,
  formatSingleLinePreview,
  formatTime,
  resolvePeerName,
} from '@/lib/format';
import { autoReasonLabel, conversationOutcomeMeta, intentLabel } from '@/lib/labels';
import type { ConversationOutcome, ConversationRecord, MessageRef } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface ConversationsFilter {
  query: string;
  scope: string;
  outcome: 'all' | ConversationOutcome;
  source: 'all' | 'direct' | 'auto';
}

export const defaultConversationsFilter: ConversationsFilter = {
  query: '',
  scope: 'all',
  outcome: 'all',
  source: 'all',
};

function scopeKey(record: Pick<ConversationRecord, 'scene' | 'peerId'>): string {
  return `${record.scene}:${record.peerId}`;
}

const outcomeIconMap: Record<ConversationOutcome, { icon: typeof CheckCircle2Icon; className: string }> = {
  replied: { icon: CheckCircle2Icon, className: 'text-success' },
  shadow: { icon: EyeOffIcon, className: 'text-warning' },
  skipped: { icon: MinusCircleIcon, className: 'text-muted-foreground' },
  rejected: { icon: ShieldBanIcon, className: 'text-destructive' },
};

export function ConversationsView({
  records,
  peerNames,
  filter,
  onFilterChange,
  expandedIds,
  onToggleExpand,
  onExpandIds,
  onCollapseAll,
  highlightedRef,
  onJumpToAuto,
}: {
  records: ConversationRecord[];
  peerNames: Readonly<Record<string, string>>;
  filter: ConversationsFilter;
  onFilterChange: (next: ConversationsFilter) => void;
  expandedIds: ReadonlySet<number>;
  onToggleExpand: (id: number) => void;
  onExpandIds: (ids: number[]) => void;
  onCollapseAll: () => void;
  highlightedRef?: MessageRef;
  onJumpToAuto?: (ref: MessageRef) => void;
}) {
  const scopeOptions = useMemo(() => {
    const map = new Map<string, { scene: ConversationRecord['scene']; peerId: number; count: number }>();
    for (const record of records) {
      const key = scopeKey(record);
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
      if (filter.scope !== 'all' && scopeKey(record) !== filter.scope) {
        return false;
      }
      if (filter.outcome !== 'all' && record.outcome !== filter.outcome) {
        return false;
      }
      if (filter.source === 'auto' && !record.autoReason) {
        return false;
      }
      if (filter.source === 'direct' && record.autoReason) {
        return false;
      }
      if (keyword) {
        const peerName = resolvePeerName(peerNames, record.scene, record.peerId) ?? '';
        const haystack = [
          record.input,
          record.output,
          record.senderName,
          peerName,
          String(record.senderId),
          String(record.peerId),
          `#${record.messageSeq}`,
          String(record.messageSeq),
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

  const popoverActiveCount = (filter.scope !== 'all' ? 1 : 0) + (filter.outcome !== 'all' ? 1 : 0);
  const hasActiveFilters = filter.query.trim().length > 0 || filter.source !== 'all' || popoverActiveCount > 0;
  const allFilteredExpanded = filtered.length > 0 && filtered.every((record) => expandedIds.has(record.id));

  if (records.length === 0) {
    return (
      <EmptyState
        icon={MessageSquareIcon}
        title="暂无对话记录"
        description="触发对话或自动模式回复后，会话与工具耗时将实时记录于此。"
      />
    );
  }

  return (
    <div className="space-y-3">
      <FilterBar
        query={filter.query}
        onQueryChange={(query) => onFilterChange({ ...filter, query })}
        placeholder="搜索内容、发送者、群号或 #序号…"
        totalCount={records.length}
        filteredCount={filtered.length}
        hasActiveFilters={hasActiveFilters}
        onReset={() => onFilterChange(defaultConversationsFilter)}
        quickFilter={
          <SegmentedControl
            value={filter.source}
            onChange={(source) => onFilterChange({ ...filter, source })}
            ariaLabel="按触发方式筛选"
            options={[
              { value: 'all', label: '全部' },
              { value: 'direct', label: '直接' },
              { value: 'auto', label: '自动' },
            ]}
          />
        }
        popoverActiveCount={popoverActiveCount}
        popoverContent={
          <>
            <PopoverFilterSection
              title="结果状态"
              value={filter.outcome}
              onChange={(outcome) => onFilterChange({ ...filter, outcome })}
              options={[
                { value: 'all', label: '全部状态' },
                { value: 'replied', label: '已回复' },
                { value: 'shadow', label: '影子模式' },
                { value: 'skipped', label: '放弃发言' },
                { value: 'rejected', label: '已拒绝' },
              ]}
            />
            {scopeOptions.length > 1 ? (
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
            ) : null}
          </>
        }
        extraActions={
          filtered.length > 0 ? (
            <Tip content={allFilteredExpanded ? '收起全部' : '展开全部'}>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label={allFilteredExpanded ? '收起全部' : '展开全部'}
                onClick={() => (allFilteredExpanded ? onCollapseAll() : onExpandIds(filtered.map((r) => r.id)))}
              >
                {allFilteredExpanded ? <ChevronsDownUpIcon /> : <ChevronsUpDownIcon />}
              </Button>
            </Tip>
          ) : null
        }
      />

      {filtered.length === 0 ? (
        <EmptyState
          icon={MessageSquareIcon}
          title="没有匹配的对话记录"
          description={`共 ${records.length} 条记录被当前条件过滤。`}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onFilterChange(defaultConversationsFilter)}
            >
              重置筛选
            </Button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card divide-y">
          {filtered.map((record) => {
            const expanded = expandedIds.has(record.id);
            const sender = formatSender(record.senderName, record.senderId);
            const peerName = resolvePeerName(peerNames, record.scene, record.peerId);
            const outcomeMeta = conversationOutcomeMeta[record.outcome];
            const OutcomeIcon = outcomeIconMap[record.outcome].icon;
            const isHighlighted =
              highlightedRef !== undefined &&
              highlightedRef.peerId === record.peerId &&
              highlightedRef.messageSeq === record.messageSeq;
            const inputPreview = formatSingleLinePreview(record.input);
            const outputPreview = formatSingleLinePreview(record.output);

            return (
              <article key={record.id} className={cn(isHighlighted && 'bg-info-surface/40')}>
                <div
                  role="button"
                  tabIndex={0}
                  aria-expanded={expanded}
                  onClick={() => onToggleExpand(record.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onToggleExpand(record.id);
                    }
                  }}
                  className="flex cursor-pointer items-start gap-3 px-4 py-3 transition-colors outline-none hover:bg-surface/60 focus-visible:bg-surface/80"
                >
                  <Tip content={outcomeMeta.label}>
                    <span className="mt-0.5 shrink-0">
                      <OutcomeIcon
                        className={cn('size-4', outcomeIconMap[record.outcome].className)}
                        aria-label={outcomeMeta.label}
                      />
                    </span>
                  </Tip>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                        <Tip content={sender.secondary ? `QQ ${sender.secondary}` : undefined}>
                          <span className="max-w-40 truncate text-sm font-medium text-foreground">
                            {sender.primary}
                          </span>
                        </Tip>
                        <SceneIcon
                          scene={record.scene}
                          peerId={record.peerId}
                          peerName={peerName}
                          showLabel={record.scene === 'group'}
                        />
                        <SeqTag
                          seq={record.messageSeq}
                          onClick={
                            record.autoReason && onJumpToAuto
                              ? () => onJumpToAuto({ peerId: record.peerId, messageSeq: record.messageSeq })
                              : undefined
                          }
                          tip={record.autoReason ? '在「自动判断」中查看该消息' : undefined}
                        />
                        {record.autoReason ? (
                          <span className="inline-flex items-center gap-1 text-xs text-info">
                            <SparklesIcon className="size-3" aria-hidden="true" />
                            <span>
                              {autoReasonLabel[record.autoReason] ?? record.autoReason}
                              {record.autoIntent ? `·${intentLabel[record.autoIntent] ?? record.autoIntent}` : ''}
                            </span>
                          </span>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs tabular-nums text-muted-foreground">
                        {record.toolCallCount > 0 ? (
                          <Tip
                            content={`调用 ${record.toolCallCount} 次工具 · 耗时 ${formatDuration(record.toolDurationMs)}`}
                          >
                            <span className="inline-flex items-center gap-0.5">
                              <WrenchIcon className="size-3" aria-hidden="true" />
                              {record.toolCallCount}
                            </span>
                          </Tip>
                        ) : null}
                        <span>{formatDuration(record.durationMs)}</span>
                        <Tip content={formatFullTime(record.createdAt)}>
                          <time dateTime={new Date(record.createdAt).toISOString()}>
                            {formatTime(record.createdAt)}
                          </time>
                        </Tip>
                        <ChevronDownIcon
                          className={cn('size-3.5 transition-transform duration-150', expanded && 'rotate-180')}
                          aria-hidden="true"
                        />
                      </div>
                    </div>

                    {!expanded ? (
                      <div className="mt-1.5 space-y-0.5 text-sm">
                        <p className="truncate text-foreground/90">{inputPreview || '（空消息）'}</p>
                        <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                          <CornerDownRightIcon className="size-3 shrink-0 opacity-60" aria-hidden="true" />
                          <span className="truncate">{outputPreview || '（无输出）'}</span>
                        </p>
                      </div>
                    ) : null}
                  </div>
                </div>

                {expanded ? (
                  <div className="border-t bg-surface/35 px-4 py-3 sm:pl-11">
                    <div className="grid gap-4 md:grid-cols-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-muted-foreground">消息</span>
                          {record.input ? <CopyButton text={record.input} label="复制消息" /> : null}
                        </div>
                        <p className="whitespace-pre-wrap break-words text-sm leading-6 text-foreground">
                          {record.input || '（空消息）'}
                        </p>
                      </div>

                      <div className="min-w-0 space-y-1 border-t pt-3 md:border-t-0 md:border-l md:pt-0 md:pl-4">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-muted-foreground">
                            {outcomeMeta.outputTitle}
                          </span>
                          {record.output ? <CopyButton text={record.output} label="复制回复" /> : null}
                        </div>
                        {record.output ? (
                          <p
                            className={cn(
                              'whitespace-pre-wrap break-words text-sm leading-6',
                              record.outcome === 'skipped' || record.outcome === 'rejected'
                                ? 'font-mono text-xs text-muted-foreground'
                                : 'text-foreground',
                            )}
                          >
                            {record.output}
                          </p>
                        ) : (
                          <p className="text-xs italic text-muted-foreground">（无输出）</p>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {record.toolActivity.map((tool) => (
                          <span
                            key={tool.name}
                            className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-0.5 font-mono text-xs tabular-nums"
                          >
                            <WrenchIcon className="size-3 text-muted-foreground" aria-hidden="true" />
                            <span className="text-foreground">{tool.name}</span>
                            {tool.callCount > 1 ? (
                              <span className="text-muted-foreground">×{tool.callCount}</span>
                            ) : null}
                            <span className="text-muted-foreground">{formatDuration(tool.durationMs)}</span>
                          </span>
                        ))}
                      </div>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        Bot {record.selfId}
                        {record.scene === 'group' ? ` · 群 ${record.peerId} · 发送者 ${record.senderId}` : ''}
                      </span>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
