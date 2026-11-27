import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getRequestSession } from '@/lib/auth-server'

// Staff taps "Check in" → creates a pending request for the manager.
// The staff member is ALWAYS the logged-in person (from the signed
// cookie). Any staffId the browser sends is ignored, so nobody can
// send a check-in on behalf of a colleague who isn't at the salon.
export async function POST(req: NextRequest) {
  const session = await getRequestSession(req)
  if (!session) {
    return NextResponse.json({ error: 'Session expired. Please log in again.' }, { status: 401 })
  }
  if (session.role !== 'staff') {
    return NextResponse.json({ error: 'Only staff can check in.' }, { status: 403 })
  }

  const staffId  = session.id
  const supabase = createClient()

  // Re-check the account: a deactivated staff member may still hold
  // an old login cookie for a few hours.
  const { data: me } = await supabase
    .from('users')
    .select('role, is_active')
    .eq('id', staffId)
    .maybeSingle() as { data: { role: string; is_active: boolean } | null }

  if (!me || me.role !== 'staff' || !me.is_active) {
    return NextResponse.json({ error: 'This account cannot check in. See the manager.' }, { status: 403 })
  }
  const today    = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' })

  // If attendance already confirmed today, reject
  const { data: existing } = await supabase
    .from('attendance')
    .select('id')
    .eq('staff_id', staffId)
    .eq('date', today)
    .maybeSingle()

  if (existing) {
    return NextResponse.json({ error: 'Already checked in today.' }, { status: 409 })
  }

  // Upsert request — if they tap again it just refreshes requested_at
  const { error } = await supabase
    .from('checkin_requests')
    .upsert(
      { staff_id: staffId, date: today, requested_at: new Date().toISOString(), status: 'pending' },
      { onConflict: 'staff_id,date' }
    )

  if (error) return NextResponse.json({ error: 'Could not send check-in. Try again.' }, { status: 500 })
  return NextResponse.json({ success: true })
}
