import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { hashPIN } from '@/lib/auth'
import { getRequestSession } from '@/lib/auth-server'
import { checkPINWithLockout, type PinLockUser } from '@/lib/pin-lockout'

// Self-service PIN change. The account being changed is ALWAYS the
// logged-in user (from the signed cookie) — any userId the browser
// sends is ignored, so nobody can test PINs against someone else's
// account. Wrong current PINs count towards the same lock as login.
export async function POST(req: NextRequest) {
  const session = await getRequestSession(req)
  if (!session) {
    return NextResponse.json({ error: 'Session expired. Please log in again.' }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const currentPIN: string = String(body.currentPIN ?? '').trim()
  const newPIN: string     = String(body.newPIN     ?? '').trim()

  if (!currentPIN || !newPIN) {
    return NextResponse.json({ error: 'All fields are required.' }, { status: 400 })
  }

  if (!/^\d{4}$/.test(newPIN)) {
    return NextResponse.json({ error: 'New PIN must be exactly 4 digits.' }, { status: 400 })
  }

  if (currentPIN === newPIN) {
    return NextResponse.json(
      { error: 'New PIN must be different from your current PIN.' },
      { status: 400 }
    )
  }

  const supabase = createClient()

  const { data: user, error } = await supabase
    .from('users')
    .select('id, pin_hash, failed_pin_attempts, pin_locked_until, is_active')
    .eq('id', session.id)
    .single() as { data: (PinLockUser & { is_active: boolean }) | null; error: unknown }

  if (error || !user) {
    return NextResponse.json({ error: 'User not found.' }, { status: 404 })
  }
  if (!user.is_active) {
    return NextResponse.json({ error: 'This account has been deactivated. See the manager.' }, { status: 403 })
  }

  const check = await checkPINWithLockout(supabase, user, currentPIN, 'Current PIN is incorrect.')
  if (!check.ok) {
    return NextResponse.json({ error: check.error }, { status: check.status })
  }

  const newHash = await hashPIN(newPIN)

  const { error: updateError } = await supabase
    .from('users')
    .update({ pin_hash: newHash, must_change_pin: false })
    .eq('id', user.id)

  if (updateError) {
    return NextResponse.json({ error: 'Failed to save new PIN. Try again.' }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}
