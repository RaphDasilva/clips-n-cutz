import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getRequestSession } from '@/lib/auth-server'
import { logAudit, naira, fmtDay } from '@/lib/audit'

// Unmark a payout — used if the owner accidentally records a
// payment or wants to re-do it. The locked-in figures are lost;
// the next view recomputes them from current visit/attendance data.
//
// Any advance money this payout recovered is put back on the advance
// first (repaid amount reduced, status back to 'outstanding'), so the
// re-done payout deducts it again. Without this, unmarking a payout
// would silently forgive the advance.
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = createClient()

  const { data: payout } = await supabase
    .from('staff_payouts')
    .select('id, staff_id, week_start, week_end, total_ngn, paid_amount_ngn, paid_at')
    .eq('id', id)
    .maybeSingle() as { data: { id: string; staff_id: string; week_start: string; week_end: string; total_ngn: number; paid_amount_ngn: number | null; paid_at: string } | null }

  if (!payout) {
    return NextResponse.json({ error: 'Payout not found.' }, { status: 404 })
  }

  // ── Reverse advance repayments made by this payout ──────────
  const { data: repayments, error: repErr } = await supabase
    .from('advance_repayments')
    .select('id, advance_id, amount_ngn, staff_advances(amount_ngn, repaid_ngn, status)')
    .eq('payout_id', id) as unknown as {
      data: {
        id: string
        advance_id: string
        amount_ngn: number
        staff_advances: { amount_ngn: number; repaid_ngn: number; status: string } | null
      }[] | null
      error: unknown
    }

  if (repErr) {
    return NextResponse.json({ error: 'Failed to unmark payout.' }, { status: 500 })
  }

  for (const r of repayments ?? []) {
    const adv = r.staff_advances
    if (adv) {
      const newRepaid = Math.max(0, (adv.repaid_ngn ?? 0) - r.amount_ngn)
      // A forgiven advance stays forgiven; a 'deducted' one is owed again.
      const update: Record<string, unknown> = { repaid_ngn: newRepaid }
      if (adv.status === 'deducted' && newRepaid < adv.amount_ngn) {
        update.status             = 'outstanding'
        update.deducted_at        = null
        update.deducted_payout_id = null
      }
      const { error: advErr } = await supabase
        .from('staff_advances')
        .update(update)
        .eq('id', r.advance_id)
      if (advErr) {
        return NextResponse.json({ error: 'Failed to restore advance balance. Payout was not unmarked.' }, { status: 500 })
      }
    }
    await supabase.from('advance_repayments').delete().eq('id', r.id)
  }

  const { error } = await supabase
    .from('staff_payouts')
    .delete()
    .eq('id', id)

  if (error) {
    return NextResponse.json({ error: 'Failed to unmark payout.' }, { status: 500 })
  }

  await logAudit(supabase, await getRequestSession(req), {
    action:  'payout.unmark',
    staffId: payout.staff_id,
    summary: `Unmarked the ${naira(payout.paid_amount_ngn ?? payout.total_ngn)} payout for the week of ${fmtDay(payout.week_start)} – ${fmtDay(payout.week_end)}`,
    details: { ...payout, advance_repayments_reversed: (repayments ?? []).length },
    flagged: true,
  })
  return NextResponse.json({ success: true, advancesRestored: (repayments ?? []).length })
}
