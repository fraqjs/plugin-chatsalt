const shortDateTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const fullDateTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const clockFormatter = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function formatTime(timestamp: number, options?: { includeYear?: boolean }): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  const currentYear = new Date().getFullYear();
  if (options?.includeYear || date.getFullYear() !== currentYear) {
    return fullDateTimeFormatter.format(date);
  }
  return shortDateTimeFormatter.format(date);
}

export function formatFullTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return fullDateTimeFormatter.format(date);
}

const monthDayTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return clockFormatter.format(date);
}

export function formatCompactTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  const now = new Date();
  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return clockFormatter.format(date);
  }
  if (date.getFullYear() === now.getFullYear()) {
    return monthDayTimeFormatter.format(date);
  }
  return fullDateTimeFormatter.format(date);
}

export function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    return '0 ms';
  }
  const roundedMs = Math.round(durationMs);
  if (roundedMs < 1_000) {
    return `${roundedMs} ms`;
  }
  if (durationMs < 59_950) {
    return `${(durationMs / 1_000).toFixed(durationMs < 10_000 ? 2 : 1)} s`;
  }
  const totalSeconds = Math.round(durationMs / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes} min ${seconds} s` : `${minutes} min`;
}

export function formatSender(
  senderName: string | undefined,
  senderId: number | undefined,
): {
  primary: string;
  secondary?: string;
} {
  const trimmedName = senderName?.trim();
  const idText = senderId !== undefined ? String(senderId) : undefined;
  if (trimmedName && idText && trimmedName !== idText) {
    return { primary: trimmedName, secondary: idText };
  }
  return { primary: trimmedName || idText || '未知用户' };
}

export function formatSingleLinePreview(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function resolvePeerName(
  peerNames: Readonly<Record<string, string>>,
  scene: 'friend' | 'group',
  peerId: number | undefined,
): string | undefined {
  if (peerId === undefined) {
    return undefined;
  }
  return peerNames[`${scene}:${peerId}`];
}

export function formatPeerFilterLabel(
  peerNames: Readonly<Record<string, string>>,
  scene: 'friend' | 'group',
  peerId: number,
  count: number,
): string {
  const name = resolvePeerName(peerNames, scene, peerId);
  const label = name ?? `${scene === 'group' ? '群' : '好友'} ${peerId}`;
  return `${label} (${count})`;
}
