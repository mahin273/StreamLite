import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend } from 'k6/metrics';
import { API_BASE_URL, loginAndSelectProfile, SEED_USERS, SEED_VIDEO_ID } from './common.js';

const DURATION = __ENV.SCENARIO_DURATION || '15s';
const TARGET_RPS = Number(__ENV.SEGMENTS_RPS || 120);

const cacheHitRate = new Rate('nginx_cache_hit_rate');
const segmentHitDuration = new Trend('cached_segment_duration_ms', true);

export const options = {
  scenarios: {
    segments_constant_rate: {
      executor: 'constant-arrival-rate',
      rate: TARGET_RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 24,
      maxVUs: 80,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    nginx_cache_hit_rate: ['rate>=0.95'],
    cached_segment_duration_ms: ['p(95)<50'],
  },
};

function resolveRelativeUrl(baseUrl, rel) {
  if (rel.startsWith('http://') || rel.startsWith('https://')) {
    return rel;
  }
  const idx = baseUrl.lastIndexOf('/');
  return `${baseUrl.slice(0, idx + 1)}${rel}`;
}

export function setup() {
  const acct = loginAndSelectProfile(SEED_USERS[0]);
  const res = http.post(
    `${API_BASE_URL}/playback`,
    JSON.stringify({ videoId: SEED_VIDEO_ID }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${acct.token}`,
      },
    },
  );
  if (res.status !== 201) {
    throw new Error(`Failed to authorize playback in segments setup: HTTP ${res.status} ${res.body}`);
  }
  const sessionId = res.json('sessionId');
  const masterUrl = res.json('manifestUrl');

  // Immediately free the stream slot; media-edge serves signed manifest/segments cleanly within TTL.
  http.del(`${API_BASE_URL}/playback/${sessionId}`, null, {
    headers: { Authorization: `Bearer ${acct.token}` },
  });

  const masterRes = http.get(masterUrl);
  const variantLine = masterRes.body
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#') && l.endsWith('.m3u8'));
  const variantUrl = variantLine
    ? resolveRelativeUrl(masterUrl, variantLine)
    : masterUrl.replace('master.m3u8', '720p/index.m3u8');

  const varRes = http.get(variantUrl);
  const initMatch = varRes.body.match(/#EXT-X-MAP:URI="([^"]+)"/);
  const segLines = varRes.body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const assetUrls = [masterUrl, variantUrl];
  if (initMatch?.[1]) {
    assetUrls.push(resolveRelativeUrl(variantUrl, initMatch[1]));
  }
  for (const s of segLines.slice(0, 3)) {
    assetUrls.push(resolveRelativeUrl(variantUrl, s));
  }

  // Warm Nginx proxy disk cache twice so steady-state hit measurement is clean
  for (const u of assetUrls) {
    http.get(u);
  }
  for (const u of assetUrls) {
    http.get(u);
  }

  return { assetUrls };
}

export default function segmentLoad(data) {
  const url = data.assetUrls[(__VU + __ITER) % data.assetUrls.length];
  const res = http.get(url, { tags: { name: 'GET media-edge HLS' } });
  const xCache = String(res.headers['X-Cache'] || res.headers['x-cache'] || '').toUpperCase();
  const isHit = xCache === 'HIT';
  cacheHitRate.add(isHit);
  if (isHit) {
    segmentHitDuration.add(res.timings.duration);
  }

  check(res, {
    'edge status 200': (r) => r.status === 200,
    'edge X-Cache HIT': () => isHit,
  });
}
