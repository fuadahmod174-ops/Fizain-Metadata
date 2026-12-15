/**
 * Cloudflare Worker for Fizain Metadata Temporary R2 Storage
 * Bucket: fizainmetadata
 * Required R2 Bucket Binding in Cloudflare Dashboard / wrangler.toml:
 *   Variable name: BUCKET
 *   R2 bucket: fizainmetadata
 * Optional Environment Variable (Secret):
 *   AUTH_TOKEN = "<your optional secret token>"
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Fizain-Token, X-File-Name',
  'Access-Control-Expose-Headers': 'ETag, Content-Length, Content-Type',
  'Access-Control-Max-Age': '86400',
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS,
    },
  });
}

function sanitizeSegment(raw) {
  return String(raw || '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '_')
    .slice(0, 120);
}

function checkAuth(request, env) {
  const expected = env.AUTH_TOKEN ? String(env.AUTH_TOKEN).trim() : '';
  if (!expected) return true;
  const provided = request.headers.get('X-Fizain-Token') || '';
  return provided === expected;
}

async function deletePrefix(bucket, prefix) {
  let deletedCount = 0;
  let cursor;

  do {
    const listed = await bucket.list({
      prefix,
      cursor,
      limit: 1000,
    });

    if (listed.objects && listed.objects.length > 0) {
      const keys = listed.objects.map((obj) => obj.key);
      await bucket.delete(keys);
      deletedCount += keys.length;
    }

    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return deletedCount;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (!env.BUCKET) {
      return jsonResponse(
        { error: 'R2 bucket binding "BUCKET" is missing. Bind fizainmetadata to BUCKET in Worker settings.' },
        500
      );
    }

    if (!checkAuth(request, env)) {
      return jsonResponse({ error: 'Unauthorized: invalid X-Fizain-Token' }, 401);
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      // 1. Health & permission check
      if (request.method === 'GET' && path === '/health') {
        return jsonResponse({
          ok: true,
          bucket: 'fizainmetadata',
          supportsMultipart: true,
        });
      }

      // 2. Direct streaming PUT upload (files <= 95 MB)
      if ((request.method === 'PUT' || request.method === 'POST') && path === '/upload') {
        const session = sanitizeSegment(url.searchParams.get('session'));
        const fileId = sanitizeSegment(url.searchParams.get('id') || url.searchParams.get('file'));
        const originalName = request.headers.get('X-File-Name') || url.searchParams.get('name') || fileId;

        if (!session || !fileId) {
          return jsonResponse({ error: 'Missing session or file id' }, 400);
        }

        const key = `temp/${session}/${fileId}`;
        const contentType = request.headers.get('Content-Type') || 'application/octet-stream';

        const object = await env.BUCKET.put(key, request.body, {
          httpMetadata: { contentType },
          customMetadata: {
            session,
            originalName: String(originalName).slice(0, 240),
            createdAt: String(Date.now()),
          },
        });

        return jsonResponse({
          ok: true,
          key,
          etag: object?.etag || '',
          size: object?.size || 0,
        });
      }

      // 3. Multipart upload for large 4K videos / oversized files (> 75 MB)
      if (request.method === 'POST' && path === '/multipart/create') {
        const body = await request.json();
        const session = sanitizeSegment(body.session);
        const fileId = sanitizeSegment(body.id);
        const contentType = body.contentType || 'application/octet-stream';

        if (!session || !fileId) {
          return jsonResponse({ error: 'Missing session or id' }, 400);
        }

        const key = `temp/${session}/${fileId}`;
        const mpu = await env.BUCKET.createMultipartUpload(key, {
          httpMetadata: { contentType },
          customMetadata: {
            session,
            originalName: String(body.name || fileId).slice(0, 240),
            createdAt: String(Date.now()),
          },
        });

        return jsonResponse({
          ok: true,
          key: mpu.key,
          uploadId: mpu.uploadId,
        });
      }

      if (request.method === 'PUT' && path === '/multipart/part') {
        const key = url.searchParams.get('key') || '';
        const uploadId = url.searchParams.get('uploadId') || '';
        const partNumber = Number(url.searchParams.get('partNumber') || '0');

        if (!key.startsWith('temp/') || !uploadId || !Number.isInteger(partNumber) || partNumber < 1) {
          return jsonResponse({ error: 'Invalid multipart parameters' }, 400);
        }

        const mpu = env.BUCKET.resumeMultipartUpload(key, uploadId);
        const uploadedPart = await mpu.uploadPart(partNumber, request.body);

        return jsonResponse({
          ok: true,
          partNumber: uploadedPart.partNumber,
          etag: uploadedPart.etag,
        });
      }

      if (request.method === 'POST' && path === '/multipart/complete') {
        const body = await request.json();
        const key = String(body.key || '');
        const uploadId = String(body.uploadId || '');
        const parts = Array.isArray(body.parts) ? body.parts : [];

        if (!key.startsWith('temp/') || !uploadId || parts.length === 0) {
          return jsonResponse({ error: 'Invalid multipart complete payload' }, 400);
        }

        const mpu = env.BUCKET.resumeMultipartUpload(key, uploadId);
        const object = await mpu.complete(parts);

        return jsonResponse({
          ok: true,
          key,
          etag: object?.etag || '',
          size: object?.size || 0,
        });
      }

      // 4. Stream temporary file back to browser for embedding/packaging
      if (request.method === 'GET' && path === '/file') {
        const key = url.searchParams.get('key') || '';
        if (!key.startsWith('temp/')) {
          return jsonResponse({ error: 'Invalid temp key' }, 400);
        }

        const object = await env.BUCKET.get(key);
        if (!object) {
          return jsonResponse({ error: 'File not found in temporary storage' }, 404);
        }

        const headers = new Headers(CORS_HEADERS);
        object.writeHttpMetadata(headers);
        headers.set('Content-Length', String(object.size));
        return new Response(object.body, { status: 200, headers });
      }

      // 5. Delete temporary session folder (supports thousands of objects via pagination)
      if ((request.method === 'POST' || request.method === 'DELETE') && (path === '/cleanup' || path === '/session')) {
        let session = sanitizeSegment(url.searchParams.get('session'));
        if (!session && request.method === 'POST') {
          const body = await request.json().catch(() => ({}));
          session = sanitizeSegment(body.sessionId || body.session);
        }

        if (!session) {
          return jsonResponse({ error: 'Missing sessionId for cleanup' }, 400);
        }

        const deleted = await deletePrefix(env.BUCKET, `temp/${session}/`);
        return jsonResponse({
          ok: true,
          session,
          deletedFiles: deleted,
        });
      }

      return jsonResponse({ error: 'Not found' }, 404);
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  },

  // Optional scheduled cron trigger: removes orphaned temp/ folders older than 24 hours
  async scheduled(_event, env) {
    if (!env.BUCKET) return;
    const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
    let cursor;
    do {
      const listed = await env.BUCKET.list({ prefix: 'temp/', cursor, limit: 1000 });
      const expiredKeys = (listed.objects || [])
        .filter((obj) => obj.uploaded && obj.uploaded.getTime() < cutoffMs)
        .map((obj) => obj.key);
      if (expiredKeys.length > 0) {
        await env.BUCKET.delete(expiredKeys);
      }
      cursor = listed.truncated ? listed.cursor : undefined;
    } while (cursor);
  },
};
