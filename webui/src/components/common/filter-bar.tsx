import { CheckIcon, FilterIcon, RotateCcwIcon, SearchIcon, XIcon } from 'lucide-react';
import type * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly SegmentOption<T>[];
  ariaLabel: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex h-8 shrink-0 items-center rounded-md border border-border bg-surface/70 p-0.5"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'inline-flex h-full items-center rounded-sm px-2 text-xs font-medium whitespace-nowrap transition-colors',
              active ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function PopoverFilterSection<T extends string>({
  title,
  value,
  onChange,
  options,
}: {
  title: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string }[];
}) {
  return (
    <div className="space-y-1">
      <p className="px-1.5 text-[11px] font-medium text-muted-foreground">{title}</p>
      <div className="max-h-44 space-y-0.5 overflow-y-auto">
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => onChange(option.value)}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                selected
                  ? 'bg-accent font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              )}
            >
              <span className="truncate">{option.label}</span>
              {selected ? <CheckIcon className="size-3.5 shrink-0 text-foreground" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function FilterBar({
  query,
  onQueryChange,
  placeholder,
  quickFilter,
  popoverContent,
  popoverActiveCount = 0,
  extraActions,
  totalCount,
  filteredCount,
  hasActiveFilters,
  onReset,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  placeholder: string;
  quickFilter?: React.ReactNode;
  popoverContent?: React.ReactNode;
  popoverActiveCount?: number;
  extraActions?: React.ReactNode;
  totalCount: number;
  filteredCount: number;
  hasActiveFilters: boolean;
  onReset: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-44 flex-1 sm:max-w-64">
        <SearchIcon
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={placeholder}
          className="pr-7 pl-8 text-xs sm:text-xs"
          aria-label={placeholder}
        />
        {query ? (
          <button
            type="button"
            onClick={() => onQueryChange('')}
            className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label="清空搜索"
          >
            <XIcon className="size-3" />
          </button>
        ) : null}
      </div>

      {quickFilter}

      <div className="ml-auto flex items-center gap-1.5">
        {hasActiveFilters ? (
          <span className="inline-flex items-center gap-1 font-mono text-xs tabular-nums text-muted-foreground">
            <span>
              {filteredCount}/{totalCount}
            </span>
            <Tip content="重置筛选">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={onReset}
                aria-label="重置筛选"
                className="text-muted-foreground hover:text-foreground"
              >
                <RotateCcwIcon />
              </Button>
            </Tip>
          </span>
        ) : null}

        {popoverContent ? (
          <Popover>
            <Tip content="更多筛选">
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant={popoverActiveCount > 0 ? 'secondary' : 'outline'}
                  size="icon-sm"
                  aria-label="更多筛选"
                  className="relative"
                >
                  <FilterIcon />
                  {popoverActiveCount > 0 ? (
                    <span className="absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full bg-primary font-mono text-[10px] text-primary-foreground">
                      {popoverActiveCount}
                    </span>
                  ) : null}
                </Button>
              </PopoverTrigger>
            </Tip>
            <PopoverContent className="space-y-3">{popoverContent}</PopoverContent>
          </Popover>
        ) : null}

        {extraActions}
      </div>
    </div>
  );
}
