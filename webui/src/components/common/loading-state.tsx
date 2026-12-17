import { Skeleton } from '@/components/ui/skeleton';
import type { TabId } from '@/lib/types';

export function LoadingState({ tab }: { tab: TabId }) {
  return (
    <div className="overflow-hidden rounded-lg border bg-card divide-y" aria-label="正在载入">
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className="flex items-start gap-3 px-4 py-3.5">
          {tab !== 'memories' ? <Skeleton className="mt-0.5 size-4 shrink-0 rounded-full" /> : null}
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-3.5 w-20" />
            </div>
            <Skeleton className="h-4 w-4/5" />
            {tab === 'conversations' || tab === 'auto' ? <Skeleton className="h-3.5 w-3/5" /> : null}
          </div>
        </div>
      ))}
    </div>
  );
}
