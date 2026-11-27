import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { verifySessionToken, SESSION_COOKIE } from '@/lib/auth-server'
import { logAudit, naira } from '@/lib/audit'

// PATCH /api/manager/penalties/[id]
// Body: { action: 'reverse' | 'restore' }
//   reverse — soft-deletes the penalty so it stops counting against
//             payouts. Audit trail preserved.
//   restore — undo a reverse (re-marks the penalty as active).
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id }  = await params
  const token   = req.cookies.get(SESSION_COOKIE.name)?.value
  const session = token ? await verifySessionToken(token) : null
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { action } = await req.json() as { action?: string }
  if (action !== 'reverse' && action !== 'restore') {
    return NextResponse.json({ error: 'Invalid action.' }, { status: 400 })
  }

  const supabase = createClient()

  const { data: pen } = await supabase
    .from('manual_penalties')
    .select('staff_id, amount_ngn, reason, status')
    .eq('id', id)
    .maybeSingle() as { data: { staff_id: string; amount_ngn: number; reason: string; status: string } | null }
  if (!pen) return NextResponse.json({ error: 'Penalty not found.' }, { status: 404 })

  const update: Record<string, unknown> = {
    status:      action === 'reverse' ? 'reversed' : 'active',
    reversed_at: action === 'reverse' ? new Date().toISOString() : null,
    reversed_by: action === 'reverse' ? session.id : null,
  }

  const { error } = await supabase
    .from('manual_penalties')
    .update(update)
    .eq('id', id)

  if (error) return NextResponse.json({ error: 'Failed to update penalty.' }, { status: 500 })

  await logAudit(supabase, session, {
    action:  action === 'reverse' ? 'penalty.reverse' : 'penalty.restore',
    staffId: pen.staff_id,
    summary: `${action === 'reverse' ? 'Cancelled' : 'Restored'} a ${naira(pen.amount_ngn)} penalty: "${pen.reason}"`,
    details: { penaltyId: id, amount_ngn: pen.amount_ngn, reason: pen.reason, previous_status: pen.status },
    flagged: action === 'reverse',
  })
  return NextResponse.json({ success: true })
}
