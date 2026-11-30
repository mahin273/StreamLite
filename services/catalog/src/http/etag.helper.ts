import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

export function computeEtag(payload: unknown): string {
  const hash = createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('base64url')
    .slice(0, 24);
  return `"${hash}"`;
}

/**
 * Sets private Cache-Control and ETag headers.
 * Returns true if client's If-None-Match matches (caller can return 304 without body).
 */
export function applyCatalogCacheHeaders(
  req: FastifyRequest,
  res: FastifyReply,
  payload: unknown,
): boolean {
  const etag = computeEtag(payload);
  res.header('ETag', etag);
  res.header('Cache-Control', 'private, max-age=30');

  const ifNoneMatch = req.headers['if-none-match'];
  if (typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').map((s) => s.trim()).includes(etag)) {
    return true;
  }

  return false;
}
