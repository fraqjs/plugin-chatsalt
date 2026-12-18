import { fetch as undiciFetch } from 'undici';

import pkg from '../package.json';

import type { ReadableStream } from 'node:stream/web';

export const DEFAULT_IMAGE_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export interface FetchedImage {
  data: Uint8Array;
  mediaType: string;
}

export interface FetchImageOptions {
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  fetch?: typeof undiciFetch;
}

function matchesBytes(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.byteLength < offset + signature.length) {
    return false;
  }
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature[i]) {
      return false;
    }
  }
  return true;
}

function matchesAscii(bytes: Uint8Array, text: string, offset = 0): boolean {
  if (bytes.byteLength < offset + text.length) {
    return false;
  }
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

/** Sniffs common raster image MIME types from magic bytes. */
export function detectImageMediaType(bytes: Uint8Array): string | undefined {
  if (matchesBytes(bytes, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg';
  }
  if (matchesBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  if (matchesAscii(bytes, 'GIF87a') || matchesAscii(bytes, 'GIF89a')) {
    return 'image/gif';
  }
  if (matchesAscii(bytes, 'RIFF', 0) && matchesAscii(bytes, 'WEBP', 8)) {
    return 'image/webp';
  }
  if (matchesAscii(bytes, 'BM')) {
    return 'image/bmp';
  }
  if (matchesAscii(bytes, 'ftyp', 4) && bytes.byteLength >= 12) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === 'avif' || brand === 'avis') {
      return 'image/avif';
    }
    if (brand === 'heic' || brand === 'heix' || brand === 'mif1') {
      return 'image/heic';
    }
  }
  return undefined;
}

function parseImageContentType(header: string | null): string | undefined {
  if (!header) {
    return undefined;
  }
  const normalized = header.split(';', 1)[0].trim().toLowerCase();
  if (!normalized.startsWith('image/')) {
    return undefined;
  }
  const subtype = normalized.slice('image/'.length);
  if (!subtype || subtype === '*') {
    return undefined;
  }
  return normalized === 'image/jpg' ? 'image/jpeg' : normalized;
}

async function readLimitedBody(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Uint8Array> {
  if (!body) {
    return new Uint8Array();
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > maxBytes) {
        throw new Error(`图片大小超过 ${maxBytes} 字节限制。`);
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel(error).catch(() => undefined);
    throw error;
  }

  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export async function fetchImage(input: string, options: FetchImageOptions = {}): Promise<FetchedImage> {
  const url = new URL(input);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('只允许下载 HTTP 或 HTTPS 图片');
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  const fetchImpl = options.fetch ?? undiciFetch;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

  const response = await fetchImpl(url, {
    signal,
    headers: {
      accept: 'image/*',
      'user-agent': `fraq-plugin-chatsalt/${pkg.version}`,
    },
  });

  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`图片请求失败：HTTP ${response.status}`);
  }

  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel();
    throw new Error(`图片大小超过 ${maxBytes} 字节限制。`);
  }

  const data = await readLimitedBody(response.body as ReadableStream<Uint8Array> | null, maxBytes);
  if (data.byteLength === 0) {
    throw new Error('图片内容为空。');
  }

  const contentTypeHeader = response.headers.get('content-type');
  const mediaType = detectImageMediaType(data) ?? parseImageContentType(contentTypeHeader);
  if (!mediaType) {
    throw new Error(`不支持的图片格式（Content-Type: ${contentTypeHeader || '未知'}）`);
  }

  return { data, mediaType };
}
