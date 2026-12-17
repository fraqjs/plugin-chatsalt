import {
  AlertCircleIcon,
  BellOffIcon,
  BotIcon,
  EyeOffIcon,
  MessageCircleIcon,
  SlidersHorizontalIcon,
  VolumeXIcon,
} from 'lucide-react';
import { useMemo, useState } from 'react';

import { CopyButton } from '@/components/common/copy-button';
import { EmptyState } from '@/components/common/empty-state';
import { FilterBar, PopoverFilterSection, SegmentedControl } from '@/components/common/filter-bar';
import { SceneIcon, SeqTag } from '@/components/common/scene-badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tip } from '@/components/ui/tooltip';
import {
  formatCompactTime,
  formatDuration,
  formatFullTime,
  formatPeerFilterLabel,
  formatSender,
  resolvePeerName,
} from '@/lib/format';
import {
  autoOutcomeMeta,
  autoReasonLabel,
  autoVerdictMeta,
  type FormattedAnswerMetric,
  formatAnswerMetrics,
  formatAutoVerdictBadge,
} from '@/lib/labels';
import type { AutoData, AutoDecisionRecord, AutoOutcome, AutoVerdict, MessageRef } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface AutoFilter {
  query: string;
  group: string;
  verdict: 'all' | 'non_silent' | AutoVerdict;
  outcome: 'all' | AutoOutcome;
}

export const defaultAutoFilter: AutoFilter = {
  query: '',
  group: 'all',
  verdict: 'all',
  outcome: 'all',
};

const verdictIconMap: Record<AutoVerdict, { icon: typeof MessageCircleIcon; className: string }> = {
  reply: { icon: MessageCircleIcon, className: 'text-success' },
  silent: { icon: VolumeXIcon, className: 'text-muted-foreground/55' },
  mute: { icon: BellOffIcon, className: 'text-warning' },
  error: { icon: AlertCircleIcon, className: 'text-destructive' },
};

const toneTextClass = {
  neutral: 'text-muted-foreground',
  positive: 'text-success',
  warning: 'text-warning',
  danger: 'text-destructive',
} as const;

const toneBarClass = {
  neutral: 'text-foreground/35',
  positive: 'text-success',
  warning: 'text-warning',
  danger: 'text-destructive',
} as const;

function MiniGauge({
  ratio,
  thresholdRatio,
  tone,
}: {
  ratio: number;
  thresholdRatio?: number;
  tone: FormattedAnswerMetric['tone'];
}) {
  const fillWidth = Math.max(2, Math.round(ratio * 100));
  const tickX = thresholdRatio !== undefined ? Math.round(thresholdRatio * 100) : undefined;
  return (
    <svg
      viewBox="0 0 100 6"
      className={cn('h-1.5 w-14 shrink-0 overflow-visible', toneBarClass[tone])}
      aria-hidden="true"
    >
      <rect x="0" y="1" width="100" height="4" rx="2" className="fill-muted" />
      <rect x="0" y="1" width={fillWidth} height="4" rx="2" className="fill-current" />
      {tickX !== undefined ? (
        <line x1={tickX} y1="0" x2={tickX} y2="6" className="stroke-foreground/45" strokeWidth="1.5" />
      ) : null}
    </svg>
  );
}

/** Concise status text shown on the right of a collapsed row (omits redundant "沉默" on routine chatter). */
function getCompactStatusLabel(record: AutoDecisionRecord): string | undefined {
  if (record.verdict === 'reply') {
    return autoReasonLabel[record.reason] ?? '回复';
  }
  if (record.verdict === 'silent') {
    return record.reason !== 'none' ? (autoReasonLabel[record.reason] ?? record.reason) : undefined;
  }
  return autoVerdictMeta[record.verdict].label;
}

/** Pick 1–2 decisive signals for the collapsed secondary line so rows stay calm and scannable. */
function pickSummarySignals(record: AutoDecisionRecord, metrics: FormattedAnswerMetric[]): FormattedAnswerMetric[] {
  if (metrics.length === 0) {
    return [];
  }
  const byKey = new Map(metrics.map((m) => [m.key, m]));
  const pick = (...keys: string[]) =>
    keys.map((k) => byKey.get(k)).filter((m): m is FormattedAnswerMetric => Boolean(m));

  if (record.reason === 'implicit_address') {
    return pick('to_bot');
  }
  if (record.reason === 'continuation') {
    return pick('responds_to_bot');
  }
  if (record.reason === 'interjection') {
    return pick('intent', 'topic_fit');
  }
  if (record.reason === 'sensitive') {
    return pick('sensitive');
  }
  if (record.reason === 'mute') {
    return pick('wants_bot_quiet');
  }
  const privateExchange = byKey.get('private_exchange');
  if (privateExchange?.tone === 'warning') {
    return [privateExchange];
  }
  return pick('topic_fit');
}

export function AutoDecisionsView({
  data,
  peerNames,
  filter,
  onFilterChange,
  highlightedRef,
  onJumpToConversation,
}: {
  data: AutoData;
  peerNames: Readonly<Record<string, string>>;
  filter: AutoFilter;
  onFilterChange: (next: AutoFilter) => void;
  highlightedRef?: MessageRef;
  onJumpToConversation?: (ref: MessageRef) => void;
}) {
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const groupOptions = useMemo(() => {
    const counts = new Map<number, number>();
    for (const groupId of data.groups ?? []) {
      counts.set(groupId, 0);
    }
    for (const record of data.decisions) {
      counts.set(record.groupId, (counts.get(record.groupId) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [data.groups, data.decisions]);

  const filtered = useMemo(() => {
    const keyword = filter.query.trim().toLowerCase();
    return data.decisions.filter((record) => {
      if (filter.group !== 'all' && String(record.groupId) !== filter.group) {
        return false;
      }
      if (filter.verdict === 'non_silent' && record.verdict === 'silent') {
        return false;
      }
      if (filter.verdict !== 'all' && filter.verdict !== 'non_silent' && record.verdict !== filter.verdict) {
        return false;
      }
      if (filter.outcome !== 'all' && record.outcome !== filter.outcome) {
        return false;
      }
      if (keyword) {
        const peerName = resolvePeerName(peerNames, 'group', record.groupId) ?? '';
        const haystack = [
          record.input,
          record.senderName,
          peerName,
          String(record.senderId),
          String(record.groupId),
          record.model ?? '',
          record.error ?? '',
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
  }, [data.decisions, peerNames, filter]);

  const quickVerdict: 'all' | 'non_silent' | 'reply' =
    filter.verdict === 'non_silent' || filter.verdict === 'reply' ? filter.verdict : 'all';
  const popoverActiveCount =
    (filter.group !== 'all' ? 1 : 0) +
    (filter.outcome !== 'all' ? 1 : 0) +
    (filter.verdict === 'silent' || filter.verdict === 'mute' || filter.verdict === 'error' ? 1 : 0);
  const hasActiveFilters =
    filter.query.trim().length > 0 || filter.verdict !== 'all' || filter.group !== 'all' || filter.outcome !== 'all';

  if (!data.enabled) {
    return (
      <EmptyState
        icon={BotIcon}
        title="自动模式未启用"
        description="启用 auto.enabled 后，群消息的决策打分与执行结果将展示在这里。"
      />
    );
  }

  return (
    <div className="space-y-3">
      <FilterBar
        query={filter.query}
        onQueryChange={(query) => onFilterChange({ ...filter, query })}
        placeholder="搜索消息、群名/群号、发送者或 #序号…"
        totalCount={data.decisions.length}
        filteredCount={filtered.length}
        hasActiveFilters={hasActiveFilters}
        onReset={() => onFilterChange(defaultAutoFilter)}
        quickFilter={
          <SegmentedControl
            value={quickVerdict}
            onChange={(verdict) => onFilterChange({ ...filter, verdict })}
            ariaLabel="快速筛选判定"
            options={[
              { value: 'all', label: '全部' },
              { value: 'non_silent', label: '非沉默' },
              { value: 'reply', label: '回复' },
            ]}
          />
        }
        popoverActiveCount={popoverActiveCount}
        popoverContent={
          <>
            <PopoverFilterSection
              title="判定结果"
              value={filter.verdict}
              onChange={(verdict) => onFilterChange({ ...filter, verdict })}
              options={[
                { value: 'all', label: '全部判定' },
                { value: 'non_silent', label: '仅非沉默' },
                { value: 'reply', label: '回复' },
                { value: 'silent', label: '沉默' },
                { value: 'mute', label: '静音' },
                { value: 'error', label: '出错' },
              ]}
            />
            <PopoverFilterSection
              title="结算状态"
              value={filter.outcome}
              onChange={(outcome) => onFilterChange({ ...filter, outcome })}
              options={[
                { value: 'all', label: '全部状态' },
                { value: 'selected', label: '已采用' },
                { value: 'superseded', label: '同批覆盖' },
                { value: 'budget', label: '超出配额' },
                { value: 'busy', label: '回复中跳过' },
                { value: 'muted', label: '静音中' },
                { value: 'direct', label: '已被直接触发' },
                { value: 'pending', label: '等待结算' },
              ]}
            />
            {groupOptions.length > 1 ? (
              <PopoverFilterSection
                title="监控群"
                value={filter.group}
                onChange={(group) => onFilterChange({ ...filter, group })}
                options={[
                  { value: 'all', label: `全部群 (${data.decisions.length})` },
                  ...groupOptions.map(([groupId, count]) => ({
                    value: String(groupId),
                    label: formatPeerFilterLabel(peerNames, 'group', groupId, count),
                  })),
                ]}
              />
            ) : null}
          </>
        }
        extraActions={
          data.thresholds ? (
            <Popover>
              <Tip content="查看 thresholds 与监控群">
                <PopoverTrigger asChild>
                  <Button type="button" variant="outline" size="icon-sm" aria-label="查看自动模式阈值">
                    <SlidersHorizontalIcon />
                  </Button>
                </PopoverTrigger>
              </Tip>
              <PopoverContent className="w-60 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">thresholds</span>
                  {data.shadow ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-warning">
                      <EyeOffIcon className="size-3" aria-hidden="true" />
                      影子模式
                    </span>
                  ) : null}
                </div>
                <dl className="space-y-1 font-mono text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-muted-foreground">addressed</dt>
                    <dd className="tabular-nums">≥ {data.thresholds.addressed}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-muted-foreground">continuation</dt>
                    <dd className="tabular-nums">≥ {data.thresholds.continuation}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-muted-foreground">topicFit</dt>
                    <dd className="tabular-nums">≥ {data.thresholds.topicFit}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-muted-foreground">privateExchange</dt>
                    <dd className="tabular-nums">≥ {data.thresholds.privateExchange}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-muted-foreground">sensitive</dt>
                    <dd className="tabular-nums">≥ {data.thresholds.sensitive}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-muted-foreground">wantsBotQuiet</dt>
                    <dd className="tabular-nums">≥ {data.thresholds.wantsBotQuiet}</dd>
                  </div>
                </dl>
                {data.groups && data.groups.length > 0 ? (
                  <div className="space-y-1 border-t pt-2 text-[11px] text-muted-foreground">
                    <p>监控群</p>
                    <ul className="space-y-0.5">
                      {data.groups.map((groupId) => {
                        const name = resolvePeerName(peerNames, 'group', groupId);
                        return (
                          <li key={groupId} className="flex items-center justify-between gap-2">
                            <span className="truncate text-foreground/85">{name ?? `群 ${groupId}`}</span>
                            <span className="shrink-0 font-mono tabular-nums">{groupId}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
              </PopoverContent>
            </Popover>
          ) : null
        }
      />

      {data.decisions.length === 0 ? (
        <EmptyState
          icon={BotIcon}
          title="暂无自动判断记录"
          description="监控群收到非直接触发消息后，决策结果会实时记录在此。"
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={BotIcon}
          title="没有匹配的判断记录"
          description={`共 ${data.decisions.length} 条记录被当前条件过滤。`}
          action={
            <Button type="button" variant="outline" size="sm" onClick={() => onFilterChange(defaultAutoFilter)}>
              重置筛选
            </Button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card divide-y">
          {filtered.map((record) => {
            const sender = formatSender(record.senderName, record.senderId);
            const verdictMeta = autoVerdictMeta[record.verdict];
            const VerdictIcon = verdictIconMap[record.verdict].icon;
            const statusLabel = getCompactStatusLabel(record);
            const showOutcomePill =
              record.outcome !== 'ignored' &&
              record.outcome !== 'selected' &&
              !(record.verdict === 'mute' && record.outcome === 'muted');
            const metrics = record.answers ? formatAnswerMetrics(record.answers, data.thresholds) : [];
            const summarySignals = pickSummarySignals(record, metrics);
            const hasDetails = metrics.length > 0 || Boolean(record.error);
            const expanded = expandedIds.has(record.id);
            const isSilent = record.verdict === 'silent';
            const isHighlighted =
              highlightedRef !== undefined &&
              highlightedRef.peerId === record.groupId &&
              highlightedRef.messageSeq === record.messageSeq;

            const timeTip = [
              formatFullTime(record.createdAt),
              formatDuration(record.latencyMs),
              record.model,
              record.inputTokens !== undefined ? `${record.inputTokens} tok` : undefined,
            ]
              .filter(Boolean)
              .join(' · ');

            return (
              <article key={record.id} className={cn(isHighlighted && 'bg-info-surface/40')}>
                <div
                  role={hasDetails ? 'button' : undefined}
                  tabIndex={hasDetails ? 0 : undefined}
                  aria-expanded={hasDetails ? expanded : undefined}
                  onClick={hasDetails ? () => toggleExpand(record.id) : undefined}
                  onKeyDown={
                    hasDetails
                      ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            toggleExpand(record.id);
                          }
                        }
                      : undefined
                  }
                  className={cn(
                    'flex items-start gap-3 px-4 py-2.5 transition-colors outline-none',
                    hasDetails && 'cursor-pointer hover:bg-surface/60 focus-visible:bg-surface/80',
                  )}
                >
                  <Tip content={formatAutoVerdictBadge(record.verdict, record.reason)}>
                    <span className="mt-1 shrink-0">
                      <VerdictIcon
                        className={cn('size-3.5', verdictIconMap[record.verdict].className)}
                        aria-label={verdictMeta.label}
                      />
                    </span>
                  </Tip>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-start justify-between gap-3">
                      <p
                        className={cn(
                          'min-w-0 flex-1 whitespace-pre-wrap break-words text-sm leading-5',
                          isSilent ? 'text-foreground/75' : 'text-foreground',
                        )}
                      >
                        {record.input}
                      </p>

                      <div className="flex shrink-0 items-center gap-2 pt-0.5 text-xs">
                        {statusLabel ? (
                          <span
                            className={cn(
                              'font-medium',
                              record.verdict === 'reply'
                                ? 'text-success'
                                : record.verdict === 'mute'
                                  ? 'text-warning'
                                  : record.verdict === 'error'
                                    ? 'text-destructive'
                                    : 'text-muted-foreground',
                            )}
                          >
                            {statusLabel}
                          </span>
                        ) : null}
                        {showOutcomePill ? (
                          <span className="rounded bg-muted px-1.5 py-0.25 text-[11px] text-muted-foreground">
                            {autoOutcomeMeta[record.outcome].label}
                          </span>
                        ) : null}
                        <Tip content={timeTip}>
                          <time
                            className="font-mono tabular-nums text-muted-foreground/80"
                            dateTime={new Date(record.createdAt).toISOString()}
                          >
                            {formatCompactTime(record.createdAt)}
                          </time>
                        </Tip>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                        <Tip content={sender.secondary ? `QQ ${sender.secondary}` : undefined}>
                          <span className="max-w-32 truncate">{sender.primary}</span>
                        </Tip>
                        <SceneIcon
                          scene="group"
                          peerId={record.groupId}
                          peerName={resolvePeerName(peerNames, 'group', record.groupId)}
                        />
                        <SeqTag
                          seq={record.messageSeq}
                          onClick={
                            record.outcome === 'selected' && onJumpToConversation
                              ? () => onJumpToConversation({ peerId: record.groupId, messageSeq: record.messageSeq })
                              : undefined
                          }
                          tip={record.outcome === 'selected' ? '跳转到「对话」查看回复' : undefined}
                        />
                      </div>

                      {!expanded && summarySignals.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-x-2.5 font-mono text-[11px] tabular-nums">
                          {summarySignals.map((metric) => (
                            <span
                              key={metric.key}
                              className={cn('inline-flex items-center gap-1', toneTextClass[metric.tone])}
                            >
                              {metric.key !== 'intent' ? <span className="opacity-70">{metric.label}</span> : null}
                              <span className="font-medium">{metric.displayValue}</span>
                            </span>
                          ))}
                        </div>
                      ) : null}

                      {!expanded && record.error ? (
                        <span className="max-w-72 truncate font-mono text-[11px] text-destructive/90">
                          {record.error}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>

                {expanded ? (
                  <div className="space-y-2.5 border-t bg-surface/40 px-4 py-3 sm:pl-10">
                    {metrics.length > 0 ? (
                      <div className="grid gap-x-8 gap-y-1.5 sm:grid-cols-2">
                        {metrics.map((metric) => (
                          <div key={metric.key} className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono text-muted-foreground">{metric.label}</span>
                            <div className="flex items-center gap-2">
                              {metric.ratio !== undefined ? (
                                <MiniGauge
                                  ratio={metric.ratio}
                                  thresholdRatio={metric.thresholdRatio}
                                  tone={metric.tone}
                                />
                              ) : null}
                              <span
                                className={cn(
                                  'min-w-12 text-right font-mono font-medium tabular-nums',
                                  toneTextClass[metric.tone],
                                )}
                              >
                                {metric.displayValue}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}

                    {record.error ? (
                      <div className="relative rounded-md border border-destructive-border bg-destructive-surface py-2 pr-9 pl-3">
                        <p className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-destructive">
                          {record.error}
                        </p>
                        <CopyButton text={record.error} label="复制错误" className="absolute top-1.5 right-1.5" />
                      </div>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-x-3 border-t pt-2 font-mono text-[11px] tabular-nums text-muted-foreground">
                      <span>{formatDuration(record.latencyMs)}</span>
                      {record.inputTokens !== undefined ? <span>{record.inputTokens} tok</span> : null}
                      {record.model ? <span>{record.model}</span> : null}
                      <span>{formatFullTime(record.createdAt)}</span>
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
