#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import argon2 from 'argon2';
import ffmpegPath from 'ffmpeg-static';
import Redis from 'ioredis';
import pg from 'pg';
import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

const execFileAsync = promisify(execFile);
const { Client } = pg;

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MEDIA_DIR = resolve(ROOT_DIR, 'sample-media');

const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || 'StreamLiteDemo!2026';

const USERS = [
  {
    id: '10000000-0000-4000-8000-000000000001',
    email: 'admin@streamlite.local',
    role: 'admin',
    profiles: [
      { id: '20000000-0000-4000-8000-000000000001', name: 'Admin', isKids: false, ageLimit: 18 },
    ],
  },
  {
    id: '10000000-0000-4000-8000-000000000002',
    email: 'creator@streamlite.local',
    role: 'creator',
    profiles: [
      { id: '20000000-0000-4000-8000-000000000002', name: 'Creator', isKids: false, ageLimit: 18 },
    ],
  },
  {
    id: '10000000-0000-4000-8000-000000000003',
    email: 'viewer@streamlite.local',
    role: 'viewer',
    profiles: [
      { id: '20000000-0000-4000-8000-000000000003', name: 'Main Viewer', isKids: false, ageLimit: 18 },
      { id: '20000000-0000-4000-8000-000000000004', name: 'Kids', isKids: true, ageLimit: 7 },
    ],
  },
  {
    id: '10000000-0000-4000-8000-000000000004',
    email: 'alex@streamlite.local',
    role: 'viewer',
    profiles: [
      { id: '20000000-0000-4000-8000-000000000005', name: 'Alex', isKids: false, ageLimit: 18 },
    ],
  },
  {
    id: '10000000-0000-4000-8000-000000000005',
    email: 'sam@streamlite.local',
    role: 'viewer',
    profiles: [
      { id: '20000000-0000-4000-8000-000000000006', name: 'Sam', isKids: false, ageLimit: 18 },
    ],
  },
];

const CREATOR_ID = USERS[1].id;
const VIEWER_MAIN_PROFILE_ID = USERS[2].profiles[0].id;
const ALEX_PROFILE_ID = USERS[3].profiles[0].id;
const SAM_PROFILE_ID = USERS[4].profiles[0].id;

const TITLES = [
  {
    id: '30000000-0000-4000-8000-000000000001',
    type: 'movie',
    name: 'Big Buck Bunny',
    slug: 'big-buck-bunny',
    synopsis: 'A giant gentle rabbit protects woodland creatures from three mischievous rodents.',
    releaseYear: 2008,
    ageRating: 0,
    genres: ['Animation', 'Comedy', 'Family'],
    cast: ['Bunny', 'Frank', 'Rinky', 'Gamera'],
    featured: true,
    clipKey: 'big-buck-bunny',
    videos: [
      { id: '40000000-0000-4000-8000-000000000001', name: 'Big Buck Bunny — Feature', episodeNumber: null, seasonId: null },
    ],
  },
  {
    id: '30000000-0000-4000-8000-000000000002',
    type: 'movie',
    name: 'Sintel',
    slug: 'sintel',
    synopsis: 'A lone wanderer crosses dangerous lands searching for her companion baby dragon Scales.',
    releaseYear: 2010,
    ageRating: 13,
    genres: ['Fantasy', 'Adventure', 'Animation'],
    cast: ['Halina Reijn', 'Thom Hoffman'],
    featured: false,
    clipKey: 'sintel',
    videos: [
      { id: '40000000-0000-4000-8000-000000000002', name: 'Sintel — Feature', episodeNumber: null, seasonId: null },
    ],
  },
  {
    id: '30000000-0000-4000-8000-000000000003',
    type: 'movie',
    name: 'Tears of Steel',
    slug: 'tears-of-steel',
    synopsis: 'In a ruined futuristic Amsterdam, warriors and scientists try to save humanity from robots.',
    releaseYear: 2012,
    ageRating: 16,
    genres: ['Sci-Fi', 'Action', 'Thriller'],
    cast: ['Derek de Lint', 'Sergio Hasselbaink'],
    featured: false,
    clipKey: 'tears-of-steel',
    videos: [
      { id: '40000000-0000-4000-8000-000000000003', name: 'Tears of Steel — Feature', episodeNumber: null, seasonId: null },
    ],
  },
  {
    id: '30000000-0000-4000-8000-000000000004',
    type: 'movie',
    name: 'Cosmos Laundromat',
    slug: 'cosmos-laundromat',
    synopsis: 'On a desolate island, a struggling sheep receives a magical second chance across worlds.',
    releaseYear: 2015,
    ageRating: 13,
    genres: ['Sci-Fi', 'Animation', 'Drama'],
    cast: ['Pierre Bokma', 'Reinout Scholten van Aschat'],
    featured: false,
    clipKey: 'big-buck-bunny',
    videos: [
      { id: '40000000-0000-4000-8000-000000000004', name: 'Cosmos Laundromat — First Cycle', episodeNumber: null, seasonId: null },
    ],
  },
  {
    id: '30000000-0000-4000-8000-000000000005',
    type: 'movie',
    name: 'Elephants Dream',
    slug: 'elephants-dream',
    synopsis: 'Two men explore a surreal giant mechanical world where reality responds to fear.',
    releaseYear: 2006,
    ageRating: 13,
    genres: ['Sci-Fi', 'Mystery', 'Animation'],
    cast: ['Tygo Gernandt', 'Cas Jansen'],
    featured: false,
    clipKey: 'tears-of-steel',
    videos: [
      { id: '40000000-0000-4000-8000-000000000005', name: 'Elephants Dream — Feature', episodeNumber: null, seasonId: null },
    ],
  },
  {
    id: '30000000-0000-4000-8000-000000000006',
    type: 'series',
    name: 'Open Movie Anthology',
    slug: 'open-movie-anthology',
    synopsis: 'Curated seasonal episodes showcasing Creative Commons animation and VFX milestones.',
    releaseYear: 2024,
    ageRating: 7,
    genres: ['Animation', 'Adventure', 'Documentary'],
    cast: ['Blender Studio Collective'],
    featured: false,
    clipKey: 'sintel',
    season: { id: '50000000-0000-4000-8000-000000000001', number: 1 },
    videos: [
      {
        id: '40000000-0000-4000-8000-000000000006',
        name: 'Pilot: Procedural Worlds',
        episodeNumber: 1,
        seasonId: '50000000-0000-4000-8000-000000000001',
      },
      {
        id: '40000000-0000-4000-8000-000000000007',
        name: 'Adaptive Bitrate Frontiers',
        episodeNumber: 2,
        seasonId: '50000000-0000-4000-8000-000000000001',
      },
    ],
  },
];

const RENDITION_SPEC = (videoId) => [
  { height: 720, width: 1280, bitrate: 2_800_000, playlistKey: `${videoId}/720p/index.m3u8` },
  { height: 480, width: 854, bitrate: 1_200_000, playlistKey: `${videoId}/480p/index.m3u8` },
];

async function ensureBucket(s3, bucket) {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

async function generateHlsPackage(clipPath, outDir) {
  const bin = typeof ffmpegPath === 'string' ? ffmpegPath : String(ffmpegPath);
  if (!bin || !existsSync(bin)) {
    throw new Error('ffmpeg-static binary missing');
  }

  await mkdir(join(outDir, '720p'), { recursive: true });
  await mkdir(join(outDir, '480p'), { recursive: true });

  await execFileAsync(bin, [
    '-y',
    '-loglevel',
    'error',
    '-i',
    clipPath,
    '-filter_complex',
    '[0:v]split=2[s0][s1];[s0]scale=-2:720[v0];[s1]scale=-2:480[v1]',
    '-map',
    '[v0]',
    '-map',
    '0:a:0',
    '-map',
    '[v1]',
    '-map',
    '0:a:0',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '48',
    '-keyint_min',
    '48',
    '-b:v:0',
    '2800k',
    '-b:v:1',
    '1200k',
    '-c:a',
    'aac',
    '-b:a:0',
    '128k',
    '-b:a:1',
    '96k',
    '-var_stream_map',
    'v:0,a:0,name:720p v:1,a:1,name:480p',
    '-hls_time',
    '2',
    '-hls_playlist_type',
    'vod',
    '-hls_segment_type',
    'fmp4',
    '-hls_fmp4_init_filename',
    'init.mp4',
    '-hls_segment_filename',
    join(outDir, '%v', 'seg_%03d.m4s'),
    '-master_pl_name',
    'master.m3u8',
    join(outDir, '%v', 'index.m3u8'),
  ]);
}

async function uploadDirectoryToS3(s3, bucket, localDir, keyPrefix) {
  const entries = await readdir(localDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(localDir, entry.name);
    const key = keyPrefix ? `${keyPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      await uploadDirectoryToS3(s3, bucket, fullPath, key);
    } else if (entry.name !== 'master.m3u8') {
      const body = await readFile(fullPath);
      const contentType = entry.name.endsWith('.m3u8')
        ? 'application/vnd.apple.mpegurl'
        : 'video/mp4';
      await s3.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }),
      );
    }
  }
  const masterPath = join(localDir, 'master.m3u8');
  if (existsSync(masterPath)) {
    const body = await readFile(masterPath);
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: `${keyPrefix}/master.m3u8`,
        Body: body,
        ContentType: 'application/vnd.apple.mpegurl',
      }),
    );
  }
}

async function main() {
  const authDbUrl = process.env.AUTH_DB_URL || 'postgres://auth:10273@localhost:5438/auth_db';
  const catalogDbUrl = process.env.CATALOG_DB_URL || 'postgres://catalog:10273@localhost:5433/catalog_db';
  const watchDbUrl = process.env.WATCH_DB_URL || 'postgres://watch:10273@localhost:5436/watch_db';
  const recoDbUrl = process.env.RECO_DB_URL || 'postgres://reco:10273@localhost:5437/reco_db';
  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
  const s3Endpoint = process.env.S3_PUBLIC_ENDPOINT || 'http://localhost:8333';

  const s3 = new S3Client({
    region: process.env.S3_REGION || 'us-east-1',
    endpoint: s3Endpoint,
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId: process.env.S3_KEY || 'streamlite_dev_key',
      secretAccessKey: process.env.S3_SECRET || 'streamlite_dev_secret',
    },
  });

  const mediaBucket = process.env.S3_MEDIA_BUCKET || 'media';
  const imagesBucket = process.env.S3_IMAGES_BUCKET || 'images';
  const rawBucket = process.env.S3_RAW_BUCKET || 'raw';
  await Promise.all([
    ensureBucket(s3, rawBucket),
    ensureBucket(s3, mediaBucket),
    ensureBucket(s3, imagesBucket),
  ]);

  const vttBytes = await readFile(join(MEDIA_DIR, 'subtitles-en.vtt'));
  const hlsPackages = new Map();
  const tmpWork = await mkdtemp(join(MEDIA_DIR, '.hls-tmp-'));

  try {
    for (const clipKey of ['big-buck-bunny', 'sintel', 'tears-of-steel']) {
      const hlsOut = join(tmpWork, clipKey);
      await generateHlsPackage(join(MEDIA_DIR, `${clipKey}.mp4`), hlsOut);
      const posterBytes = await readFile(join(MEDIA_DIR, `${clipKey}.jpg`));
      hlsPackages.set(clipKey, { hlsOut, posterBytes });
    }

    for (const title of TITLES) {
      const pkg = hlsPackages.get(title.clipKey);
      const posterKey = `titles/${title.id}/poster.jpg`;
      await s3.send(
        new PutObjectCommand({
          Bucket: imagesBucket,
          Key: posterKey,
          Body: pkg.posterBytes,
          ContentType: 'image/jpeg',
        }),
      );
      for (const video of title.videos) {
        await uploadDirectoryToS3(s3, mediaBucket, pkg.hlsOut, video.id);
        await s3.send(
          new PutObjectCommand({
            Bucket: mediaBucket,
            Key: `subtitles/${video.id}/en.vtt`,
            Body: vttBytes,
            ContentType: 'text/vtt',
          }),
        );
      }
    }
    console.log(`[seed] Uploaded HLS ladders, subtitles, and posters to SeaweedFS (${s3Endpoint})`);
  } finally {
    await rm(tmpWork, { recursive: true, force: true });
  }

  const passwordHash = await argon2.hash(DEMO_PASSWORD, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 2,
  });

  const authDb = new Client({ connectionString: authDbUrl });
  const catalogDb = new Client({ connectionString: catalogDbUrl });
  const watchDb = new Client({ connectionString: watchDbUrl });
  const recoDb = new Client({ connectionString: recoDbUrl });
  const redis = new Redis(redisUrl);

  await Promise.all([
    authDb.connect(),
    catalogDb.connect(),
    watchDb.connect(),
    recoDb.connect(),
  ]);

  try {
    // 1. Users & Profiles in auth_db + profile_owners in watch_db & reco_db
    for (const u of USERS) {
      await authDb.query(
        `INSERT INTO users (id, email, password_hash, role, status, email_verified_at)
         VALUES ($1, $2, $3, $4, 'active', NOW())
         ON CONFLICT (email) DO UPDATE SET
           role = EXCLUDED.role,
           status = 'active',
           email_verified_at = COALESCE(users.email_verified_at, NOW()),
           password_hash = EXCLUDED.password_hash`,
        [u.id, u.email, passwordHash, u.role],
      );
      const userRow = await authDb.query('SELECT id FROM users WHERE email = $1', [u.email]);
      const actualUserId = userRow.rows[0].id;

      for (const p of u.profiles) {
        await authDb.query(
          `INSERT INTO profiles (id, user_id, name, is_kids, age_limit)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_kids = EXCLUDED.is_kids, age_limit = EXCLUDED.age_limit`,
          [p.id, actualUserId, p.name, p.isKids, p.ageLimit],
        );
        await watchDb.query(
          `INSERT INTO profile_owners (profile_id, user_id)
           VALUES ($1, $2)
           ON CONFLICT (profile_id) DO UPDATE SET user_id = EXCLUDED.user_id, updated_at = NOW()`,
          [p.id, actualUserId],
        );
        await recoDb.query(
          `INSERT INTO profile_owners (profile_id, user_id)
           VALUES ($1, $2)
           ON CONFLICT (profile_id) DO UPDATE SET user_id = EXCLUDED.user_id, updated_at = NOW()`,
          [p.id, actualUserId],
        );
      }
    }

    const creatorRow = await authDb.query('SELECT id FROM users WHERE email = $1', [
      'creator@streamlite.local',
    ]);
    const creatorUserId = creatorRow.rows[0]?.id || CREATOR_ID;

    // 2. Titles, Seasons, Videos, Subtitle tracks in catalog_db + title_meta in reco_db
    for (const t of TITLES) {
      const posterKey = `titles/${t.id}/poster.jpg`;
      await catalogDb.query(
        `INSERT INTO titles (id, type, name, slug, synopsis, release_year, age_rating, genres, cast_names, poster_key, status, featured, created_by, published_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'published', $11, $12, NOW())
         ON CONFLICT (slug) DO UPDATE SET
           name = EXCLUDED.name,
           synopsis = EXCLUDED.synopsis,
           release_year = EXCLUDED.release_year,
           age_rating = EXCLUDED.age_rating,
           genres = EXCLUDED.genres,
           cast_names = EXCLUDED.cast_names,
           poster_key = EXCLUDED.poster_key,
           status = 'published',
           featured = EXCLUDED.featured,
           published_at = COALESCE(titles.published_at, NOW())`,
        [
          t.id,
          t.type,
          t.name,
          t.slug,
          t.synopsis,
          t.releaseYear,
          t.ageRating,
          t.genres,
          t.cast,
          posterKey,
          t.featured,
          creatorUserId,
        ],
      );

      await recoDb.query(
        `INSERT INTO title_meta (title_id, genres, age_rating, status, published_at)
         VALUES ($1, $2, $3, 'published', NOW())
         ON CONFLICT (title_id) DO UPDATE SET
           genres = EXCLUDED.genres,
           age_rating = EXCLUDED.age_rating,
           status = 'published',
           published_at = COALESCE(title_meta.published_at, NOW())`,
        [t.id, t.genres, t.ageRating],
      );

      if (t.season) {
        await catalogDb.query(
          `INSERT INTO seasons (id, title_id, number)
           VALUES ($1, $2, $3)
           ON CONFLICT (title_id, number) DO NOTHING`,
          [t.season.id, t.id, t.season.number],
        );
      }

      for (const v of t.videos) {
        await catalogDb.query(
          `INSERT INTO videos (id, title_id, season_id, episode_number, name, status, duration_sec, renditions, master_playlist_key, poster_key)
           VALUES ($1, $2, $3, $4, $5, 'ready', 6, $6::jsonb, $7, $8)
           ON CONFLICT (id) DO UPDATE SET
             status = 'ready',
             duration_sec = 6,
             renditions = EXCLUDED.renditions,
             master_playlist_key = EXCLUDED.master_playlist_key,
             poster_key = EXCLUDED.poster_key`,
          [
            v.id,
            t.id,
            v.seasonId,
            v.episodeNumber,
            v.name,
            JSON.stringify(RENDITION_SPEC(v.id)),
            `${v.id}/master.m3u8`,
            posterKey,
          ],
        );

        await catalogDb.query(
          `INSERT INTO subtitle_tracks (video_id, lang, label, object_key)
           VALUES ($1, 'en', 'English', $2)
           ON CONFLICT (video_id, lang) DO UPDATE SET object_key = EXCLUDED.object_key`,
          [v.id, `subtitles/${v.id}/en.vtt`],
        );
      }
    }

    // 3. Watch History, My List, Ratings for demo viewer + synthetic peers
    await watchDb.query(
      `INSERT INTO watch_progress (profile_id, video_id, title_id, position_sec, duration_sec, completed, last_watched_at)
       VALUES
         ($1, $2, $3, 4, 6, true, NOW() - INTERVAL '2 hours'),
         ($1, $4, $5, 3, 6, false, NOW() - INTERVAL '15 minutes')
       ON CONFLICT (profile_id, video_id) DO UPDATE SET
         position_sec = EXCLUDED.position_sec,
         completed = EXCLUDED.completed,
         last_watched_at = EXCLUDED.last_watched_at`,
      [
        VIEWER_MAIN_PROFILE_ID,
        TITLES[2].videos[0].id, // Tears of Steel completed
        TITLES[2].id,
        TITLES[5].videos[0].id, // Open Movie Anthology Ep 1 halfway
        TITLES[5].id,
      ],
    );

    await watchDb.query(
      `INSERT INTO my_list (profile_id, title_id)
       VALUES ($1, $2), ($1, $3)
       ON CONFLICT (profile_id, title_id) DO NOTHING`,
      [VIEWER_MAIN_PROFILE_ID, TITLES[0].id, TITLES[3].id],
    );

    await watchDb.query(
      `INSERT INTO ratings (profile_id, title_id, value)
       VALUES ($1, $2, 1), ($1, $3, 1)
       ON CONFLICT (profile_id, title_id) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [VIEWER_MAIN_PROFILE_ID, TITLES[2].id, TITLES[0].id],
    );

    // 4. Synthetic Interactions, Cosine Similarities & Profile Recs in reco_db
    const interactionRows = [
      [VIEWER_MAIN_PROFILE_ID, TITLES[2].id, 1.0, 1.0, 0.0, 2.0],
      [VIEWER_MAIN_PROFILE_ID, TITLES[0].id, 0.2, 1.0, 0.6, 1.8],
      [ALEX_PROFILE_ID, TITLES[2].id, 1.0, 1.0, 0.0, 2.0],
      [ALEX_PROFILE_ID, TITLES[3].id, 1.0, 0.0, 0.6, 1.6],
      [ALEX_PROFILE_ID, TITLES[4].id, 1.0, 0.0, 0.0, 1.0],
      [SAM_PROFILE_ID, TITLES[2].id, 1.0, 0.0, 0.0, 1.0],
      [SAM_PROFILE_ID, TITLES[3].id, 1.0, 1.0, 0.6, 2.6],
      [SAM_PROFILE_ID, TITLES[1].id, 1.0, 0.0, 0.0, 1.0],
    ];
    for (const row of interactionRows) {
      await recoDb.query(
        `INSERT INTO interactions (profile_id, title_id, watch_score, rating_score, list_score, score)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (profile_id, title_id) DO UPDATE SET
           watch_score = EXCLUDED.watch_score,
           rating_score = EXCLUDED.rating_score,
           list_score = EXCLUDED.list_score,
           score = EXCLUDED.score,
           updated_at = NOW()`,
        row,
      );
    }

    const similarities = [
      [TITLES[2].id, TITLES[3].id, 0.92],
      [TITLES[2].id, TITLES[4].id, 0.78],
      [TITLES[2].id, TITLES[1].id, 0.64],
      [TITLES[3].id, TITLES[2].id, 0.92],
      [TITLES[3].id, TITLES[4].id, 0.71],
      [TITLES[0].id, TITLES[5].id, 0.85],
    ];
    for (const [a, b, score] of similarities) {
      await recoDb.query(
        `INSERT INTO similar_titles (title_id, similar_id, score)
         VALUES ($1, $2, $3)
         ON CONFLICT (title_id, similar_id) DO UPDATE SET score = EXCLUDED.score, computed_at = NOW()`,
        [a, b, score],
      );
    }

    const recRows = [
      [VIEWER_MAIN_PROFILE_ID, TITLES[3].id, 0.92, TITLES[2].id],
      [VIEWER_MAIN_PROFILE_ID, TITLES[4].id, 0.78, TITLES[2].id],
      [VIEWER_MAIN_PROFILE_ID, TITLES[1].id, 0.64, TITLES[2].id],
    ];
    for (const [pid, tid, score, reasonId] of recRows) {
      await recoDb.query(
        `INSERT INTO profile_recs (profile_id, title_id, score, reason_title_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (profile_id, title_id) DO UPDATE SET
           score = EXCLUDED.score,
           reason_title_id = EXCLUDED.reason_title_id,
           generated_at = NOW()`,
        [pid, tid, score, reasonId],
      );
    }

    // 5. Daily stats + Redis Trending ZSETs
    const trendingScores = [
      [TITLES[0].id, TITLES[0].genres, 120, 40],
      [TITLES[2].id, TITLES[2].genres, 95, 32],
      [TITLES[3].id, TITLES[3].genres, 80, 28],
      [TITLES[1].id, TITLES[1].genres, 70, 20],
      [TITLES[5].id, TITLES[5].genres, 60, 15],
      [TITLES[4].id, TITLES[4].genres, 45, 12],
    ];

    const multi = redis.multi();
    for (const [tid, genres, plays, completions] of trendingScores) {
      await recoDb.query(
        `INSERT INTO title_daily_stats (title_id, day, plays, completions)
         VALUES ($1, CURRENT_DATE, $2, $3)
         ON CONFLICT (title_id, day) DO UPDATE SET plays = EXCLUDED.plays, completions = EXCLUDED.completions`,
        [tid, plays, completions],
      );
      const score = plays + completions * 2;
      multi.zadd('trending:global', score, tid);
      for (const g of genres) {
        multi.zadd(`trending:genre:${g.toLowerCase()}`, score, tid);
      }
    }
    await multi.exec();

    console.log('[seed] Seeded auth_db, catalog_db, watch_db, reco_db, Redis trending, and SeaweedFS S3.');
    console.log(`[seed] Demo accounts (password: ${DEMO_PASSWORD}):`);
    console.log('       - admin@streamlite.local (role: admin)');
    console.log('       - creator@streamlite.local (role: creator)');
    console.log('       - viewer@streamlite.local (role: viewer, Main Viewer 18+ & Kids 7+)');
  } finally {
    await Promise.all([
      authDb.end(),
      catalogDb.end(),
      watchDb.end(),
      recoDb.end(),
      redis.quit(),
    ]);
  }
}

main().catch((err) => {
  console.error('[seed] Failed:', err);
  process.exit(1);
});
