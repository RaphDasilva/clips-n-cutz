import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { hashPIN } from '@/lib/auth'
import { pinProblem } from '@/lib/pin-rules'
import { getRequestSession } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'

const DAY_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
const dayList = (d: number[]) => d.length ? d.slice().sort().map(n => DAY_NAMES[n]).join(', ') : 'none'

interface Params {
  params: Promise<{ id: string }>
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { id } = await params
  const body = await req.json()
  const action: string = body.action ?? ''
  const session = await getRequestSession(req)

  const supabase = createClient()

  // The manager can only manage STAFF accounts — never the owner's or
  // another manager's (that would let a manager reset the owner's PIN).
  const { data: target } = await supabase
    .from('users')
    .select('id, name, role, off_days')
    .eq('id', id)
    .maybeSingle() as { data: { id: string; name: string; role: string; off_days: number[] | null } | null }

  if (!target || target.role !== 'staff') {
    return NextResponse.json({ error: 'Staff member not found.' }, { status: 404 })
  }

  // action: "toggle" — flip is_active
  if (action === 'toggle') {
    const { data: user } = await supabase
      .from('users')
      .select('is_active')
      .eq('id', id)
      .single() as { data: { is_active: boolean } | null; error: unknown }

    if (!user) {
      return NextResponse.json({ error: 'Staff member not found.' }, { status: 404 })
    }

    const { error } = await supabase
      .from('users')
      .update({ is_active: !user.is_active })
      .eq('id', id)

    if (error) {
      return NextResponse.json({ error: 'Failed to update status.' }, { status: 500 })
    }

    await logAudit(supabase, session, {
      action:  user.is_active ? 'staff.deactivate' : 'staff.activate',
      staffId: id, staffName: target.name,
      summary: user.is_active ? `Deactivated ${target.name}'s account` : `Re-activated ${target.name}'s account`,
      flagged: true,
    })
    return NextResponse.json({ success: true, is_active: !user.is_active })
  }

  // action: "reset-pin" — manager resets PIN without knowing current PIN
  if (action === 'reset-pin') {
    const newPIN: string = (body.newPIN ?? '').trim()

    const pinErr = pinProblem(newPIN)
    if (pinErr) {
      return NextResponse.json({ error: pinErr }, { status: 400 })
    }

    const newHash = await hashPIN(newPIN)

    const { error } = await supabase
      .from('users')
      .update({ pin_hash: newHash, must_change_pin: true })
      .eq('id', id)

    if (error) {
      return NextResponse.json({ error: 'Failed to reset PIN.' }, { status: 500 })
    }

    await logAudit(supabase, session, {
      action:  'staff.reset_pin',
      staffId: id, staffName: target.name,
      summary: `Reset ${target.name}'s PIN`,
      flagged: true,
    })

    return NextResponse.json({ success: true })
  }

  // action: "set-categories" — replace staff member's allowed service categories
  if (action === 'set-categories') {
    const categories: string[] = Array.isArray(body.categories)
      ? (body.categories as unknown[]).filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : []

    const { error: delError } = await supabase
      .from('staff_categories')
      .delete()
      .eq('staff_id', id)

    if (delError) {
      return NextResponse.json({ error: 'Failed to update categories.' }, { status: 500 })
    }

    if (categories.length > 0) {
      const rows = categories.map(category => ({ staff_id: id, category }))
      const { error: insError } = await supabase.from('staff_categories').insert(rows)
      if (insError) {
        return NextResponse.json({ error: 'Failed to save categories.' }, { status: 500 })
      }
    }

    await logAudit(supabase, session, {
      action:  'staff.categories',
      staffId: id, staffName: target.name,
      summary: `Set ${target.name}'s services to: ${categories.length ? categories.join(', ') : 'all'}`,
      details: { categories },
    })
    return NextResponse.json({ success: true, categories })
  }

  // action: "toggle-sunday-grace" — flip the Sunday 1:30pm grace for a staff member
  if (action === 'toggle-sunday-grace') {
    const { data: user } = await supabase
      .from('users')
      .select('sunday_grace')
      .eq('id', id)
      .single() as { data: { sunday_grace: boolean } | null; error: unknown }

    if (!user) return NextResponse.json({ error: 'Staff member not found.' }, { status: 404 })

    const { error } = await supabase
      .from('users')
      .update({ sunday_grace: !user.sunday_grace })
      .eq('id', id)

    if (error) return NextResponse.json({ error: 'Failed to update.' }, { status: 500 })
    await logAudit(supabase, session, {
      action:  'staff.sunday_grace',
      staffId: id, staffName: target.name,
      summary: `${!user.sunday_grace ? 'Gave' : 'Removed'} ${target.name}'s Sunday late-arrival grace (until 1:30pm)`,
      flagged: true,
    })
    return NextResponse.json({ success: true, sunday_grace: !user.sunday_grace })
  }

  // action: "set-off-days" — update which days of the week this staff member is off
  if (action === 'set-off-days') {
    const offDays: number[] = Array.isArray(body.offDays)
      ? (body.offDays as unknown[]).filter((d): d is number => typeof d === 'number' && d >= 0 && d <= 6)
      : []

    const { error } = await supabase
      .from('users')
      .update({ off_days: offDays })
      .eq('id', id)

    if (error) return NextResponse.json({ error: 'Failed to update off days.' }, { status: 500 })
    await logAudit(supabase, session, {
      action:  'staff.off_days',
      staffId: id, staffName: target.name,
      summary: `Changed ${target.name}'s days off from ${dayList(target.off_days ?? [])} to ${dayList(offDays)}`,
      details: { before: target.off_days ?? [], after: offDays },
      // Days off skip the automatic "absent" marking, so changes matter.
      flagged: true,
    })
    return NextResponse.json({ success: true, off_days: offDays })
  }

  return NextResponse.json({ error: 'Invalid action.' }, { status: 400 })
}
