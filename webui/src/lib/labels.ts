import type { AutoOutcome, AutoThresholds, AutoVerdict, ConversationOutcome, WarningKind } from './types';

export const autoReasonLabel: Record<string, string> = {
  implicit_address: '被叫到',
  continuation: '接话',
  interjection: '主动插话',
  sensitive: '敏感话题',
  mute: '被嫌烦',
  none: '无',
  error: '出错',
};

export const intentLabel: Record<string, string> = {
  chatter: '闲聊',
  share_setback: '诉苦',
  share_success: '报喜',
  discussion: '讨论',
  question: '提问',
};

export const conversationOutcomeMeta: Record<
  ConversationOutcome,
  {
    label: string;
    outputTitle: string;
    variant: 'success' | 'destructive' | 'outline' | 'warning';
  }
> = {
  replied: { label: '已回复', outputTitle: 'Chatsalt 回复', variant: 'success' },
  shadow: { label: '影子模式', outputTitle: '影子回复（未发送）', variant: 'warning' },
  skipped: { label: '放弃发言', outputTitle: '放弃发言输出', variant: 'outline' },
  rejected: { label: '已拒绝', outputTitle: '模型拒绝输出', variant: 'destructive' },
};

export const warningKindMeta: Record<
  WarningKind,
  {
    label: string;
    variant: 'destructive' | 'warning' | 'info';
  }
> = {
  generation: { label: '处理失败', variant: 'destructive' },
  tool: { label: '工具错误', variant: 'destructive' },
  rejected: { label: '模型拒绝', variant: 'warning' },
  auto: { label: '自动模式', variant: 'info' },
};

export const autoVerdictMeta: Record<
  AutoVerdict,
  {
    label: string;
    variant: 'success' | 'outline' | 'warning' | 'destructive';
  }
> = {
  reply: { label: '回复', variant: 'success' },
  silent: { label: '沉默', variant: 'outline' },
  mute: { label: '静音', variant: 'warning' },
  error: { label: '出错', variant: 'destructive' },
};

export const autoOutcomeMeta: Record<
  AutoOutcome,
  {
    label: string;
    variant: 'info' | 'secondary' | 'warning' | 'outline';
  }
> = {
  pending: { label: '等待结算', variant: 'info' },
  selected: { label: '已采用', variant: 'info' },
  superseded: { label: '同批覆盖', variant: 'outline' },
  budget: { label: '超出配额', variant: 'warning' },
  busy: { label: '回复中跳过', variant: 'outline' },
  muted: { label: '静音中', variant: 'warning' },
  direct: { label: '已被直接触发', variant: 'outline' },
  ignored: { label: '—', variant: 'outline' },
};

export interface FormattedAnswerMetric {
  key: string;
  label: string;
  displayValue: string;
  tone: 'neutral' | 'positive' | 'warning' | 'danger';
  thresholdHint?: string;
  /** Normalized 0..1 fill ratio for compact visual gauges (undefined for categorical fields). */
  ratio?: number;
  /** Normalized 0..1 threshold mark position on the gauge. */
  thresholdRatio?: number;
  /** Whether this metric carries meaningful signal worth surfacing in collapsed rows. */
  notable: boolean;
}

const answerOrder = [
  'intent',
  'topic_fit',
  'addressee',
  'to_bot',
  'responds_to_bot',
  'private_exchange',
  'sensitive',
  'wants_bot_quiet',
] as const;

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

export function formatAnswerMetrics(
  answers: Record<string, number | string>,
  thresholds?: AutoThresholds,
): FormattedAnswerMetric[] {
  const keys = [
    ...answerOrder.filter((key) => Object.hasOwn(answers, key)),
    ...Object.keys(answers).filter((key) => !(answerOrder as readonly string[]).includes(key)),
  ];

  return keys.map((key) => {
    const raw = answers[key];
    const num = typeof raw === 'number' ? raw : Number.NaN;

    switch (key) {
      case 'addressee': {
        const value = String(raw);
        return {
          key,
          label: key,
          displayValue: value,
          tone: value === 'bot' ? 'positive' : 'neutral',
          notable: value === 'bot' || value === 'about_bot',
        };
      }
      case 'to_bot': {
        const hit = thresholds !== undefined && !Number.isNaN(num) && num >= thresholds.addressed;
        return {
          key,
          label: key,
          displayValue: String(raw),
          tone: hit ? 'positive' : 'neutral',
          thresholdHint: thresholds ? `≥ ${thresholds.addressed}` : undefined,
          ratio: Number.isNaN(num) ? undefined : clamp01(num),
          thresholdRatio: thresholds ? clamp01(thresholds.addressed) : undefined,
          notable: hit || (!Number.isNaN(num) && num >= 0.35),
        };
      }
      case 'responds_to_bot': {
        const hit = thresholds !== undefined && !Number.isNaN(num) && num >= thresholds.continuation;
        return {
          key,
          label: key,
          displayValue: String(raw),
          tone: hit ? 'positive' : 'neutral',
          thresholdHint: thresholds ? `≥ ${thresholds.continuation}` : undefined,
          ratio: Number.isNaN(num) ? undefined : clamp01(num),
          thresholdRatio: thresholds ? clamp01(thresholds.continuation) : undefined,
          notable: hit || (!Number.isNaN(num) && num >= 0.35),
        };
      }
      case 'topic_fit': {
        const hit = thresholds !== undefined && !Number.isNaN(num) && num >= thresholds.topicFit;
        return {
          key,
          label: key,
          displayValue: `${raw}/3`,
          tone: hit ? 'positive' : 'neutral',
          thresholdHint: thresholds ? `≥ ${thresholds.topicFit}` : undefined,
          ratio: Number.isNaN(num) ? undefined : clamp01(num / 3),
          thresholdRatio: thresholds ? clamp01(thresholds.topicFit / 3) : undefined,
          notable: true,
        };
      }
      case 'intent': {
        return {
          key,
          label: key,
          displayValue: String(raw),
          tone: 'neutral',
          notable: true,
        };
      }
      case 'private_exchange': {
        const hit = thresholds !== undefined && !Number.isNaN(num) && num >= thresholds.privateExchange;
        return {
          key,
          label: key,
          displayValue: String(raw),
          tone: hit ? 'warning' : 'neutral',
          thresholdHint: thresholds ? `≥ ${thresholds.privateExchange}` : undefined,
          ratio: Number.isNaN(num) ? undefined : clamp01(num),
          thresholdRatio: thresholds ? clamp01(thresholds.privateExchange) : undefined,
          notable: hit || (!Number.isNaN(num) && num >= 0.3),
        };
      }
      case 'sensitive': {
        const hit = thresholds !== undefined && !Number.isNaN(num) && num >= thresholds.sensitive;
        return {
          key,
          label: key,
          displayValue: String(raw),
          tone: hit ? 'danger' : 'neutral',
          thresholdHint: thresholds ? `≥ ${thresholds.sensitive}` : undefined,
          ratio: Number.isNaN(num) ? undefined : clamp01(num),
          thresholdRatio: thresholds ? clamp01(thresholds.sensitive) : undefined,
          notable: hit || (!Number.isNaN(num) && num >= 0.3),
        };
      }
      case 'wants_bot_quiet': {
        const hit = thresholds !== undefined && !Number.isNaN(num) && num >= thresholds.wantsBotQuiet;
        return {
          key,
          label: key,
          displayValue: String(raw),
          tone: hit ? 'danger' : 'neutral',
          thresholdHint: thresholds ? `≥ ${thresholds.wantsBotQuiet}` : undefined,
          ratio: Number.isNaN(num) ? undefined : clamp01(num),
          thresholdRatio: thresholds ? clamp01(thresholds.wantsBotQuiet) : undefined,
          notable: hit || (!Number.isNaN(num) && num >= 0.3),
        };
      }
      default:
        return {
          key,
          label: key,
          displayValue: String(raw),
          tone: 'neutral',
          notable: false,
        };
    }
  });
}

export function formatAutoVerdictBadge(verdict: AutoVerdict, reason: string): string {
  const base = autoVerdictMeta[verdict].label;
  if (!reason || reason === 'none' || reason === verdict) {
    return base;
  }
  const translated = autoReasonLabel[reason] ?? reason;
  if (translated === base) {
    return base;
  }
  return `${base} · ${translated}`;
}
