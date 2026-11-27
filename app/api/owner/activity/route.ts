import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isLocalRequest, isDemoStaffName } from '@/lib/env'

// GET /api/owner/activity — the change history ("who changed what").
// Owner only (enforced by middleware for /api/owner/*).
//
// Query params (all optional):
//   category  attendance | penalty | advance | payout | staff | visit | bank | security
//   flagged   1 → only entries marked "worth a look"
//   before    ISO timestamp → older entries (for "Load more")
//   limit     default 50, max 200

const CATEGORIES = ['attendance', 'penalty', 'advance', 'payout', 'staff', 'visit', 'bank', 'security']

interface AuditRow {
  id:         string
  created_at: string
  actor_name: string | null
  actor_role: string | null
  action:     string
  staff_id:   string | null
  staff_name: string | null
  summary:    string
  details:    Record<string, unknown> | null
  flagged:    boolean
}

export async function GET(req: NextRequest) {
  const sp       = req.nextUrl.searchParams
  const category = sp.get('category')
  const flagged  = sp.get('flagged') === '1'
  const before   = sp.get('before')
  const limit    = Math.min(200, Math.max(1, parseInt(sp.get('limit') ?? '50', 10) || 50))

  const supabase = createClient()
  const showDemo = await isLocalRequest()

  let q = supabase
    .from('audit_log')
    .select('id, created_at, actor_name, actor_role, action, staff_id, staff_name, summary, details, flagged')
    .order('created_at', { ascending: false })
    .limit(limit)

  if (category && CATEGORIES.includes(category)) q = q.like('action', `${category}.%`)
  if (flagged) q = q.eq('flagged', true)
  if (before && !Number.isNaN(Date.parse(before))) q = q.lt('created_at', before)

  const { data, error } = await q as unknown as { data: AuditRow[] | null; error: { message: string; code?: string } | null }

  if (error) {
    // 42P01 = table doesn't exist yet (migration 032 not run)
    const missing = error.code === '42P01' || /audit_log/.test(error.message)
    return NextResponse.json(
      { error: missing ? 'The change history isn\'t set up yet. Run migration 032_audit_log.sql in Supabase.' : 'Failed to load the change history.' },
      { status: 500 }
    )
  }

  const entries = (data ?? []).filter(r => showDemo || !isDemoStaffName(r.staff_name))

  return NextResponse.json({
    entries,
    // Cursor for "Load more" — the oldest timestamp on this page
    nextBefore: (data ?? []).length === limit ? data![data!.length - 1].created_at : null,
  })
}
