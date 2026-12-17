import type { milky } from '@fraqjs/fraq';

export type PeerScene = 'friend' | 'group';
export type PeerKey = `${PeerScene}:${number}`;

export function peerKey(scene: PeerScene, peerId: number): PeerKey {
  return `${scene}:${peerId}`;
}

const MAX_CACHE_ENTRIES = 2_000;

export class PeerNameCache {
  private readonly names = new Map<PeerKey, string>();

  set(scene: PeerScene, peerId: number, name: string | undefined): void {
    const trimmed = name?.trim();
    if (!trimmed) {
      return;
    }
    const key = peerKey(scene, peerId);
    if (this.names.has(key)) {
      this.names.delete(key);
    } else if (this.names.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.names.keys().next().value;
      if (oldest !== undefined) {
        this.names.delete(oldest);
      }
    }
    this.names.set(key, trimmed);
  }

  get(scene: PeerScene, peerId: number): string | undefined {
    return this.names.get(peerKey(scene, peerId));
  }

  observeMessage(message: milky.IncomingMessage): void {
    if (message.message_scene === 'group') {
      this.set('group', message.peer_id, message.group.remark || message.group.group_name);
    } else if (message.message_scene === 'friend') {
      this.set('friend', message.peer_id, message.friend.remark || message.friend.nickname);
    }
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(this.names);
  }
}
