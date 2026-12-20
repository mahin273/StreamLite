import http from 'k6/http';
import { check } from 'k6';
import { API_BASE_URL, SEED_PASSWORD, SEED_USERS } from './common.js';

const DURATION = __ENV.SCENARIO_DURATION || '15s';
const TARGET_RPS = Number(__ENV.LOGIN_RPS || 20);

export const options = {
  scenarios: {
    login_constant_rate: {
      executor: 'constant-arrival-rate',
      rate: TARGET_RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 20,
      maxVUs: 80,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<400'],
  },
};

export default function loginLoad() {
  const email = SEED_USERS[(__VU + __ITER) % SEED_USERS.length];
  const res = http.post(
    `${API_BASE_URL}/auth/login`,
    JSON.stringify({ email, password: SEED_PASSWORD }),
    {
      headers: { 'Content-Type': 'application/json' },
      tags: { name: 'POST /auth/login' },
    },
  );

  check(res, {
    'login status 200': (r) => r.status === 200,
    'has accessToken': (r) => Boolean(r.json('accessToken')),
  });
}
