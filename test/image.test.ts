import type { ai } from '@fraqjs/plugin-ai';
import { Response } from 'undici';

import { cacheBreakpoint, cacheLatestStepMessage } from '../src/cache';
import { detectImageMediaType, fetchImage } from '../src/image';
import { appendPendingImages, type PendingImage, type ThreadResources, viewImageTool } from '../src/tool';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF_BYTES = new TextEncoder().encode('GIF89a\x01\x00\x01\x00');
const WEBP_BYTES = new TextEncoder().encode('RIFF\x10\x00\x00\x00WEBPVP8 ');
const BMP_BYTES = new Uint8Array([0x42, 0x4d, 0x36, 0x00, 0x00, 0x00]);
const AVIF_BYTES = new Uint8Array([0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]);

function createMockFetch(response: Response): typeof import('undici').fetch {
  return (async () => response) as unknown as typeof import('undici').fetch;
}

describe('detectImageMediaType', () => {
  it('detects common image formats from magic bytes', () => {
    assert.equal(detectImageMediaType(PNG_BYTES), 'image/png');
    assert.equal(detectImageMediaType(JPEG_BYTES), 'image/jpeg');
    assert.equal(detectImageMediaType(GIF_BYTES), 'image/gif');
    assert.equal(detectImageMediaType(WEBP_BYTES), 'image/webp');
    assert.equal(detectImageMediaType(BMP_BYTES), 'image/bmp');
    assert.equal(detectImageMediaType(AVIF_BYTES), 'image/avif');
    assert.equal(detectImageMediaType(new TextEncoder().encode('<html>error</html>')), undefined);
  });
});

describe('fetchImage', () => {
  it('sniffs magic bytes even when server sends application/octet-stream', async () => {
    const result = await fetchImage('https://example.com/pic', {
      fetch: createMockFetch(
        new Response(PNG_BYTES, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        }),
      ),
    });
    assert.equal(result.mediaType, 'image/png');
    assert.deepEqual(result.data, PNG_BYTES);
  });

  it('normalizes fallback image/jpg content-type when magic bytes are unknown', async () => {
    const raw = new Uint8Array([1, 2, 3, 4]);
    const result = await fetchImage('https://example.com/pic', {
      fetch: createMockFetch(
        new Response(raw, {
          status: 200,
          headers: { 'content-type': 'image/jpg; charset=binary' },
        }),
      ),
    });
    assert.equal(result.mediaType, 'image/jpeg');
    assert.deepEqual(result.data, raw);
  });

  it('rejects non-image payloads, HTTP errors, invalid schemes, and oversized responses', async () => {
    await assert.rejects(() => fetchImage('file:///etc/passwd'), /只允许下载 HTTP 或 HTTPS 图片/);

    await assert.rejects(
      () =>
        fetchImage('https://example.com/404', {
          fetch: createMockFetch(new Response('not found', { status: 404 })),
        }),
      /HTTP 404/,
    );

    await assert.rejects(
      () =>
        fetchImage('https://example.com/html', {
          fetch: createMockFetch(
            new Response('<html>blocked</html>', {
              status: 200,
              headers: { 'content-type': 'text/html' },
            }),
          ),
        }),
      /不支持的图片格式/,
    );

    await assert.rejects(
      () =>
        fetchImage('https://example.com/large-header', {
          maxBytes: 4,
          fetch: createMockFetch(
            new Response(PNG_BYTES, {
              status: 200,
              headers: { 'content-type': 'image/png', 'content-length': String(PNG_BYTES.byteLength) },
            }),
          ),
        }),
      /超过 4 字节限制/,
    );

    await assert.rejects(
      () =>
        fetchImage('https://example.com/large-stream', {
          maxBytes: 4,
          fetch: createMockFetch(
            new Response(PNG_BYTES, {
              status: 200,
              headers: { 'content-type': 'image/png' },
            }),
          ),
        }),
      /超过 4 字节限制/,
    );
  });
});

describe('viewImageTool and appendPendingImages', () => {
  const thread: ThreadResources = {
    resources: {
      'img-1': { url: 'https://cdn.example.com/1.png' },
      'img-2': { url: 'https://cdn.example.com/2.jpg' },
    },
    files: {},
    forwards: {},
  };
  const execCtx = { toolCallId: 'call-1', messages: [], context: undefined };

  it('downloads images into pendingImages and returns plain text without toModelOutput', async () => {
    const pendingImages: PendingImage[] = [];
    const fetchedUrls: string[] = [];
    const tool = viewImageTool({
      thread,
      pendingImages,
      fetchImage: async (url) => {
        fetchedUrls.push(url);
        return url.includes('qlogo')
          ? { data: JPEG_BYTES, mediaType: 'image/jpeg' }
          : { data: PNG_BYTES, mediaType: 'image/png' };
      },
    });

    assert.equal('toModelOutput' in tool ? tool.toModelOutput : undefined, undefined);

    const r1 = await tool.execute?.({ imageId: 'img-1' }, execCtx);
    const r2 = await tool.execute?.({ imageId: 'avatar:10001' }, execCtx);

    assert.deepEqual(r1, { ok: true, result: '图片 img-1 已加载，请查看紧随其后的图片内容。' });
    assert.deepEqual(r2, { ok: true, result: '图片 avatar:10001 已加载，请查看紧随其后的图片内容。' });
    assert.deepEqual(fetchedUrls, ['https://cdn.example.com/1.png', 'https://q1.qlogo.cn/g?b=qq&nk=10001&s=640']);
    assert.equal(pendingImages.length, 2);
  });

  it('returns clean errors for missing ids, invalid avatars, and failed fetches without queueing', async () => {
    const pendingImages: PendingImage[] = [];
    const tool = viewImageTool({
      thread,
      pendingImages,
      fetchImage: async () => {
        throw new Error('network timeout');
      },
    });

    assert.deepEqual(await tool.execute?.({ imageId: 'missing' }, execCtx), {
      ok: false,
      error: '找不到 id 为 missing 的图片资源。',
    });
    assert.deepEqual(await tool.execute?.({ imageId: 'avatar:abc' }, execCtx), {
      ok: false,
      error: '无效的头像 id: avatar:abc',
    });
    assert.deepEqual(await tool.execute?.({ imageId: 'img-1' }, execCtx), {
      ok: false,
      error: '查看图片失败: network timeout',
    });
    assert.equal(pendingImages.length, 0);
  });

  it('appends batched user message, drains queue, and cooperates with cacheLatestStepMessage', () => {
    const pendingImages: PendingImage[] = [
      { imageId: 'img-1', data: PNG_BYTES, mediaType: 'image/png' },
      { imageId: 'img-2', data: JPEG_BYTES, mediaType: 'image/jpeg' },
    ];
    const baseMessages: ai.ModelMessage[] = [
      { role: 'user', content: '看看这两张图', providerOptions: cacheBreakpoint },
      { role: 'assistant', content: [{ type: 'text', text: '' }] },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'view_image',
            output: { type: 'text', value: 'ok' },
          },
        ],
      },
    ];

    const withImages = appendPendingImages(baseMessages, pendingImages);
    assert.equal(pendingImages.length, 0);
    assert.equal(withImages.length, 4);

    const injected = withImages[3];
    assert.equal(injected.role, 'user');
    assert.ok(Array.isArray(injected.content));
    assert.deepEqual(injected.content, [
      { type: 'text', text: '[图片 img-1]' },
      { type: 'file', mediaType: 'image/png', data: { type: 'data', data: PNG_BYTES } },
      { type: 'text', text: '[图片 img-2]' },
      { type: 'file', mediaType: 'image/jpeg', data: { type: 'data', data: JPEG_BYTES } },
    ]);

    const cached = cacheLatestStepMessage({ stepNumber: 1, messages: withImages });
    assert.ok(cached);
    assert.equal(cached.messages[0].providerOptions?.anthropic?.cacheControl, undefined);
    assert.deepEqual(cached.messages[3].providerOptions?.anthropic, cacheBreakpoint.anthropic);

    // Subsequent step with no new images is a no-op reference-wise.
    const nextStep = appendPendingImages(cached.messages, pendingImages);
    assert.equal(nextStep, cached.messages);
  });
});
