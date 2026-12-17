import { UserIcon, UsersIcon } from 'lucide-react';

import { Tip } from '@/components/ui/tooltip';
import type { Scene } from '@/lib/types';
import { cn } from '@/lib/utils';

export function SceneIcon({
  scene,
  peerId,
  peerName,
  showLabel = true,
  className,
}: {
  scene: Scene;
  peerId?: number;
  peerName?: string;
  showLabel?: boolean;
  className?: string;
}) {
  const kind = scene === 'group' ? '群聊' : '好友';
  const tip =
    peerName && peerId !== undefined
      ? `${kind} · ${peerName} (${peerId})`
      : peerId !== undefined
        ? `${kind} · ${peerId}`
        : kind;
  const display = peerName ?? (peerId !== undefined ? String(peerId) : undefined);

  return (
    <Tip content={tip}>
      <span className={cn('inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground', className)}>
        {scene === 'group' ? (
          <UsersIcon className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <UserIcon className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        {showLabel && display ? (
          <span className={cn('max-w-36 truncate', !peerName && 'font-mono tabular-nums')}>{display}</span>
        ) : null}
      </span>
    </Tip>
  );
}

export function SeqTag({ seq, onClick, tip }: { seq: number; onClick?: () => void; tip?: string }) {
  if (onClick) {
    return (
      <Tip content={tip ?? `查看消息 #${seq}`}>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClick();
          }}
          className="inline-flex items-center rounded px-1 py-0.5 font-mono text-xs tabular-nums text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          #{seq}
        </button>
      </Tip>
    );
  }
  return <span className="font-mono text-xs tabular-nums text-muted-foreground/80">#{seq}</span>;
}
