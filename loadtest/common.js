import http from 'k6/http';
import { check } from 'k6';

export const API_BASE_URL = (__ENV.API_BASE_URL || 'http://localhost:8080/api/v1').replace(/\/+$/, '');
export const STREAMING_BASE_URL = (__ENV.STREAMING_BASE_URL || 'http://localhost:3004').replace(/\/+$/, '');
export const WATCH_BASE_URL = (__ENV.WATCH_BASE_URL || 'http://localhost:3005').replace(/\/+$/, '');
export const MEDIA_BASE_URL = (__ENV.MEDIA_BASE_URL || 'http://localhost:8090').replace(/\/+$/, '');

export const SEED_PASSWORD = __ENV.SEED_DEMO_PASSWORD || 'StreamLiteDemo!2026';
export const SEED_TITLE_ID = __ENV.SEED_TITLE_ID || '30000000-0000-4000-8000-000000000001';
export const SEED_VIDEO_ID = __ENV.SEED_VIDEO_ID || '40000000-0000-4000-8000-000000000001';

export const SEED_USERS = [
  'viewer@streamlite.local',
  'alex@streamlite.local',
  'sam@streamlite.local',
  'creator@streamlite.local',
  'admin@streamlite.local',
];

export function loginAndSelectProfile(email, password = SEED_PASSWORD) {
  const loginRes = http.post(
    `${API_BASE_URL}/auth/login`,
    JSON.stringify({ email, password }),
    { headers: { 'Content-Type': 'application/json' }, tags: { name: 'auth_login' } },
  );

  check(loginRes, {
    'setup login status is 200': (r) => r.status === 200,
  });
  if (loginRes.status !== 200) {
    throw new Error(`Setup login failed for ${email}: HTTP ${loginRes.status} ${loginRes.body}`);
  }

  const loginJson = loginRes.json();
  const accountToken = loginJson.accessToken;

  const profRes = http.get(`${API_BASE_URL}/profiles`, {
    headers: { Authorization: `Bearer ${accountToken}` },
    tags: { name: 'auth_profiles' },
  });
  if (profRes.status !== 200) {
    throw new Error(`Setup listProfiles failed: HTTP ${profRes.status} ${profRes.body}`);
  }

  const profiles = profRes.json();
  if (!Array.isArray(profiles) || profiles.length === 0) {
    throw new Error(`No profiles available for ${email}`);
  }

  const selectedProfileId = profiles[0].id;
  const exchangeRes = http.post(
    `${API_BASE_URL}/auth/profile-token`,
    JSON.stringify({ profileId: selectedProfileId }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accountToken}`,
      },
      tags: { name: 'auth_profile_token' },
    },
  );
  if (exchangeRes.status !== 200) {
    throw new Error(`Setup profile-token failed: HTTP ${exchangeRes.status} ${exchangeRes.body}`);
  }

  return {
    email,
    profileId: selectedProfileId,
    token: exchangeRes.json().accessToken,
  };
}
