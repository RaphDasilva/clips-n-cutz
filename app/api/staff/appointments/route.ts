import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { verifySessionToken, SESSION_COOKIE } from '@/lib/auth-server'
import { sendMessage } from '@/lib/messaging'
import type { Service, Client } from '@/types/database'

interface NewAppt { id: string; scheduled_at: string }

// Staff books their own appointment. The created appointment is
// pinned to the staff member who booked it via appointments.staff_id,
// so it shows up on their dashboard and check-in defaults to them.
export async function POST(req: NextRequest) {
  const token   = req.cookies.get(SESSION_COOKIE.name)?.value
  const session = token ? await verifySessionToken(token) : null
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (session.role !== 'staff') {
    return NextResponse.json({ error: 'Only staff can book through this endpoint.' }, { status: 403 })
  }

  const body        = await req.json()
  const clientName  = (body.clientName  ?? '').trim() as string
  const clientPhone = (body.clientPhone ?? '').trim() as string
  const serviceIds  = (body.serviceIds  ?? [])        as string[]
  const date        = (body.date        ?? '').trim() as string
  const timeValue   = (body.timeValue   ?? '').trim() as string
  const timeLabel   = (body.timeLabel   ?? '').trim() as string

  if (!clientName || !clientPhone || !serviceIds.length || !date || !timeValue) {
    return NextResponse.json({ error: 'Client name, phone, date, time and at least one service are required.' }, { status: 400 })
  }

  const supabase = createClient()

  const { data: services } = await supabase
    .from('services')
    .select('*')
    .in('id', serviceIds) as { data: Service[] | null; error: unknown }

  // Every chosen service must exist and still be on the menu
  const uniqueIds = new Set(serviceIds)
  if (!services?.length || services.length !== uniqueIds.size || services.some(s => !s.is_active)) {
    return NextResponse.json({ error: 'One of the chosen services is no longer available. Refresh and try again.' }, { status: 400 })
  }

  // Upsert client by phone
  const { data: existing } = await supabase
    .from('clients').select('*').eq('phone', clientPhone).single() as { data: Client | null; error: unknown }

  let client: Client
  if (existing) {
    client = existing
  } else {
    const { data: newClient, error: clientErr } = await supabase
      .from('clients').insert({ name: clientName, phone: clientPhone }).select().single() as { data: Client | null; error: unknown }
    if (clientErr || !newClient) return NextResponse.json({ error: 'Failed to create client.' }, { status: 500 })
    client = newClient
  }

  const scheduledAt = `${date}T${timeValue}:00+01:00`
  const { data: appt, error: apptErr } = await supabase
    .from('appointments')
    .insert({
      client_id:    client.id,
      staff_id:     session.id,
      scheduled_at: scheduledAt,
      status:       'confirmed',
      source:       'phone',
    })
    .select().single() as { data: NewAppt | null; error: unknown }

  if (apptErr || !appt) return NextResponse.json({ error: 'Failed to create appointment.' }, { status: 500 })

  await supabase.from('appointment_services').insert(
    serviceIds.map(service_id => ({ appointment_id: appt.id, service_id }))
  )

  const displayDate = new Date(`${date}T12:00:00+01:00`).toLocaleDateString('en-NG', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Lagos',
  })
  const serviceNames = services.map((s: Service) => s.name).join(', ')
  const firstName    = clientName.split(' ')[0]

  const msg = [
    `Hi ${firstName}! ✂️`,
    ``,
    `Your appointment at *Clips N'Cutz* is confirmed.`,
    ``,
    `📅 ${displayDate}`,
    `⏰ ${timeLabel || timeValue}`,
    `✂️ ${serviceNames}`,
    `👤 With ${session.name}`,
    ``,
    `We'll see you then! Reply if you need to reschedule.`,
    ``,
    `_Clips N'Cutz Unisex Salon, Lagos_`,
  ].join('\n')

  const sid = await sendMessage(clientPhone, msg)
  await supabase.from('whatsapp_messages').insert({
    to_phone:               clientPhone,
    message_type:           'booking_confirmation',
    body:                   msg,
    related_appointment_id: appt.id,
    twilio_sid:             sid ?? undefined,
    status:                 sid ? 'sent' : 'failed',
    sent_at:                new Date().toISOString(),
  })

  return NextResponse.json({ success: true, appointmentId: appt.id })
}
