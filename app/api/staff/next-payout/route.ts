import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { verifySessionToken, SESSION_COOKIE } from '@/lib/auth-server'
import { advanceRemaining, allocateAdvanceRecovery } from '@/lib/advances'

// Staff view — what they're due this Sunday and the last few
// weeks of paid history.
export async function GET(req: NextRequest) {
  const token   = req.cookies.get(SESSION_COOKIE.name)?.value
  const session = token ? await verifySessionToken(token) : null
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createClient()
  const staffId  = session.id

  // Lagos today + this week's Monday→Sunday
  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' })
  const d = new Date(todayStr + 'T12:00:00')
  const day = d.getUTCDay()
  const diffToMon = day === 0 ? -6 : 1 - day
  const monday = new Date(d); monday.setUTCDate(d.getUTCDate() + diffToMon)
  const sunday = new Date(monday); sunday.setUTCDate(monday.getUTCDate() + 6)
  const weekStart = monday.toISOString().slice(0, 10)
  const weekEnd   = sunday.toISOString().slice(0, 10)

  const [vsRes, visitsRes, attRes, historyRes, paidThisWeekRes, advancesRes, manualPenRes] = await Promise.all([
    supabase
      .from('visit_services')
      .select('commission_ngn, visits!inner(visit_date)')
      .eq('staff_id', staffId)
      .gte('visits.visit_date', weekStart)
      .lte('visits.visit_date', weekEnd) as unknown as Promise<{ data: { commission_ngn: number }[] | null; error: unknown }>,
    supabase
      .from('visit_services')
      .select('tip_ngn, visits!inner(visit_date)')
      .eq('staff_id', staffId)
      .gte('visits.visit_date', weekStart)
      .lte('visits.visit_date', weekEnd) as unknown as Promise<{ data: { tip_ngn: number }[] | null; error: unknown }>,
    supabase
      .from('attendance')
      .select('penalty_ngn')
      .eq('staff_id', staffId)
      .gte('date', weekStart)
      .lte('date', weekEnd) as unknown as Promise<{ data: { penalty_ngn: number }[] | null; error: unknown }>,
    supabase
      .from('staff_payouts')
      .select('week_start, week_end, total_ngn, paid_at, paid_amount_ngn')
      .eq('staff_id', staffId)
      .order('week_start', { ascending: false })
      .limit(4) as unknown as Promise<{ data: { week_start: string; week_end: string; total_ngn: number; paid_at: string; paid_amount_ngn: number | null }[] | null; error: unknown }>,
    supabase
      .from('staff_payouts')
      .select('id, total_ngn, paid_amount_ngn, paid_at')
      .eq('staff_id', staffId)
      .eq('week_start', weekStart)
      .maybeSingle() as unknown as Promise<{ data: { id: string; total_ngn: number; paid_amount_ngn: number | null; paid_at: string } | null; error: unknown }>,
    supabase
      .from('staff_advances')
      .select('id, amount_ngn, repaid_ngn, weekly_cap_ngn, reason, given_at')
      .eq('staff_id', staffId)
      .eq('status', 'outstanding')
      .order('given_at', { ascending: true })
      .order('created_at', { ascending: true }) as unknown as Promise<{ data: { id: string; amount_ngn: number; repaid_ngn: number; weekly_cap_ngn: number | null; reason: string | null; given_at: string }[] | null; error: unknown }>,
    supabase
      .from('manual_penalties')
      .select('id, amount_ngn, reason, given_at')
      .eq('staff_id', staffId)
      .eq('status', 'active')
      .gte('given_at', weekStart)
      .lte('given_at', weekEnd)
      .order('given_at', { ascending: false }) as unknown as Promise<{ data: { id: string; amount_ngn: number; reason: string; given_at: string }[] | null; error: unknown }>,
  ])

  const commission         = (vsRes.data     ?? []).reduce((s, r) => s + (r.commission_ngn ?? 0), 0)
  const tips               = (visitsRes.data ?? []).reduce((s, r) => s + (r.tip_ngn        ?? 0), 0)
  const penalty            = (attRes.data    ?? []).reduce((s, r) => s + (r.penalty_ngn    ?? 0), 0)
  const manualPenalties    = manualPenRes.data ?? []
  const manualPenaltyTotal = manualPenalties.reduce((s, r) => s + (r.amount_ngn ?? 0), 0)
  // Same rule as the owner's payout (lib/advances.ts): advances come out
  // of what's left after penalties, oldest first, and anything not
  // covered stays owed. remaining_ngn = still owed overall.
  const available = Math.max(0, commission + tips - penalty - manualPenaltyTotal)
  const advances  = allocateAdvanceRecovery(advancesRes.data ?? [], available)
    .map(a => ({
      ...a,
      remaining_ngn: advanceRemaining(a),
      this_week_ngn: a.deduct,
    }))
    .reverse() // newest first for display, as before
  const advanceTotal       = advances.reduce((s, r) => s + r.this_week_ngn, 0)
  const total              = available - advanceTotal
  // Penalties bigger than this week's pay carry into next week at payout
  const penaltyCarry       = Math.max(0, penalty + manualPenaltyTotal - commission - tips)

  return NextResponse.json({
    weekStart, weekEnd,
    pending: {
      commission_ngn:     commission,
      tips_ngn:           tips,
      penalty_ngn:        penalty,
      manual_penalty_ngn: manualPenaltyTotal,
      advance_ngn:        advanceTotal,
      penalty_carry_ngn:  penaltyCarry,
      total_ngn:          total,
      alreadyPaid:        paidThisWeekRes.data ?? null,
    },
    advances,
    manualPenalties,
    history: historyRes.data ?? [],
  })
}
