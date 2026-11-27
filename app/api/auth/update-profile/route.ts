import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getRequestSession } from '@/lib/auth-server'
import { checkPINWithLockout, type PinLockUser } from '@/lib/pin-lockout'

// Edit your own name / phone. Always the logged-in user (from the
// signed cookie) — a userId sent by the browser is ignored, so nobody
// can change another person's login phone number.
export async function POST(req: NextRequest) {
  const session = await getRequestSession(req)
  if (!session) {
    return NextResponse.json({ error: 'Session expired. Please log in again.' }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const currentPIN: string = String(body.currentPIN ?? '').trim()
  const name: string       = String(body.name       ?? '').trim()
  const phone: string      = String(body.phone      ?? '').trim()

  if (!currentPIN || !name || !phone) {
    return NextResponse.json({ error: 'All fields are required.' }, { status: 400 })
  }

  if (!/^\d+$/.test(phone) || phone.length < 10) {
    return NextResponse.json({ error: 'Enter a valid phone number.' }, { status: 400 })
  }

  const supabase = createClient()

  const { data: user, error } = await supabase
    .from('users')
    .select('id, phone, pin_hash, failed_pin_attempts, pin_locked_until')
    .eq('id', session.id)
    .single() as { data: (PinLockUser & { phone: string }) | null; error: unknown }

  if (error || !user) {
    return NextResponse.json({ error: 'User not found.' }, { status: 404 })
  }

  const check = await checkPINWithLockout(supabase, user, currentPIN, 'Current PIN is incorrect.')
  if (!check.ok) {
    return NextResponse.json({ error: check.error }, { status: check.status })
  }

  // Make sure no other user already has this phone number
  if (phone !== user.phone) {
    const { data: existing } = await supabase
      .from('users')
      .select('id')
      .eq('phone', phone)
      .neq('id', user.id)
      .maybeSingle()
    if (existing) {
      return NextResponse.json({ error: 'That phone number is already in use.' }, { status: 409 })
    }
  }

  const { error: updateError } = await supabase
    .from('users')
    .update({ name, phone })
    .eq('id', user.id)

  if (updateError) {
    return NextResponse.json({ error: 'Failed to save changes. Try again.' }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}
