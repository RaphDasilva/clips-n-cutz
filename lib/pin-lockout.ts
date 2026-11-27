import type { SupabaseClient } from '@supabase/supabase-js'
import { verifyPIN } from '@/lib/auth'
import { logAudit } from '@/lib/audit'

// Shared PIN check with brute-force lockout.
// Used by login, change-pin and update-profile so every place a PIN
// is typed counts towards the same 5-tries-then-15-minutes lock.
//
// Why "claim the attempt first": if we checked the PIN and only then
// bumped the wrong-attempt counter, someone could fire hundreds of
// guesses at the same instant and they would all be checked before
// the counter moved. Instead each guess must first move the counter
// from the exact value it read (one database write that only one
// request can win). Losers are told to retry, so at most 5 guesses
// ever get checked before the lock kicks in.

export const MAX_FAILED_ATTEMPTS = 5
export const LOCKOUT_MINUTES     = 15

export interface PinLockUser {
  id:                  string
  pin_hash:            string
  failed_pin_attempts: number | null
  pin_locked_until:    string | null
}

export type PinCheckResult =
  | { ok: true }
  | { ok: false; status: number; error: string }

function minutesLeft(until: string): number {
  return Math.max(1, Math.ceil((new Date(until).getTime() - Date.now()) / 60_000))
}

function lockedMessage(until: string): string {
  const m = minutesLeft(until)
  return `Too many wrong attempts. Try again in ${m} minute${m === 1 ? '' : 's'}.`
}

export async function checkPINWithLockout(
  supabase: SupabaseClient,
  user:     PinLockUser,
  pin:      string,
  wrongPinLabel = 'Incorrect PIN.',
): Promise<PinCheckResult> {
  const now      = Date.now()
  const attempts = user.failed_pin_attempts ?? 0
  const lockedAt = user.pin_locked_until

  // Still locked
  if (lockedAt && new Date(lockedAt).getTime() > now) {
    return { ok: false, status: 423, error: lockedMessage(lockedAt) }
  }

  // A previous lock has expired → start counting from zero again
  const lockExpired = Boolean(lockedAt)
  const base        = lockExpired ? 0 : attempts

  // Counter already full but no lock written yet (another request is mid-way)
  if (base >= MAX_FAILED_ATTEMPTS) {
    return { ok: false, status: 423, error: `Too many wrong attempts. Try again in ${LOCKOUT_MINUTES} minutes.` }
  }

  // ── Claim this attempt ──────────────────────────────────────
  // If this is the 5th try, write the lock now. A correct PIN clears it below.
  const next      = base + 1
  const lockUntil = next >= MAX_FAILED_ATTEMPTS
    ? new Date(now + LOCKOUT_MINUTES * 60_000).toISOString()
    : null

  const { data: claimed } = await supabase
    .from('users')
    .update({ failed_pin_attempts: next, pin_locked_until: lockUntil })
    .eq('id', user.id)
    .eq('failed_pin_attempts', attempts) // only wins if nobody else moved it
    .select('id')

  if (!claimed || claimed.length === 0) {
    return { ok: false, status: 429, error: 'Please wait a moment and try again.' }
  }

  // ── Check the PIN ───────────────────────────────────────────
  const matches = await verifyPIN(pin, user.pin_hash)

  if (matches) {
    await supabase
      .from('users')
      .update({ failed_pin_attempts: 0, pin_locked_until: null })
      .eq('id', user.id)
    return { ok: true }
  }

  if (lockUntil) {
    // Someone may be guessing this PIN — tell the owner.
    await logAudit(supabase, null, {
      action:  'security.lockout',
      staffId: user.id,
      summary: `Account locked for ${LOCKOUT_MINUTES} minutes after ${MAX_FAILED_ATTEMPTS} wrong PINs`,
      flagged: true,
    })
    return { ok: false, status: 423, error: `Too many wrong attempts. Account locked for ${LOCKOUT_MINUTES} minutes.` }
  }

  const left = MAX_FAILED_ATTEMPTS - next
  return {
    ok:     false,
    status: 401,
    error:  `${wrongPinLabel} ${left} attempt${left === 1 ? '' : 's'} left.`,
  }
}
