import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { verifySessionToken, SESSION_COOKIE } from '@/lib/auth-server'

// Team notice board.
//   GET    — any logged-in user: the current active notice (or null)
//   POST   — owner only: { message } post a notice (replaces the old one)
//   DELETE — owner or manager: take down the current notice

async function getSession(req: NextRequest) {
  const token = req.cookies.get(SESSION_COOKIE.name)?.value
  return token ? await verifySessionToken(token) : null
}

function roleOf(session: { role: string; actualRole?: string } | null): string | undefined {
  return session?.actualRole ?? session?.role
}

const canPost     = (s: { role: string; actualRole?: string } | null) => roleOf(s) === 'owner'
const canTakeDown = (s: { role: string; actualRole?: string } | null) => roleOf(s) === 'owner' || roleOf(s) === 'manager'

export async function GET(req: NextRequest) {
  const session = await getSession(req)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const supabase = createClient()
  const { data } = await supabase
    .from('announcements')
    .select('id, message, created_at, users:created_by(name)')
    .eq('active', true)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle() as { data: { id: string; message: string; created_at: string; users: { name: string } | null } | null }

  return NextResponse.json({ notice: data ?? null })
}

export async function POST(req: NextRequest) {
  const session = await getSession(req)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canPost(session)) return NextResponse.json({ error: 'Only the owner can post notices.' }, { status: 403 })

  const body    = await req.json()
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  if (!message) return NextResponse.json({ error: 'Write the notice first.' }, { status: 400 })
  if (message.length > 500) return NextResponse.json({ error: 'Keep the notice under 500 characters.' }, { status: 400 })

  const supabase = createClient()
  // One active notice at a time — retire any previous one.
  await supabase.from('announcements').update({ active: false }).eq('active', true)

  const { data, error } = await supabase
    .from('announcements')
    .insert({ message, created_by: session.id })
    .select('id, message, created_at')
    .single() as { data: { id: string } | null; error: unknown }

  if (error || !data) return NextResponse.json({ error: 'Failed to post the notice.' }, { status: 500 })
  return NextResponse.json({ notice: data }, { status: 201 })
}

export async function DELETE(req: NextRequest) {
  const session = await getSession(req)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canTakeDown(session)) return NextResponse.json({ error: 'Only the owner or manager can remove notices.' }, { status: 403 })

  const supabase = createClient()
  const { error } = await supabase.from('announcements').update({ active: false }).eq('active', true)
  if (error) return NextResponse.json({ error: 'Failed to remove the notice.' }, { status: 500 })
  return NextResponse.json({ success: true })
}
