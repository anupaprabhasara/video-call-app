// Random tokens and constant-time-safe lookups.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/** 256-bit secret: session tokens and invite tokens. */
export function newSecret(): string {
  return randomBytes(32).toString('base64url')
}

/** Short random identifier (room and participant IDs). Not a secret. */
export function newId(): string {
  return randomBytes(9).toString('base64url')
}

/**
 * Map key for a secret. Secrets are looked up by their SHA-256 digest, so the
 * lookup time reveals nothing useful about the secret itself.
 */
export function digest(value: string): string {
  return createHash('sha256').update(value).digest('base64url')
}

/** Constant-time string comparison (hashing first makes the lengths equal). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
}
