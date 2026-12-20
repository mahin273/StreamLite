import http from 'k6/http';
import { check } from 'k6';
import {
  loginAndSelectProfile,
  SEED_USERS,
  SEED_VIDEO_ID,
  STREAMING_BASE_URL,
} from './common.js';

const DURATION = __ENV.SCENARIO_DURATION || '15s';
const TARGET_RPS = Number(__ENV.PLAYBACK_RPS || 100);

export const options = {
  scenarios: {
    playback_constant_rate: {
      executor: 'constant-arrival-rate',
      rate: TARGET_RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 30,
      maxVUs: 120,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:POST /playback}': ['p(95)<150'],
  },
};

export function setup() {
  return {
    sessions: SEED_USERS.map((email) => loginAndSelectProfile(email)),
  };
}

export default function playbackLoad(data) {
  const acct = data.sessions[(__VU + __ITER) % data.sessions.length];
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${acct.token}`,
  };

  const startRes = http.post(
    `${STREAMING_BASE_URL}/playback`,
    JSON.stringify({ videoId: SEED_VIDEO_ID }),
    { headers, tags: { name: 'POST /playback' } },
  );

  const ok = check(startRes, {
    'playback status 201': (r) => r.status === 201,
    'has manifestUrl': (r) => Boolean(r.json('manifestUrl')),
  });

  if (ok) {
    const sessionId = startRes.json('sessionId');
    const stopRes = http.del(
      `${STREAMING_BASE_URL}/playback/${sessionId}`,
      null,
      { headers, tags: { name: 'DELETE /playback/:sessionId' } },
    );
    check(stopRes, {
      'release slot 204': (r) => r.status === 204,
    });
  }
}
