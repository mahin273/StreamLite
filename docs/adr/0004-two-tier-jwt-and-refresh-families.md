# ADR 0004: Two-Tier Ed25519 JWTs, Rotating Refresh Families & Two-Part Token Verification

## Context
Browser XSS steals `localStorage` tokens, single long-lived cookies leak parental-control context across profiles, and naive refresh endpoints allow attackers replaying stolen refresh tokens to race legitimate users.

## Decision
- Store access JWTs in browser JS memory only, backed by single-flight silent refresh via `SameSite=Strict; HttpOnly` `refreshToken` cookies scoped strictly to `Path=/api/v1/auth`.
- Sign short-lived Ed25519 access tokens exposed via `/.well-known/jwks.json` for local zero-RPC verification across downstream services (`@streamlite/authn`).
- Separate Account JWTs from Profile JWTs (carrying cryptographically signed `pid` + `age` claims, failing closed on missing `age`).
- Hash rotating refresh tokens (`SHA-256` -> `bytea`) and revoke the entire `family_id` immediately if an already-revoked token is replayed.

## Consequences
- Replay of any historical stolen refresh token instantly invalidates both attacker and victim sessions.
- Downstream services verify identity, roles, email verification, and parental age limits locally without calling `auth-svc` per request.
