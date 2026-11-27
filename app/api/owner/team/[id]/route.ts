import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { hashPIN } from '@/lib/auth'
import { pinProblem } from '@/lib/pin-rules'
import { getRequestSession } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body   = await req.json()
  const supabase = createClient()
  const session  = await getRequestSession(req)

  if (body.action === 'toggle-active') {
    const { data: current } = await supabase.from('users').select('is_active, name, role').eq('id', id).single() as { data: { is_active: boolean; name: string; role: string } | null }
    if (!current) return NextResponse.json({ error: 'User not found.' }, { status: 404 })
    if (id === session?.id) return NextResponse.json({ error: 'You can\'t deactivate your own account.' }, { status: 400 })
    const { error } = await supabase.from('users').update({ is_active: !current.is_active }).eq('id', id)
    if (error) return NextResponse.json({ error: 'Failed to update account.' }, { status: 500 })
    await logAudit(supabase, session, {
      action:  current.is_active ? 'staff.deactivate' : 'staff.activate',
      staffId: id, staffName: current.name,
      summary: `${current.is_active ? 'Deactivated' : 'Re-activated'} ${current.name}'s ${current.role} account`,
      flagged: true,
    })
    return NextResponse.json({ success: true, is_active: !current.is_active })
  }

  if (body.action === 'reset-pin') {
    const pin = (body.pin ?? '').trim() as string
    const pinErr = pinProblem(pin)
    if (pinErr) return NextResponse.json({ error: pinErr }, { status: 400 })
    const pinHash = await hashPIN(pin)
    const { error } = await supabase.from('users').update({ pin_hash: pinHash, must_change_pin: true }).eq('id', id)
    if (error) return NextResponse.json({ error: 'Failed to reset PIN.' }, { status: 500 })
    await logAudit(supabase, session, {
      action:  'staff.reset_pin',
      staffId: id,
      summary: 'Reset this account\'s PIN',
      flagged: true,
    })
    return NextResponse.json({ success: true })
  }

  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
}
