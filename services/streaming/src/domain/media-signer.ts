import { createHash } from 'node:crypto';

export interface SignedMediaUrl {
  url: string;
  exp: number;
  sig: string;
  expiresAt: string;
}

/**
 * Generates an expiring MD5 `secure_link` URL compatible with media-edge Nginx:
 * `sig = base64url(md5("${exp} ${videoId} ${mediaSecret}"))`
 * `url = "${mediaBaseUrl}/media/${exp}/${sig}/${videoId}/master.m3u8"`
 */
export function signMediaUrl(
  videoId: string,
  mediaBaseUrl: string,
  mediaSecret: string,
  ttlSec = 6 * 3600,
  nowUnixSec = Math.floor(Date.now() / 1000),
): SignedMediaUrl {
  const exp = nowUnixSec + ttlSec;
  const payload = `${exp} ${videoId} ${mediaSecret}`;
  const sig = createHash('md5').update(payload).digest('base64url');
  const normalizedBaseUrl = mediaBaseUrl.replace(/\/+$/, '');
  const url = `${normalizedBaseUrl}/media/${exp}/${sig}/${videoId}/master.m3u8`;

  return {
    url,
    exp,
    sig,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}
