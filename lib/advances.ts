// Shared math for staff advances. Every route that previews or applies
// a payout deduction must use these so the numbers always agree.

export interface AdvanceBalance {
  amount_ngn:     number
  repaid_ngn:     number
  weekly_cap_ngn: number | null
}

// What the staff member still owes on this advance.
export function advanceRemaining(a: AdvanceBalance): number {
  return Math.max(0, a.amount_ngn - (a.repaid_ngn ?? 0))
}

// What the next weekly payout will deduct for this advance.
// With a payment plan (weekly_cap_ngn) the deduction is capped;
// without one the whole remaining balance is taken.
export function advanceWeeklyDeduction(a: AdvanceBalance): number {
  const remaining = advanceRemaining(a)
  return a.weekly_cap_ngn ? Math.min(a.weekly_cap_ngn, remaining) : remaining
}

// How much of each advance a payout can actually recover.
//
// `available` is what the staff member earned this week after
// penalties (commission + tips − penalties). An advance can only be
// recovered from money that exists: if the week's pay can't cover the
// full deduction, we take what's there and the rest stays owed (the
// advance remains 'outstanding' and is deducted again next week).
//
// Advances are recovered oldest first. Pass them sorted by given_at
// ascending. Each returned item carries `deduct` (what this payout
// takes) and `planned` (what the payment plan asked for).
export function allocateAdvanceRecovery<T extends AdvanceBalance>(
  advances:  T[],
  available: number,
): (T & { deduct: number; planned: number })[] {
  let left = Math.max(0, Math.floor(available))
  return advances.map(a => {
    const planned = advanceWeeklyDeduction(a)
    const deduct  = Math.min(planned, left)
    left -= deduct
    return { ...a, deduct, planned }
  })
}
