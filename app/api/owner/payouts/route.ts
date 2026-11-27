import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { verifySessionToken, SESSION_COOKIE } from '@/lib/auth-server'
import { sendMessage } from '@/lib/messaging'
import { isLocalRequest, DEMO_STAFF_PREFIX } from '@/lib/env'
import { allocateAdvanceRecovery } from '@/lib/advances'
import { logAudit, naira, fmtDay } from '@/lib/audit'

interface VisitServiceRow    { staff_id: string; commission_ngn: number; visits: { visit_date: string } | null }
interface VisitServiceTipRow { staff_id: string; tip_ngn: number; visits: { visit_date: string } | null }
interface AttendanceRow   { staff_id: string; penalty_ngn: number; date: string }
interface StaffRow        { id: string; name: string; is_active: boolean; bank_name: string | null; bank_account_number: string | null; bank_account_name: string | null }
interface PayoutRow {
  id: string
  staff_id: string
  week_start: string
  week_end: string
  commission_ngn: number
  tips_ngn: number
  penalty_ngn: number
  total_ngn: number
  paid_at: string
  paid_by: string | null
  paid_amount_ngn: number | null
  notes: string | null
}

// ── Week boundaries in Africa/Lagos ──────────────────────────
function lagosToday(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' })
}

function weekBoundaries(dateStr: string): { start: string; end: string } {
  const d = new Date(dateStr + 'T12:00:00')
  const day = d.getUTCDay() // Sun = 0 … Sat = 6
  const diffToMon = day === 0 ? -6 : 1 - day
  const monday = new Date(d)
  monday.setUTCDate(d.getUTCDate() + diffToMon)
  const sunday = new Date(monday)
  sunday.setUTCDate(monday.getUTCDate() + 6)
  return {
    start: monday.toISOString().slice(0, 10),
    end:   sunday.toISOString().slice(0, 10),
  }
}

// The first week after `weekEnd` that this staff member hasn't been
// paid for yet — where a carried-over penalty should land so it is
// actually deducted (a week that's already paid is locked).
async function firstUnpaidWeekAfter(
  supabase: ReturnType<typeof createClient>,
  staffId:  string,
  weekEnd:  string,
): Promise<string> {
  const d = new Date(weekEnd + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() + 1)               // the Monday after
  let monday = d.toISOString().slice(0, 10)
  const { data } = await supabase
    .from('staff_payouts')
    .select('week_start')
    .eq('staff_id', staffId)
    .gte('week_start', monday) as { data: { week_start: string }[] | null }
  const paid = new Set((data ?? []).map(r => r.week_start))
  for (let i = 0; i < 52 && paid.has(monday); i++) {
    d.setUTCDate(d.getUTCDate() + 7)
    monday = d.toISOString().slice(0, 10)
  }
  return monday
}

function isValidDateStr(d: unknown): d is string {
  return typeof d === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(d)
    && !Number.isNaN(new Date(d + 'T12:00:00').getTime())
}

// ── GET /api/owner/payouts?week=YYYY-MM-DD ───────────────────
// Returns per-staff breakdown for the given week. If `week` is
// omitted, defaults to the current Lagos week.
export async function GET(req: NextRequest) {
  const supabase = createClient()
  const showDemo = await isLocalRequest()
  const weekParam = req.nextUrl.searchParams.get('week')
  const refDate  = isValidDateStr(weekParam) ? weekParam : lagosToday()
  const { start, end } = weekBoundaries(refDate)

  let staffQuery = supabase
    .from('users')
    .select('id, name, is_active, bank_name, bank_account_number, bank_account_name')
    .eq('role', 'staff')
    .eq('is_active', true)
  if (!showDemo) staffQuery = staffQuery.not('name', 'ilike', `${DEMO_STAFF_PREFIX}%`)
  staffQuery = staffQuery.order('name')

  const [staffRes, vsRes, tipsRes, attRes, paidRes, advanceRes, manualPenRes] = await Promise.all([
    staffQuery as unknown as Promise<{ data: StaffRow[] | null; error: unknown }>,
    supabase
      .from('visit_services')
      .select('staff_id, commission_ngn, visits!inner(visit_date)')
      .gte('visits.visit_date', start)
      .lte('visits.visit_date', end) as unknown as Promise<{ data: VisitServiceRow[] | null; error: unknown }>,
    supabase
      .from('visit_services')
      .select('staff_id, tip_ngn, visits!inner(visit_date)')
      .gte('visits.visit_date', start)
      .lte('visits.visit_date', end) as unknown as Promise<{ data: VisitServiceTipRow[] | null; error: unknown }>,
    supabase
      .from('attendance')
      .select('staff_id, penalty_ngn, date')
      .gte('date', start)
      .lte('date', end) as unknown as Promise<{ data: AttendanceRow[] | null; error: unknown }>,
    supabase
      .from('staff_payouts')
      .select('*')
      .eq('week_start', start) as unknown as Promise<{ data: PayoutRow[] | null; error: unknown }>,
    supabase
      .from('staff_advances')
      .select('staff_id, amount_ngn, repaid_ngn, weekly_cap_ngn, given_at')
      .eq('status', 'outstanding')
      .order('given_at', { ascending: true })
      .order('created_at', { ascending: true }) as unknown as Promise<{ data: { staff_id: string; amount_ngn: number; repaid_ngn: number; weekly_cap_ngn: number | null }[] | null; error: unknown }>,
    supabase
      .from('manual_penalties')
      .select('staff_id, amount_ngn')
      .eq('status', 'active')
      .gte('given_at', start)
      .lte('given_at', end) as unknown as Promise<{ data: { staff_id: string; amount_ngn: number }[] | null; error: unknown }>,
  ])

  if (staffRes.error || vsRes.error || tipsRes.error || attRes.error || paidRes.error || advanceRes.error || manualPenRes.error) {
    return NextResponse.json({ error: 'Failed to load payout data.' }, { status: 500 })
  }

  const staff   = staffRes.data ?? []
  const paidMap = new Map<string, PayoutRow>()
  for (const p of paidRes.data ?? []) paidMap.set(p.staff_id, p)

  const commissionMap = new Map<string, number>()
  for (const r of vsRes.data ?? []) {
    commissionMap.set(r.staff_id, (commissionMap.get(r.staff_id) ?? 0) + (r.commission_ngn ?? 0))
  }

  const tipsMap = new Map<string, number>()
  for (const r of tipsRes.data ?? []) {
    tipsMap.set(r.staff_id, (tipsMap.get(r.staff_id) ?? 0) + (r.tip_ngn ?? 0))
  }

  const penaltyMap = new Map<string, number>()
  for (const r of attRes.data ?? []) {
    penaltyMap.set(r.staff_id, (penaltyMap.get(r.staff_id) ?? 0) + (r.penalty_ngn ?? 0))
  }

  // Outstanding advances per staff, oldest first. The actual deduction
  // is worked out per staff below, once we know what they earned.
  type OutstandingAdvance = { staff_id: string; amount_ngn: number; repaid_ngn: number; weekly_cap_ngn: number | null }
  const advancesByStaff = new Map<string, OutstandingAdvance[]>()
  for (const r of advanceRes.data ?? []) {
    const list = advancesByStaff.get(r.staff_id) ?? []
    list.push(r)
    advancesByStaff.set(r.staff_id, list)
  }

  // Manual penalties active in this week, per staff.
  const manualPenaltyMap = new Map<string, number>()
  for (const r of manualPenRes.data ?? []) {
    manualPenaltyMap.set(r.staff_id, (manualPenaltyMap.get(r.staff_id) ?? 0) + (r.amount_ngn ?? 0))
  }

  const rows = staff.map(s => {
    const bank = {
      bankName:      s.bank_name,
      accountNumber: s.bank_account_number,
      accountName:   s.bank_account_name,
    }
    const paid = paidMap.get(s.id)
    if (paid) {
      return {
        staffId:             s.id,
        staffName:           s.name,
        bank,
        commission_ngn:      paid.commission_ngn,
        tips_ngn:            paid.tips_ngn,
        penalty_ngn:         paid.penalty_ngn,
        manual_penalty_ngn:  0,
        advance_ngn:         0,
        advance_carried_ngn: 0,
        penalty_carried_ngn: 0,
        total_ngn:           paid.total_ngn,
        status:              'paid' as const,
        paid_at:             paid.paid_at,
        paid_amount_ngn:     paid.paid_amount_ngn,
        notes:               paid.notes,
        payoutId:            paid.id,
      }
    }
    const commission    = commissionMap.get(s.id) ?? 0
    const tips          = tipsMap.get(s.id) ?? 0
    const penalty       = penaltyMap.get(s.id) ?? 0
    const manualPenalty = manualPenaltyMap.get(s.id) ?? 0
    // Advances can only come out of what's left after penalties —
    // anything not covered stays owed for next week.
    const available     = Math.max(0, commission + tips - penalty - manualPenalty)
    // Penalties bigger than the week's pay — carried to next week when marked paid
    const penaltyCarried = Math.max(0, penalty + manualPenalty - commission - tips)
    const allocation    = allocateAdvanceRecovery(advancesByStaff.get(s.id) ?? [], available)
    const advance       = allocation.reduce((sum, a) => sum + a.deduct, 0)
    const advancePlanned = allocation.reduce((sum, a) => sum + a.planned, 0)
    const total         = available - advance
    return {
      staffId:             s.id,
      staffName:           s.name,
      bank,
      commission_ngn:      commission,
      tips_ngn:            tips,
      penalty_ngn:         penalty,
      manual_penalty_ngn:  manualPenalty,
      advance_ngn:         advance,
      // Part of this week's planned advance deduction that pay couldn't cover — still owed.
      advance_carried_ngn: advancePlanned - advance,
      penalty_carried_ngn: penaltyCarried,
      total_ngn:           total,
      status:              'pending' as const,
      paid_at:             null,
      paid_amount_ngn:     null,
      notes:               null,
      payoutId:            null,
    }
  })

  const summary = {
    totalCommission: rows.reduce((s, r) => s + r.commission_ngn, 0),
    totalTips:       rows.reduce((s, r) => s + r.tips_ngn,       0),
    totalPenalty:    rows.reduce((s, r) => s + r.penalty_ngn,    0),
    totalPayout:     rows.reduce((s, r) => s + r.total_ngn,      0),
    pendingCount:    rows.filter(r => r.status === 'pending').length,
    paidCount:       rows.filter(r => r.status === 'paid').length,
  }

  return NextResponse.json({ weekStart: start, weekEnd: end, rows, summary })
}

// ── POST /api/owner/payouts ──────────────────────────────────
// Body: { staffId, weekStart (YYYY-MM-DD), paidAmount?, notes? }
// Locks in the staff's earnings for that week.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const staffId: string = typeof body.staffId === 'string' ? body.staffId : ''
  const notes: string | null = typeof body.notes === 'string' ? body.notes.trim() || null : null

  if (!staffId || !isValidDateStr(body.weekStart)) {
    return NextResponse.json({ error: 'staffId and a valid weekStart (YYYY-MM-DD) are required.' }, { status: 400 })
  }

  // Always file the payment under that week's Monday, whatever day was
  // sent. One week = one payout per staff (enforced by the database's
  // unique staff_id + week_start rule). Before this, sending a Tuesday
  // date created a second payout for the same week.
  const { start: weekStart, end: weekEnd } = weekBoundaries(body.weekStart)

  if (weekStart > weekBoundaries(lagosToday()).start) {
    return NextResponse.json({ error: 'You can\'t pay a week that hasn\'t started yet.' }, { status: 400 })
  }

  // Amount actually handed over: a whole, non-negative number of Naira.
  let paidAmount: number | null = null
  if (body.paidAmount !== undefined && body.paidAmount !== null) {
    if (typeof body.paidAmount !== 'number' || !Number.isInteger(body.paidAmount) || body.paidAmount < 0) {
      return NextResponse.json({ error: 'Amount paid must be a whole number of Naira.' }, { status: 400 })
    }
    paidAmount = body.paidAmount
  }

  // Identify the caller (the owner) for the audit trail
  const token   = req.cookies.get(SESSION_COOKIE.name)?.value
  const session = token ? await verifySessionToken(token) : null
  const paidBy  = session?.actualRole === 'owner' || session?.role === 'owner' ? session.id : null

  const supabase = createClient()

  // Only real staff accounts can be paid
  const { data: staffUser } = await supabase
    .from('users')
    .select('id')
    .eq('id', staffId)
    .eq('role', 'staff')
    .maybeSingle()
  if (!staffUser) {
    return NextResponse.json({ error: 'Staff member not found.' }, { status: 404 })
  }

  // Recompute totals server-side — never trust client numbers
  const [vsRes, tipsRes, attRes, advancesRes, manualPenRes] = await Promise.all([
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
      .from('staff_advances')
      .select('id, amount_ngn, repaid_ngn, weekly_cap_ngn')
      .eq('staff_id', staffId)
      .eq('status', 'outstanding')
      .order('given_at', { ascending: true })
      .order('created_at', { ascending: true }) as unknown as Promise<{ data: { id: string; amount_ngn: number; repaid_ngn: number; weekly_cap_ngn: number | null }[] | null; error: unknown }>,
    supabase
      .from('manual_penalties')
      .select('amount_ngn, reason')
      .eq('staff_id', staffId)
      .eq('status', 'active')
      .gte('given_at', weekStart)
      .lte('given_at', weekEnd) as unknown as Promise<{ data: { amount_ngn: number; reason: string }[] | null; error: unknown }>,
  ])

  if (vsRes.error || tipsRes.error || attRes.error || advancesRes.error || manualPenRes.error) {
    return NextResponse.json({ error: 'Failed to compute payout.' }, { status: 500 })
  }

  const commission       = (vsRes.data       ?? []).reduce((s, r) => s + (r.commission_ngn ?? 0), 0)
  const tips             = (tipsRes.data     ?? []).reduce((s, r) => s + (r.tip_ngn        ?? 0), 0)
  const penalty          = (attRes.data      ?? []).reduce((s, r) => s + (r.penalty_ngn    ?? 0), 0)
  const manualPenalties  = manualPenRes.data ?? []
  const manualPenaltyTotal = manualPenalties.reduce((s, r) => s + (r.amount_ngn ?? 0), 0)
  // Sum attendance + manual penalties into the single penalty_ngn column —
  // staff_payouts has no separate slot for manual penalties.
  const totalPenalty     = penalty + manualPenaltyTotal
  // Advances come out of what's left after penalties, oldest first,
  // respecting payment plans. If the week's pay can't cover the full
  // deduction, only what's there is recovered — the rest stays owed
  // and is deducted from a later payout. (Previously the whole amount
  // was marked repaid even when pay hit ₦0, silently writing it off.)
  const available        = Math.max(0, commission + tips - totalPenalty)
  // Penalties the week's pay can't cover. Carried into the next unpaid
  // week as a manual penalty (below) instead of disappearing.
  const penaltyCarry     = Math.max(0, totalPenalty - commission - tips)
  const advances         = allocateAdvanceRecovery(advancesRes.data ?? [], available)
  const advanceTotal     = advances.reduce((s, r) => s + r.deduct, 0)
  const advanceCarried   = advances.reduce((s, r) => s + r.planned, 0) - advanceTotal
  const total            = available - advanceTotal

  // Stash deductions in the notes so the staff WhatsApp + the payout
  // detail page show them. We can't add a column without a schema migration
  // to staff_payouts; this is the lightest-touch audit trail.
  const advanceNote      = [
    advanceTotal   > 0 ? `Advance deducted: ₦${advanceTotal.toLocaleString('en-NG')}` : '',
    advanceCarried > 0 ? `Advance still owed (pay too low this week): ₦${advanceCarried.toLocaleString('en-NG')}` : '',
  ].filter(Boolean).join(' · ')
  const manualPenaltyNote = manualPenaltyTotal > 0 ? `Manual penalties: ₦${manualPenaltyTotal.toLocaleString('en-NG')}` : ''
  const penaltyCarryNote = penaltyCarry > 0 ? `Penalties more than pay — ₦${penaltyCarry.toLocaleString('en-NG')} carried to next week` : ''
  const combinedNotes = [notes, manualPenaltyNote, advanceNote, penaltyCarryNote].filter(Boolean).join(' · ') || null

  const { data, error } = await supabase
    .from('staff_payouts')
    .insert({
      staff_id:        staffId,
      week_start:      weekStart,
      week_end:        weekEnd,
      commission_ngn:  commission,
      tips_ngn:        tips,
      penalty_ngn:     totalPenalty,
      total_ngn:       total,
      paid_by:         paidBy,
      paid_amount_ngn: paidAmount ?? total,
      notes:           combinedNotes,
    })
    .select()
    .single() as { data: PayoutRow | null; error: { code?: string; message: string } | null }

  if (error || !data) {
    const dup = error?.code === '23505'
    return NextResponse.json(
      { error: dup ? 'This staff member has already been paid for this week.' : 'Failed to record payout.' },
      { status: dup ? 409 : 500 }
    )
  }

  // Record what this payout recovered from each advance. Advances on a
  // payment plan only advance their repaid_ngn; an advance flips to
  // 'deducted' only once fully repaid. If this step fails the payout
  // itself still exists — we surface the error but don't roll back.
  for (const a of advances) {
    if (a.deduct <= 0) continue
    await supabase.from('advance_repayments').insert({
      advance_id: a.id,
      payout_id:  data.id,
      amount_ngn: a.deduct,
    })
    const newRepaid  = (a.repaid_ngn ?? 0) + a.deduct
    const fullyPaid  = newRepaid >= a.amount_ngn
    await supabase
      .from('staff_advances')
      .update(fullyPaid ? {
        repaid_ngn:         newRepaid,
        status:             'deducted',
        deducted_at:        new Date().toISOString(),
        deducted_payout_id: data.id,
      } : { repaid_ngn: newRepaid })
      .eq('id', a.id)
  }

  // ── Carry leftover penalties into the next unpaid week ──────
  // Linked to this payout: unmarking it removes the carried penalty
  // automatically (ON DELETE CASCADE, migration 031).
  const weekLabel = `${fmtDay(weekStart)} – ${fmtDay(weekEnd)}`
  let carriedTo: string | null = null
  if (penaltyCarry > 0) {
    const target = await firstUnpaidWeekAfter(supabase, staffId, weekEnd)
    const { error: carryErr } = await supabase.from('manual_penalties').insert({
      staff_id:               staffId,
      amount_ngn:             penaltyCarry,
      reason:                 `Carried over: penalties were more than pay for the week of ${weekLabel}`,
      given_at:               target,
      given_by:               session?.id ?? null,
      carried_from_payout_id: data.id,
    })
    if (carryErr) console.error('Penalty carry-over failed (has migration 031 been run?):', carryErr.message)
    else carriedTo = target
  }

  const handedOver = paidAmount ?? total
  await logAudit(supabase, session, {
    action:  'payout.paid',
    staffId,
    summary: `Marked paid ${naira(handedOver)} for the week of ${weekLabel}`
      + (handedOver !== total ? ` (system worked out ${naira(total)})` : '')
      + (carriedTo ? ` — ${naira(penaltyCarry)} penalties carried to the week of ${fmtDay(carriedTo)}` : ''),
    details: {
      payoutId: data.id, weekStart, weekEnd,
      commission_ngn: commission, tips_ngn: tips, penalty_ngn: totalPenalty,
      advance_ngn: advanceTotal, advance_still_owed_ngn: advanceCarried,
      penalty_carried_ngn: carriedTo ? penaltyCarry : 0,
      computed_total_ngn: total, paid_amount_ngn: handedOver,
    },
    flagged: handedOver !== total,
  })

  // Fire-and-forget WhatsApp / SMS to the staff member with their breakdown
  notifyStaffPaid(supabase, staffId, data, notes, advanceTotal, manualPenaltyTotal, advanceCarried, carriedTo ? penaltyCarry : 0).catch(err => console.error('Payout notify failed:', err))

  return NextResponse.json({ payout: data, advanceDeducted: advanceTotal, advanceCarried, penaltyCarried: carriedTo ? penaltyCarry : 0, manualPenaltyDeducted: manualPenaltyTotal }, { status: 201 })
}

async function notifyStaffPaid(
  supabase: ReturnType<typeof createClient>,
  staffId: string,
  payout: PayoutRow,
  notes: string | null,
  advanceDeducted: number,
  manualPenaltyDeducted: number,
  advanceCarried: number,
  penaltyCarried: number,
) {
  const { data: staff } = await supabase
    .from('users').select('name, phone').eq('id', staffId).single() as { data: { name: string; phone: string | null } | null; error: unknown }
  if (!staff?.phone) return

  const firstName = staff.name.split(' ')[0]
  const fmt = (n: number) => `₦${n.toLocaleString('en-NG')}`
  const weekLabel =
    `${new Date(payout.week_start + 'T12:00:00').toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })} – ` +
    `${new Date(payout.week_end   + 'T12:00:00').toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}`

  const lines = [
    `Hi ${firstName}! 💰`,
    ``,
    `Your weekly payout from *Clips N'Cutz* has been paid.`,
    ``,
    `📅 ${weekLabel}`,
    `✂️ Commission: ${fmt(payout.commission_ngn)}`,
    `💵 Tips:       ${fmt(payout.tips_ngn)}`,
  ]
  // payout.penalty_ngn now includes BOTH attendance + manual penalties.
  // Show one combined line, then a second line specifically for the
  // manual portion if any (so the staff sees the non-attendance hit
  // separately and isn't confused).
  if (payout.penalty_ngn > 0)        lines.push(`⚠️ Penalty:    -${fmt(payout.penalty_ngn)}`)
  if (manualPenaltyDeducted > 0)     lines.push(`   incl. manual penalty: ${fmt(manualPenaltyDeducted)}`)
  if (advanceDeducted > 0)           lines.push(`💳 Advance:    -${fmt(advanceDeducted)}`)
  if (advanceCarried > 0)            lines.push(`   advance still owed: ${fmt(advanceCarried)} (next payout)`)
  if (penaltyCarried > 0)            lines.push(`   penalty carried to next week: ${fmt(penaltyCarried)} (penalties were more than pay)`)
  lines.push(``)
  lines.push(`*Total paid: ${fmt(payout.paid_amount_ngn ?? payout.total_ngn)}*`)
  if (notes) lines.push(``, `Note: ${notes}`)
  lines.push(``)
  lines.push(`_Clips N'Cutz Unisex Salon, Lagos_`)

  const msg = lines.join('\n')
  const sid = await sendMessage(staff.phone, msg)

  await supabase.from('whatsapp_messages').insert({
    to_phone:     staff.phone,
    message_type: 'payout_summary',
    body:         msg,
    twilio_sid:   sid ?? undefined,
    status:       sid ? 'sent' : 'failed',
    sent_at:      new Date().toISOString(),
  })
}
