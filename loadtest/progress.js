import http from 'k6/http';
import { check } from 'k6';
import {
  loginAndSelectProfile,
  SEED_TITLE_ID,
  SEED_USERS,
  SEED_VIDEO_ID,
  WATCH_BASE_URL,
} from './common.js';

const DURATION = __ENV.SCENARIO_DURATION || '15s';
const TARGET_RPS = Number(__ENV.PROGRESS_RPS || 500);

export const options = {
  scenarios: {
    progress_constant_rate: {
      executor: 'constant-arrival-rate',
      rate: TARGET_RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 60,
      maxVUs: 250,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<30'],
  },
};

export function setup() {
  return {
    sessions: SEED_USERS.map((email) => loginAndSelectProfile(email)),
  };
}

export default function progressLoad(data) {
  const acct = data.sessions[(__VU + __ITER) % data.sessions.length];
  const positionSec = (__ITER % 5) + 1;

  // Targets watch-history direct (:3005) to benchmark Redis write-behind path at 500 rps
  // without tripping Traefik's 100 rps global API rate-limit middleware.
  const res = http.put(
    `${WATCH_BASE_URL}/progress`,
    JSON.stringify({
      titleId: SEED_TITLE_ID,
      videoId: SEED_VIDEO_ID,
      positionSec,
      durationSec: 6,
      state: 'playing',
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${acct.token}`,
      },
      tags: { name: 'PUT /progress' },
    },
  );

  check(res, {
    'progress status 200': (r) => r.status === 200,
    'buffered in redis': (r) => r.json('persistedMode') === 'redis_buffered',
  });
}
