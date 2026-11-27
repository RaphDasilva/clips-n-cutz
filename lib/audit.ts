import type { SupabaseClient } from '@supabase/supabase-js'
import type { SessionUser } from '@/types/database'

// Change history ("who changed what"). Every route that changes
// attendance, penalties, advances, payouts, staff accounts, visits or
// bank details calls logAudit() after the change succeeds. The owner
// reads the log on the Audit page (/api/owner/activity).
//
// Logging must never block the real action: if the insert fails
// (e.g. the 032 migration hasn't been run yet) we only print an error.

export type AuditAction =
  | 'attendance.confirm' | 'attendance.dismiss' | 'attendance.record' | 'attendance.edit'
  | 'penalty.add' | 'penalty.reverse' | 'penalty.restore' | 'penalty.carry'
  | 'advance.add' | 'advance.forgive' | 'advance.restore' | 'advance.edit_amount' | 'advance.set_plan'
  | 'payout.paid' | 'payout.unmark'
  | 'staff.add' | 'staff.activate' | 'staff.deactivate' | 'staff.reset_pin'
  | 'staff.off_days' | 'staff.sunday_grace' | 'staff.categories'
  | 'visit.delete'
  | 'bank.change'
  | 'security.lockout' | 'security.pin_changed'

export interface AuditEntry {
  action:     AuditAction
  summary:    string
  staffId?:   string | null
  staffName?: string | null
  details?:   Record<string, unknown> | null
  flagged?:   boolean
}

function roleLabel(actor: SessionUser): string {
  const actual = actor.actualRole ?? actor.role
  return actual !== actor.role ? `${actual} (as ${actor.role})` : actor.role
}

export async function logAudit(
  supabase: SupabaseClient,
  actor:    SessionUser | null,
  entry:    AuditEntry,
): Promise<void> {
  try {
    let staffName = entry.staffName ?? null
    if (entry.staffId && !staffName) {
      const { data } = await supabase
        .from('users').select('name').eq('id', entry.staffId).maybeSingle() as { data: { name: string } | null }
      staffName = data?.name ?? null
    }

    const { error } = await supabase.from('audit_log').insert({
      actor_id:   actor?.id   ?? null,
      actor_name: actor?.name ?? 'System',
      actor_role: actor ? roleLabel(actor) : 'system',
      action:     entry.action,
      staff_id:   entry.staffId ?? null,
      staff_name: staffName,
      summary:    entry.summary,
      details:    entry.details ?? null,
      flagged:    entry.flagged ?? false,
    })
    if (error) console.error('audit_log insert failed:', error.message)
  } catch (err) {
    console.error('audit_log insert failed:', err)
  }
}

// Small formatting helpers for summaries
export const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`

export function fmtDay(dateStr: string): string {
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-NG', {
    weekday: 'short', day: 'numeric', month: 'short',
  })
}
