import type { ai } from '@fraqjs/plugin-ai';

export function stringifyModel(model: ai.LanguageModel | ai.ImageModel): string {
  if (typeof model === 'string') {
    return model;
  }
  return model.modelId;
}

export function stringifyError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
