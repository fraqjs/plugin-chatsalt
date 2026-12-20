import type { DecisionsOptions } from './decisions';
import {
  defaultInterjectRules,
  defaultThresholds,
  INTENTS,
  type IntentHints,
  type InterjectRules,
  type Thresholds,
} from './judge';
import type { AutoSchedulerOptions } from './scheduler';

export interface AutoPluginOptions {
  enabled?: boolean;
  groups: number[];
  shadow?: boolean;
  decisions: DecisionsOptions;
  names: string[];
  expertise: string;
  avoidTopics?: string[];
  stateMessages?: number;
  debounceMs?: number;
  maxBurstWaitMs?: number;
  interject?: InterjectRules;
  intentHints?: IntentHints;
  interjectWithin?: number;
  budget?: {
    perHour?: number;
    minIntervalMs?: number;
    perUserIntervalMs?: number;
  };
  muteOnComplaintMs?: number;
  thresholds?: Partial<Thresholds>;
}

export interface ResolvedAutoConfig {
  shadow: boolean;
  decisions: DecisionsOptions;
  groups: number[];
  expertise: string;
  scheduler: AutoSchedulerOptions;
}

const DEFAULT_AVOID_TOPICS = ['politics', 'history', 'romance or sexual content'];

function isProbability(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

function validateInterjectRules(interject: InterjectRules): void {
  for (const [intent, rule] of Object.entries(interject)) {
    if (!(INTENTS as readonly string[]).includes(intent)) {
      throw new Error(`Unknown intent "${intent}" in auto.interject; expected one of ${INTENTS.join(', ')}.`);
    }
    const valid =
      isProbability(rule) ||
      (typeof rule === 'object' &&
        rule !== null &&
        isProbability(rule.probability) &&
        (rule.topicFit === undefined ||
          (typeof rule.topicFit === 'number' && rule.topicFit >= 0 && rule.topicFit <= 3)));
    if (!valid) {
      throw new Error(
        `auto.interject.${intent} must be a probability between 0 and 1, or { probability, topicFit? } with topicFit between 0 and 3.`,
      );
    }
  }
}

function validateIntentHints(intentHints: IntentHints): void {
  for (const [intent, hints] of Object.entries(intentHints)) {
    if (!(INTENTS as readonly string[]).includes(intent)) {
      throw new Error(`Unknown intent "${intent}" in auto.intentHints; expected one of ${INTENTS.join(', ')}.`);
    }
    if (!Array.isArray(hints) || hints.some((hint) => typeof hint !== 'string')) {
      throw new Error(`auto.intentHints.${intent} must be a list of strings.`);
    }
  }
}

export function resolveAutoConfig(auto?: AutoPluginOptions): ResolvedAutoConfig | undefined {
  if (!(auto?.enabled ?? false) || !auto) {
    return undefined;
  }

  const expertise = auto.expertise?.trim();
  if (!expertise) {
    throw new Error('auto.expertise is required when auto mode is enabled.');
  }
  if (!Array.isArray(auto.groups) || auto.groups.length === 0) {
    throw new Error('auto.groups must list at least one group when auto mode is enabled.');
  }

  const interject = auto.interject ?? defaultInterjectRules;
  validateInterjectRules(interject);

  const intentHints = auto.intentHints ?? {};
  validateIntentHints(intentHints);

  const interjectWithin = auto.interjectWithin ?? 3;
  if (!Number.isInteger(interjectWithin) || interjectWithin < 1) {
    throw new Error('auto.interjectWithin must be a positive integer.');
  }

  const groups = [...auto.groups];
  return {
    shadow: auto.shadow ?? false,
    decisions: auto.decisions,
    groups,
    expertise,
    scheduler: {
      groups: new Set(groups),
      profile: {
        names: auto.names ?? [],
        expertise,
        avoidTopics: auto.avoidTopics ?? DEFAULT_AVOID_TOPICS,
      },
      thresholds: { ...defaultThresholds, ...auto.thresholds },
      interject,
      intentHints,
      interjectWithin,
      stateMessages: auto.stateMessages ?? 8,
      debounceMs: auto.debounceMs ?? 3_000,
      maxBurstWaitMs: auto.maxBurstWaitMs ?? 10_000,
      perHour: auto.budget?.perHour ?? 3,
      minIntervalMs: auto.budget?.minIntervalMs ?? 10 * 60_000,
      perUserIntervalMs: auto.budget?.perUserIntervalMs ?? 30 * 60_000,
      muteOnComplaintMs: auto.muteOnComplaintMs ?? 6 * 3_600_000,
    },
  };
}
