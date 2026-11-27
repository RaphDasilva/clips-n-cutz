import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { verifySessionToken, SESSION_COOKIE } from '@/lib/auth-server'
import { isLocalRequest, DEMO_STAFF_PREFIX } from '@/lib/env'
import { logAudit, naira } from '@/lib/audit'

interface PenaltyRow {
  id:          string
  staff_id:    string
  amount_ngn:  number
  reason:      string
  given_at:    string
  given_by:    string | null
  status:      'active' | 'reversed'
  reversed_at: string | null
  reversed_by: string | null
  created_at:  string
  users:       { name: string } | null
}

// Manager-facing manual penalty ledger. Operational concern;
// owner reads via /api/owner/penalties.

export async function GET(req: NextRequest) {
  const token   = req.cookies.get(SESSION_COOKIE.name)?.value
  const session = token ? await verifySessionToken(token) : null
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const supabase = createClient()
  const showDemo = await isLocalRequest()
  const { searchParams } = new URL(req.url)
  const staffId = searchParams.get('staffId')
  const status  = searchParams.get('status')

  let q = supabase
    .from('manual_penalties')
    .select('id, staff_id, amount_ngn, reason, given_at, given_by, status, reversed_at, reversed_by, created_at, users!staff_id(name)')
    .order('given_at', { ascending: false })
  if (staffId) q = q.eq('staff_id', staffId)
  if (status)  q = q.eq('status',   status)

  const { data, error } = await q as unknown as { data: PenaltyRow[] | null; error: { message: string } | null }
  if (error) return NextResponse.json({ error: 'Failed to load penalties.' }, { status: 500 })

  const rows = (data ?? []).filter(r => showDemo || !(r.users?.name ?? '').toUpperCase().startsWith(DEMO_STAFF_PREFIX))

  // Active total per staff — what currently counts against payouts.
  const byStaff = new Map<string, { staffId: string; staffName: string; activeTotal: number }>()
  for (const r of rows) {
    if (r.status !== 'active') continue
    if (!byStaff.has(r.staff_id)) {
      byStaff.set(r.staff_id, { staffId: r.staff_id, staffName: r.users?.name ?? 'Unknown', activeTotal: 0 })
    }
    byStaff.get(r.staff_id)!.activeTotal += r.amount_ngn
  }

  return NextResponse.json({
    penalties:  rows,
    activeByStaff: [...byStaff.values()].sort((a, b) => b.activeTotal - a.activeTotal),
  })
}

// POST — manager issues a new penalty against a staff member.
export async function POST(req: NextRequest) {
  const token   = req.cookies.get(SESSION_COOKIE.name)?.value
  const session = token ? await verifySessionToken(token) : null
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body      = await req.json()
  const staffId   = typeof body.staffId    === 'string' ? body.staffId.trim() : ''
  const amountNgn = Number(body.amountNgn)
  const reason    = typeof body.reason === 'string' ? body.reason.trim() : ''

  if (!staffId || !Number.isFinite(amountNgn) || amountNgn <= 0 || !reason) {
    return NextResponse.json({ error: 'Staff, amount above ₦0 and a reason are required.' }, { status: 400 })
  }

  const supabase = createClient()
  const { data, error } = await supabase
    .from('manual_penalties')
    .insert({
      staff_id:   staffId,
      amount_ngn: Math.round(amountNgn),
      reason,
      given_by:   session.id,
    })
    .select('id, staff_id, amount_ngn, reason, given_at, status')
    .single() as { data: { id: string; staff_id: string; amount_ngn: number; reason: string; given_at: string; status: string } | null; error: { message: string } | null }

  if (error || !data) return NextResponse.json({ error: 'Failed to record penalty.' }, { status: 500 })

  await logAudit(supabase, session, {
    action:  'penalty.add',
    staffId,
    summary: `Gave a ${naira(data.amount_ngn)} penalty: "${reason}"`,
    details: { penaltyId: data.id, amount_ngn: data.amount_ngn, reason, given_at: data.given_at },
  })
  return NextResponse.json({ penalty: data }, { status: 201 })
}
