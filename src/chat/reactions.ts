import type { Context } from '@fraqjs/fraq';

import { toolReactionKind } from '../tool';
import type { ChatMessage } from './thread';

export const REACTION_FACES = {
  processing: 424, // PressButton
  vision: 289, // OpenEyes
  memory: 481, // Learn
  busy: 373, // Busy
  rejected: 479, // Reject
  error: 41, // Tremble
} as const;

export class ChatReactions {
  private readonly reactedFaces = new Set<number>();
  private readonly enabled: boolean;

  constructor(
    private readonly ctx: Context,
    private readonly message: ChatMessage,
    enabled: boolean,
  ) {
    this.enabled = enabled && message.message_scene === 'group';
  }

  /**
   * Sends the initial processing reaction without swallowing errors, so inability to interact
   * with the message fails fast before invoking the model.
   */
  async markProcessing(): Promise<void> {
    if (!this.enabled) {
      return;
    }
    this.reactedFaces.add(REACTION_FACES.processing);
    await this.ctx.client.send_group_message_reaction({
      group_id: this.message.peer_id,
      message_seq: this.message.message_seq,
      reaction: String(REACTION_FACES.processing),
    });
  }

  async react(faceId: number): Promise<void> {
    if (!this.enabled || this.reactedFaces.has(faceId)) {
      return;
    }
    this.reactedFaces.add(faceId);
    try {
      await this.ctx.client.send_group_message_reaction({
        group_id: this.message.peer_id,
        message_seq: this.message.message_seq,
        reaction: String(faceId),
      });
    } catch (error) {
      this.ctx.logger.warn(
        `Failed to react with face ${faceId} to message ${this.message.message_seq} in group ${this.message.peer_id}`,
        error,
      );
    }
  }

  reactForTool(toolName: string): Promise<void> {
    return this.react(REACTION_FACES[toolReactionKind(toolName)]);
  }

  markRejected(): Promise<void> {
    return this.react(REACTION_FACES.rejected);
  }

  markError(): Promise<void> {
    return this.react(REACTION_FACES.error);
  }
}
