import type { FetchedImage } from '../image';
import type { ThreadResources } from '../tool';

export interface WorkingContextScope {
  selfId: number;
  scene: 'friend' | 'group';
  peerId: number;
}

export type WorkingNoteKind = 'image_description' | 'web_search' | 'web_page' | 'message' | 'github';

export interface WorkingNote {
  key: string;
  kind: WorkingNoteKind;
  title: string;
  content: string;
  createdAt: number;
  updatedAt: number;
  /** Associated image id for `image_description` notes. */
  imageId?: string;
}

export interface WorkingNoteSnapshot {
  kind: WorkingNoteKind;
  title: string;
  content: string;
}

export interface PreloadedImage extends FetchedImage {
  imageId: string;
}

export interface CachedImageEntry extends FetchedImage {
  imageId: string;
  /** Original message seq if parseable from `imageId` (e.g. `image-123-1` -> 123). */
  sourceSeq?: number;
  /** Timestamp when the image was explicitly viewed via `view_image`. */
  viewedAt?: number;
  /** Most recent seq at which this image was explicitly viewed or directly replied to. */
  lastReferencedSeq?: number;
  /** Last access timestamp used for binary cache TTL & LRU eviction. */
  lastAccessedAt: number;
  /** Message seqs directly associated with this image (its source message, trigger message, bot replies). */
  relatedSeqs: Set<number>;
}

export interface CachedMessageEntry {
  xmlContent: string;
  resources: ThreadResources['resources'];
  files: ThreadResources['files'];
  forwards: ThreadResources['forwards'];
  cachedAt: number;
}

interface ToolCacheEntry<T> {
  value: T;
  expiresAt: number;
}

export interface WorkingContextOptions {
  /** Retention window for text working notes (ms). */
  noteTtlMs: number;
  /** Max text working notes kept per conversation scope. */
  maxNotes: number;
  /** Total character budget when injecting working notes into the prompt. */
  maxNoteChars: number;
  /** Max length of a single working note's content. */
  maxSingleNoteChars?: number;
  /** Time window in which a viewed image stays eligible for automatic preloading (ms). */
  imagePreloadTtlMs: number;
  /** Max seq distance from the last explicit view/reference to auto-preload without a direct reply. */
  imagePreloadMaxSeqGap: number;
  /** Max images automatically preloaded per turn (0 disables auto-preloading). */
  maxPreloadedImages: number;
  /** Retention window for cached image binaries (ms). */
  imageCacheTtlMs: number;
  /** Retention window for deduplicated tool responses (ms). */
  toolCacheTtlMs: number;
  /** Global memory ceiling for cached image binaries (bytes). Defaults to 64 MiB. */
  maxTotalImageBytes?: number;
  /** Max cached images kept per conversation scope. Defaults to 12. */
  maxImagesPerScope?: number;
  /** Injectable clock for testing. */
  now?: () => number;
}

export interface SelectPreloadedImagesOptions {
  currentSeq: number;
  /** Seqs referenced by `reply` segments in the triggering message. */
  repliedSeqs: readonly number[];
  /** Resource map of the current thread (used to confirm non-avatar images are still in context unless replied). */
  threadResources: ThreadResources['resources'];
}

interface SessionState {
  images: Map<string, CachedImageEntry>;
  notes: Map<string, WorkingNote>;
  messages: Map<number, CachedMessageEntry>;
  lastTouchedAt: number;
}

const DEFAULT_MAX_SINGLE_NOTE_CHARS = 1200;
const DEFAULT_MAX_TOTAL_IMAGE_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_IMAGES_PER_SCOPE = 12;
const MAX_TOOL_CACHE_ENTRIES = 80;
const MAX_CACHED_MESSAGES_PER_SCOPE = 12;

export function parseImageSourceSeq(imageId: string): number | undefined {
  const match = /^image-(\d+)(?:[.-]|$)/.exec(imageId);
  if (!match) {
    return undefined;
  }
  const seq = Number(match[1]);
  return Number.isSafeInteger(seq) ? seq : undefined;
}

export function truncateWorkingText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (maxChars <= 0) {
    return '';
  }
  const chars = Array.from(trimmed);
  if (chars.length <= maxChars) {
    return trimmed;
  }
  return `${chars
    .slice(0, Math.max(0, maxChars - 1))
    .join('')
    .trimEnd()}…`;
}

function scopeKey(scope: WorkingContextScope): string {
  return `${scope.selfId}:${scope.scene}:${scope.peerId}`;
}

/**
 * In-memory short-term working memory shared across consecutive turns of the same conversation.
 *
 * Keeps:
 * 1. Recently viewed/fetched images so follow-up questions in native-vision mode can preload active
 *    images directly without another `view_image` round-trip (and without failing on expired QQ URLs).
 * 2. Compact summaries of recent tool lookups (`describe_image`, `web_search`, `open_web_page`,
 *    `get_message`, GitHub) injected after `</thread>` so prompt prefix caching stays intact.
 * 3. Short-lived deduplication caches for repeated tool calls across turns.
 */
export class WorkingContextStore {
  private readonly sessions = new Map<string, SessionState>();
  private readonly toolCache = new Map<string, ToolCacheEntry<unknown>>();
  private readonly maxSingleNoteChars: number;
  private readonly maxTotalImageBytes: number;
  private readonly maxImagesPerScope: number;
  private readonly now: () => number;
  private totalImageBytes = 0;

  constructor(private readonly options: WorkingContextOptions) {
    this.maxSingleNoteChars = options.maxSingleNoteChars ?? DEFAULT_MAX_SINGLE_NOTE_CHARS;
    this.maxTotalImageBytes = options.maxTotalImageBytes ?? DEFAULT_MAX_TOTAL_IMAGE_BYTES;
    this.maxImagesPerScope = options.maxImagesPerScope ?? DEFAULT_MAX_IMAGES_PER_SCOPE;
    this.now = options.now ?? Date.now;
  }

  /** Returns a cached image binary if present and not expired, refreshing its LRU access time. */
  getCachedImage(scope: WorkingContextScope, imageId: string): FetchedImage | undefined {
    const session = this.sessions.get(scopeKey(scope));
    if (!session) {
      return undefined;
    }
    const entry = session.images.get(imageId);
    if (!entry) {
      return undefined;
    }
    const now = this.now();
    if (now - entry.lastAccessedAt > this.options.imageCacheTtlMs) {
      this.deleteImageEntry(session, imageId);
      this.cleanupSessionIfEmpty(scopeKey(scope), session);
      return undefined;
    }
    entry.lastAccessedAt = now;
    session.lastTouchedAt = now;
    return { data: entry.data, mediaType: entry.mediaType };
  }

  /**
   * Stores an image binary in the session cache. Pass `markViewed: true` when loaded via `view_image`
   * so the image becomes eligible for automatic preloading on immediate follow-up turns.
   */
  rememberImage(
    scope: WorkingContextScope,
    imageId: string,
    image: FetchedImage,
    options: { triggerSeq?: number; markViewed?: boolean } = {},
  ): void {
    const now = this.now();
    const key = scopeKey(scope);
    const session = this.getOrCreateSession(key, now);
    const existing = session.images.get(imageId);

    const sourceSeq = existing?.sourceSeq ?? parseImageSourceSeq(imageId);
    const relatedSeqs = existing?.relatedSeqs ?? new Set<number>();
    if (sourceSeq !== undefined) {
      relatedSeqs.add(sourceSeq);
    }
    if (options.triggerSeq !== undefined) {
      relatedSeqs.add(options.triggerSeq);
    }

    if (existing) {
      this.totalImageBytes -= existing.data.byteLength;
    }

    const entry: CachedImageEntry = {
      imageId,
      data: image.data,
      mediaType: image.mediaType,
      sourceSeq,
      viewedAt: options.markViewed ? now : existing?.viewedAt,
      lastReferencedSeq:
        options.markViewed && options.triggerSeq !== undefined
          ? Math.max(existing?.lastReferencedSeq ?? -Infinity, options.triggerSeq)
          : existing?.lastReferencedSeq,
      lastAccessedAt: now,
      relatedSeqs,
    };

    session.images.set(imageId, entry);
    this.totalImageBytes += image.data.byteLength;
    session.lastTouchedAt = now;

    this.pruneImages(session, now);
  }

  /** Associates a bot reply seq with images used during that turn so replying to the bot reactivates them. */
  linkImagesToReplySeq(scope: WorkingContextScope, imageIds: Iterable<string>, replySeq: number): void {
    const session = this.sessions.get(scopeKey(scope));
    if (!session) {
      return;
    }
    for (const imageId of imageIds) {
      const entry = session.images.get(imageId);
      if (entry) {
        entry.relatedSeqs.add(replySeq);
      }
    }
  }

  /**
   * Selects recently viewed images to preload at step 0 for native-vision models.
   *
   * An image is selected when:
   * - it was previously viewed via `view_image`,
   * - its binary is still within `imageCacheTtlMs`, AND
   * - either the user explicitly replied to a message linked to this image (source, trigger, or bot reply),
   *   OR it was viewed within `imagePreloadTtlMs`, is within `imagePreloadMaxSeqGap` messages, and is still
   *   present in the current thread (avatars bypass the `threadResources` check).
   */
  selectPreloadedImages(scope: WorkingContextScope, options: SelectPreloadedImagesOptions): PreloadedImage[] {
    if (this.options.maxPreloadedImages <= 0) {
      return [];
    }
    const key = scopeKey(scope);
    const session = this.sessions.get(key);
    if (!session) {
      return [];
    }

    const now = this.now();
    this.pruneExpiredImages(session, now);

    const candidates: Array<{ entry: CachedImageEntry; directReply: boolean; scoreTime: number }> = [];
    for (const entry of session.images.values()) {
      if (entry.viewedAt === undefined) {
        continue;
      }

      const directReply = options.repliedSeqs.some((seq) => entry.relatedSeqs.has(seq));
      if (directReply) {
        // Explicit reply reactivates this image for follow-ups as long as the binary is still cached.
        entry.lastReferencedSeq = Math.max(entry.lastReferencedSeq ?? -Infinity, options.currentSeq);
        entry.relatedSeqs.add(options.currentSeq);
        entry.lastAccessedAt = now;
        candidates.push({ entry, directReply: true, scoreTime: now });
        continue;
      }

      const withinTtl = now - entry.viewedAt <= this.options.imagePreloadTtlMs;
      if (!withinTtl) {
        continue;
      }

      const isAvatar = entry.imageId.startsWith('avatar:');
      const inThread = isAvatar || entry.imageId in options.threadResources;
      if (!inThread) {
        continue;
      }

      const seqGap =
        entry.lastReferencedSeq !== undefined ? options.currentSeq - entry.lastReferencedSeq : Number.POSITIVE_INFINITY;
      if (seqGap < 0 || seqGap > this.options.imagePreloadMaxSeqGap) {
        continue;
      }

      entry.lastAccessedAt = now;
      candidates.push({ entry, directReply: false, scoreTime: entry.viewedAt });
    }

    this.cleanupSessionIfEmpty(key, session);

    if (candidates.length === 0) {
      return [];
    }

    // Prioritize explicitly replied images first, then most recently viewed.
    candidates.sort((a, b) => {
      if (a.directReply !== b.directReply) {
        return a.directReply ? -1 : 1;
      }
      return b.scoreTime - a.scoreTime;
    });

    return candidates.slice(0, this.options.maxPreloadedImages).map(({ entry }) => ({
      imageId: entry.imageId,
      data: entry.data,
      mediaType: entry.mediaType,
    }));
  }

  /** Gets an existing note by key if still within `noteTtlMs`. */
  getNote(scope: WorkingContextScope, noteKey: string): WorkingNote | undefined {
    const key = scopeKey(scope);
    const session = this.sessions.get(key);
    if (!session) {
      return undefined;
    }
    const note = session.notes.get(noteKey);
    if (!note) {
      return undefined;
    }
    if (this.now() - note.updatedAt > this.options.noteTtlMs) {
      session.notes.delete(noteKey);
      this.cleanupSessionIfEmpty(key, session);
      return undefined;
    }
    return note;
  }

  /** Inserts or updates a text working note for the conversation scope. */
  recordNote(
    scope: WorkingContextScope,
    note: { key: string; kind: WorkingNoteKind; title: string; content: string; imageId?: string },
  ): void {
    if (this.options.maxNotes <= 0 || this.options.maxNoteChars <= 0) {
      return;
    }
    const content = truncateWorkingText(note.content, this.maxSingleNoteChars);
    if (!content) {
      return;
    }
    const now = this.now();
    const key = scopeKey(scope);
    const session = this.getOrCreateSession(key, now);
    const existing = session.notes.get(note.key);
    session.notes.set(note.key, {
      key: note.key,
      kind: note.kind,
      title: note.title.trim(),
      content,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      imageId: note.imageId ?? existing?.imageId,
    });
    session.lastTouchedAt = now;
    this.pruneNotes(session, now);
  }

  /** Appends additional detail to an existing note (e.g. follow-up `describe_image` Q&A) or creates it. */
  appendNote(
    scope: WorkingContextScope,
    note: { key: string; kind: WorkingNoteKind; title: string; addition: string; imageId?: string },
  ): void {
    const addition = note.addition.trim();
    if (!addition) {
      return;
    }
    const existing = this.getNote(scope, note.key);
    const combined = existing ? `${existing.content}\n${addition}` : addition;
    this.recordNote(scope, {
      key: note.key,
      kind: note.kind,
      title: existing?.title || note.title,
      content: combined,
      imageId: note.imageId ?? existing?.imageId,
    });
  }

  /** Returns active notes fitted within `maxNoteChars`, ordered oldest-to-newest for readability. */
  listNotes(scope: WorkingContextScope): WorkingNoteSnapshot[] {
    if (this.options.maxNotes <= 0 || this.options.maxNoteChars <= 0) {
      return [];
    }
    const key = scopeKey(scope);
    const session = this.sessions.get(key);
    if (!session) {
      return [];
    }
    const now = this.now();
    this.pruneNotes(session, now);
    this.cleanupSessionIfEmpty(key, session);

    const active = Array.from(session.notes.values()).sort((a, b) => b.updatedAt - a.updatedAt);
    const selected: WorkingNote[] = [];
    let usedChars = 0;

    for (const note of active) {
      const overhead = note.title.length + 12;
      const remaining = this.options.maxNoteChars - usedChars - overhead;
      if (remaining < 80) {
        if (selected.length === 0 && this.options.maxNoteChars > overhead + 20) {
          selected.push({
            ...note,
            content: truncateWorkingText(note.content, this.options.maxNoteChars - overhead),
          });
        }
        break;
      }
      const fittedContent =
        note.content.length <= remaining ? note.content : truncateWorkingText(note.content, remaining);
      selected.push({ ...note, content: fittedContent });
      usedChars += overhead + fittedContent.length;
    }

    return selected.toReversed().map(({ kind, title, content }) => ({ kind, title, content }));
  }

  /** Caches an expanded message fetched by `get_message` so repeats skip RPC and preserve resource URLs. */
  rememberMessage(scope: WorkingContextScope, seq: number, entry: Omit<CachedMessageEntry, 'cachedAt'>): void {
    const now = this.now();
    const key = scopeKey(scope);
    const session = this.getOrCreateSession(key, now);
    session.messages.set(seq, {
      xmlContent: entry.xmlContent,
      resources: { ...entry.resources },
      files: { ...entry.files },
      forwards: { ...entry.forwards },
      cachedAt: now,
    });
    session.lastTouchedAt = now;
    this.pruneMessages(session, now);
  }

  getCachedMessage(scope: WorkingContextScope, seq: number): CachedMessageEntry | undefined {
    const key = scopeKey(scope);
    const session = this.sessions.get(key);
    if (!session) {
      return undefined;
    }
    const entry = session.messages.get(seq);
    if (!entry) {
      return undefined;
    }
    if (this.now() - entry.cachedAt > this.options.noteTtlMs) {
      session.messages.delete(seq);
      this.cleanupSessionIfEmpty(key, session);
      return undefined;
    }
    return entry;
  }

  /** Merges non-expired resources from cached `get_message` entries into `target` without overwriting newer ones. */
  hydrateCachedResources(scope: WorkingContextScope, target: ThreadResources): void {
    const key = scopeKey(scope);
    const session = this.sessions.get(key);
    if (!session) {
      return;
    }
    const now = this.now();
    this.pruneMessages(session, now);
    for (const entry of session.messages.values()) {
      for (const [id, resource] of Object.entries(entry.resources)) {
        if (!(id in target.resources)) {
          target.resources[id] = resource;
        }
      }
      for (const [id, file] of Object.entries(entry.files)) {
        if (!(id in target.files)) {
          target.files[id] = file;
        }
      }
      for (const [id, forward] of Object.entries(entry.forwards)) {
        if (!(id in target.forwards)) {
          target.forwards[id] = forward;
        }
      }
    }
    this.cleanupSessionIfEmpty(key, session);
  }

  /** Looks up a short-lived deduplicated tool result (e.g. web search or fetched web page). */
  getCachedToolResult<T>(cacheKey: string): T | undefined {
    if (this.options.toolCacheTtlMs <= 0) {
      return undefined;
    }
    const entry = this.toolCache.get(cacheKey);
    if (!entry) {
      return undefined;
    }
    if (this.now() > entry.expiresAt) {
      this.toolCache.delete(cacheKey);
      return undefined;
    }
    // Refresh insertion order for LRU.
    this.toolCache.delete(cacheKey);
    this.toolCache.set(cacheKey, entry);
    return entry.value as T;
  }

  setCachedToolResult<T>(cacheKey: string, value: T): void {
    if (this.options.toolCacheTtlMs <= 0) {
      return;
    }
    const now = this.now();
    this.toolCache.delete(cacheKey);
    this.toolCache.set(cacheKey, { value, expiresAt: now + this.options.toolCacheTtlMs });

    if (this.toolCache.size > MAX_TOOL_CACHE_ENTRIES) {
      for (const [k, entry] of this.toolCache) {
        if (now > entry.expiresAt || this.toolCache.size > MAX_TOOL_CACHE_ENTRIES) {
          this.toolCache.delete(k);
        }
        if (this.toolCache.size <= MAX_TOOL_CACHE_ENTRIES) {
          break;
        }
      }
    }
  }

  private getOrCreateSession(key: string, now: number): SessionState {
    let session = this.sessions.get(key);
    if (!session) {
      session = {
        images: new Map(),
        notes: new Map(),
        messages: new Map(),
        lastTouchedAt: now,
      };
      this.sessions.set(key, session);
    }
    return session;
  }

  private deleteImageEntry(session: SessionState, imageId: string): void {
    const entry = session.images.get(imageId);
    if (!entry) {
      return;
    }
    session.images.delete(imageId);
    this.totalImageBytes = Math.max(0, this.totalImageBytes - entry.data.byteLength);
  }

  private pruneExpiredImages(session: SessionState, now: number): void {
    for (const [imageId, entry] of session.images) {
      if (now - entry.lastAccessedAt > this.options.imageCacheTtlMs) {
        this.deleteImageEntry(session, imageId);
      }
    }
  }

  private pruneImages(currentSession: SessionState, now: number): void {
    this.pruneExpiredImages(currentSession, now);

    // Per-scope cap
    if (currentSession.images.size > this.maxImagesPerScope) {
      const oldest = Array.from(currentSession.images.values()).sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
      for (const entry of oldest) {
        if (currentSession.images.size <= this.maxImagesPerScope) {
          break;
        }
        this.deleteImageEntry(currentSession, entry.imageId);
      }
    }

    // Global byte cap across all scopes
    if (this.totalImageBytes > this.maxTotalImageBytes) {
      const allEntries: Array<{ key: string; session: SessionState; entry: CachedImageEntry }> = [];
      for (const [key, session] of this.sessions) {
        this.pruneExpiredImages(session, now);
        for (const entry of session.images.values()) {
          allEntries.push({ key, session, entry });
        }
      }
      allEntries.sort((a, b) => a.entry.lastAccessedAt - b.entry.lastAccessedAt);
      for (const item of allEntries) {
        if (this.totalImageBytes <= this.maxTotalImageBytes) {
          break;
        }
        this.deleteImageEntry(item.session, item.entry.imageId);
        this.cleanupSessionIfEmpty(item.key, item.session);
      }
    }
  }

  private pruneNotes(session: SessionState, now: number): void {
    for (const [noteKey, note] of session.notes) {
      if (now - note.updatedAt > this.options.noteTtlMs) {
        session.notes.delete(noteKey);
      }
    }
    if (session.notes.size > this.options.maxNotes) {
      const oldest = Array.from(session.notes.values()).sort((a, b) => a.updatedAt - b.updatedAt);
      for (const note of oldest) {
        if (session.notes.size <= this.options.maxNotes) {
          break;
        }
        session.notes.delete(note.key);
      }
    }
  }

  private pruneMessages(session: SessionState, now: number): void {
    for (const [seq, entry] of session.messages) {
      if (now - entry.cachedAt > this.options.noteTtlMs) {
        session.messages.delete(seq);
      }
    }
    if (session.messages.size > MAX_CACHED_MESSAGES_PER_SCOPE) {
      const oldest = Array.from(session.messages.entries()).sort((a, b) => a[1].cachedAt - b[1].cachedAt);
      for (const [seq] of oldest) {
        if (session.messages.size <= MAX_CACHED_MESSAGES_PER_SCOPE) {
          break;
        }
        session.messages.delete(seq);
      }
    }
  }

  private cleanupSessionIfEmpty(key: string, session: SessionState): void {
    if (session.images.size === 0 && session.notes.size === 0 && session.messages.size === 0) {
      this.sessions.delete(key);
    }
  }
}
