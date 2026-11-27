'use client'

import { useEffect, useState, useCallback } from 'react'
import { getSession } from '@/lib/auth'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useClientMask } from '@/lib/demo-mode'

interface ServiceEntry {
  commission_ngn: number
  price_ngn: number
  material_cost_ngn: number
  created_at: string
  services: { name: string } | null
  visits: { visit_date: string; clients: { name: string } | null } | null
}

interface Appointment {
  id: string
  scheduled_at: string
  status: string
  clients: { name: string } | null
}

interface TodayData {
  todayEarnings: number
  todayCommission: number
  todayTips: number
  todayServices: number
  services: ServiceEntry[]
  appointments: Appointment[]
  todayPenalty: number
  todayAttStatus: string | null
  todayCheckedInAt: string | null
  checkinStatus: 'pending' | 'confirmed' | 'dismissed' | null
  bankMissing: boolean
}

// What's-new banner currently in rotation. Bump the key when a new
// feature is announced — each staff dismisses the new one once.
const ANNOUNCEMENT_KEY = 'cnc_seen_announcement_v1_book'

// Mon-Sat: 6:30am – 1:00pm  |  Sunday: 10:00am – 2:00pm
function getCheckinWindow(): { open: boolean; reason: string } {
  const lagosStr  = new Date().toLocaleTimeString('en-GB', {
    timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit', hour12: false,
  })
  const [h, m] = lagosStr.split(':').map(Number)
  const mins   = h * 60 + m

  const lagosDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' })
  const isSunday  = new Date(lagosDate + 'T12:00:00').getDay() === 0

  if (isSunday) {
    if (mins < 10 * 60)  return { open: false, reason: 'Check-in opens at 10:00am' }
    if (mins > 14 * 60)  return { open: false, reason: 'Check-in closed for today' }
    return { open: true, reason: '' }
  }
  if (mins < 6 * 60 + 30) return { open: false, reason: 'Check-in opens at 6:30am' }
  if (mins > 15 * 60)     return { open: false, reason: 'Check-in closed for today' }
  return { open: true, reason: '' }
}

function fmtTime(t: string) {
  // t is HH:MM or HH:MM:SS
  const [h, m] = t.split(':').map(Number)
  const suffix = h >= 12 ? 'pm' : 'am'
  const h12    = h % 12 || 12
  return `${h12}:${String(m).padStart(2, '0')}${suffix}`
}

const STATUS_STYLES: Record<string, string> = {
  confirmed: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
  completed: 'bg-[var(--border)] text-[var(--text-muted)] border-[var(--border-strong)]',
  pending:   'bg-amber-500/10 text-amber-400 border-amber-500/20',
  cancelled: 'bg-red-500/10 text-red-400 border-red-500/20',
}

function fmt12h(iso: string) {
  return new Date(iso).toLocaleTimeString('en-NG', {
    hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Africa/Lagos',
  })
}

function fmtNaira(n: number) { return `₦${n.toLocaleString('en-NG')}` }

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'
}

interface PayoutPending {
  commission_ngn:     number
  tips_ngn:           number
  penalty_ngn:        number
  manual_penalty_ngn: number
  advance_ngn:        number
  penalty_carry_ngn?: number
  total_ngn:          number
  alreadyPaid:        { paid_at: string; paid_amount_ngn: number | null } | null
}

interface AdvanceLine {
  id: string
  amount_ngn: number
  remaining_ngn?: number
  this_week_ngn?: number
  weekly_cap_ngn?: number | null
  reason: string | null
  given_at: string
}
interface ManualPenaltyLine  { id: string; amount_ngn: number; reason: string;        given_at: string }

interface PayoutHistoryRow {
  week_start: string
  week_end:   string
  total_ngn:  number
  paid_at:    string
  paid_amount_ngn: number | null
}

interface NextPayoutResp {
  weekStart:       string
  weekEnd:         string
  pending:         PayoutPending
  advances:        AdvanceLine[]
  manualPenalties: ManualPenaltyLine[]
  history:         PayoutHistoryRow[]
}

export default function StaffHome() {
  const router = useRouter()
  const mask = useClientMask()
  const [user, setUser]             = useState<{ name: string; id: string } | null>(null)
  const [data, setData]             = useState<TodayData | null>(null)
  const [payout, setPayout]         = useState<NextPayoutResp | null>(null)
  const [notice, setNotice]         = useState<{ message: string; created_at: string } | null>(null)
  const [loading, setLoading]       = useState(true)
  const [checkingIn, setCheckingIn] = useState(false)
  const [window_, setWindow_]       = useState(getCheckinWindow)
  const [showBookAnnouncement, setShowBookAnnouncement] = useState(false)

  useEffect(() => {
    try {
      setShowBookAnnouncement(localStorage.getItem(ANNOUNCEMENT_KEY) !== '1')
    } catch { /* private mode, just hide */ }
  }, [])

  function dismissBookAnnouncement() {
    try { localStorage.setItem(ANNOUNCEMENT_KEY, '1') } catch { /* ignore */ }
    setShowBookAnnouncement(false)
  }

  const load = useCallback(async () => {
    const session = getSession()
    if (!session) { router.replace('/login'); return }
    setUser({ name: session.name, id: session.id })
    const [todayRes, payoutRes, noticeRes] = await Promise.all([
      fetch(`/api/staff/today?staffId=${session.id}`),
      fetch('/api/staff/next-payout'),
      fetch('/api/announcements'),
    ])
    if (todayRes.ok) setData(await todayRes.json())
    if (payoutRes.ok) setPayout(await payoutRes.json())
    if (noticeRes.ok) {
      const j = await noticeRes.json() as { notice: { message: string; created_at: string } | null }
      setNotice(j.notice)
    }
    setLoading(false)
  }, [router])

  useEffect(() => { load() }, [load])

  // Refresh window state every minute (in case the window opens/closes while page is open)
  useEffect(() => {
    const id = setInterval(() => setWindow_(getCheckinWindow()), 60_000)
    return () => clearInterval(id)
  }, [])

  // Auto-poll every 12 seconds while waiting for manager confirmation
  useEffect(() => {
    if (data?.checkinStatus !== 'pending' || !user) return
    const id = setInterval(async () => {
      const res = await fetch(`/api/staff/today?staffId=${user.id}`)
      if (res.ok) setData(await res.json())
    }, 12_000)
    return () => clearInterval(id)
  }, [data?.checkinStatus, user])

  async function checkIn() {
    if (!user) return
    setCheckingIn(true)
    await fetch('/api/staff/checkin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: user.id }),
    })
    setCheckingIn(false)
    const res = await fetch(`/api/staff/today?staffId=${user.id}`)
    if (res.ok) setData(await res.json())
  }

  const today = new Date().toLocaleDateString('en-NG', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Lagos',
  })

  const firstName = user?.name.split(' ')[0] ?? ''

  return (
    <div className="px-6 lg:px-10 py-8 max-w-3xl mx-auto">

      {/* Header */}
      <div className="mb-8">
        <p className="text-[var(--text-dim)] text-sm mb-1">{today}</p>
        <h1 className="text-[var(--text)] text-2xl font-bold tracking-tight">
          Good {greeting()}, {mask.name(firstName).split(' ')[0]}
        </h1>
      </div>

      {/* Team notice from the manager/owner */}
      {!loading && notice && (
        <div className="mb-4 bg-sky-500/10 border border-sky-500/30 rounded-xl px-4 py-3.5">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center flex-shrink-0">
              <svg className="w-4 h-4 text-sky-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M10.34 15.84c-.688-.06-1.386-.09-2.09-.09H7.5a4.5 4.5 0 110-9h.75c.704 0 1.402-.03 2.09-.09m0 9.18c.253.962.584 1.892.985 2.783.247.55.06 1.21-.463 1.511l-.657.38c-.551.318-1.26.117-1.527-.461a20.845 20.845 0 01-1.44-4.282m3.102.069a18.03 18.03 0 01-.59-4.59c0-1.586.205-3.124.59-4.59m0 9.18a23.848 23.848 0 018.835 2.535M10.34 6.66a23.847 23.847 0 008.835-2.535m0 0A23.74 23.74 0 0018.795 3m.38 1.125a23.91 23.91 0 011.014 5.395m-1.014 8.855c-.118.38-.245.754-.38 1.125m.38-1.125a23.91 23.91 0 001.014-5.395m0-3.46c.495.413.811 1.035.811 1.73 0 .695-.316 1.317-.811 1.73" />
              </svg>
            </div>
            <div className="min-w-0">
              <p className="text-sky-400 text-xs font-semibold uppercase tracking-wider">Notice</p>
              <p className="text-[var(--text)] text-sm mt-1 whitespace-pre-wrap">{notice.message}</p>
              <p className="text-[var(--text-faint)] text-[11px] mt-1.5">
                {new Date(notice.created_at).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' })}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Bank-missing reminder — auto-disappears when bank info is added */}
      {!loading && data?.bankMissing && (
        <Link href="/dashboard/staff/settings"
          className="block mb-4 bg-amber-500/10 border border-amber-500/30 rounded-xl px-4 py-3.5 hover:bg-amber-500/15 transition-colors">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center flex-shrink-0">
                <svg className="w-4 h-4 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 8.25h19.5M2.25 9h19.5m-16.5 5.25h6m-6 2.25h3m-3.75 3h15a2.25 2.25 0 002.25-2.25V6.75A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25v10.5A2.25 2.25 0 004.5 19.5z" />
                </svg>
              </div>
              <div className="min-w-0">
                <p className="text-amber-400 text-sm font-semibold">Add your bank account</p>
                <p className="text-amber-400/80 text-xs mt-0.5">So this Sunday&rsquo;s payout can reach you. Tap to open Settings.</p>
              </div>
            </div>
            <svg className="w-4 h-4 text-amber-400/60 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
            </svg>
          </div>
        </Link>
      )}

      {/* What's new — dismissible per staff */}
      {!loading && showBookAnnouncement && (
        <div className="mb-4 bg-[var(--accent)]/5 border border-[var(--accent)]/30 rounded-xl px-4 py-3.5 flex items-center justify-between gap-3">
          <Link href="/dashboard/staff/book" className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-9 h-9 rounded-lg bg-[var(--accent)]/10 border border-[var(--accent)]/30 flex items-center justify-center flex-shrink-0">
              <svg className="w-4 h-4 text-[var(--accent)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" />
              </svg>
            </div>
            <div className="min-w-0">
              <p className="text-[var(--accent)] text-sm font-semibold">New: book clients yourself</p>
              <p className="text-[var(--text-dim)] text-xs mt-0.5">Tap <span className="text-[var(--text)]">Book</span> in the sidebar to schedule an appointment — it&rsquo;s pinned to you.</p>
            </div>
          </Link>
          <button onClick={dismissBookAnnouncement}
            aria-label="Dismiss"
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] transition-colors flex-shrink-0">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {/* Penalty notice */}
      {!loading && (data?.todayPenalty ?? 0) > 0 && (
        <div className="bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3.5 mb-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <svg className="w-4 h-4 text-red-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
            </svg>
            <div>
              <p className="text-red-400 text-sm font-semibold">
                {data?.todayAttStatus === 'absent' ? 'Marked absent today' : 'Late arrival today'}
              </p>
              <p className="text-red-400/70 text-xs mt-0.5">
                ₦{(data?.todayPenalty ?? 0).toLocaleString('en-NG')} penalty recorded
              </p>
            </div>
          </div>
          <span className="text-red-400 font-bold text-sm tabular-nums flex-shrink-0">
            -{fmtNaira(data?.todayPenalty ?? 0)}
          </span>
        </div>
      )}

      {/* Check-in card */}
      {!loading && (
        <>
          {/* Already confirmed — green badge */}
          {data?.todayAttStatus && data.todayAttStatus !== 'absent' && (
            <div className="bg-emerald-500/5 border border-emerald-500/20 rounded-xl px-4 py-3.5 mb-4 flex items-center gap-3">
              <svg className="w-4 h-4 text-emerald-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              <div>
                <p className="text-emerald-400 text-sm font-semibold">
                  Checked in {data.todayCheckedInAt ? `at ${fmtTime(data.todayCheckedInAt)}` : ''}
                </p>
                <p className="text-[var(--text-dim)] text-xs mt-0.5">
                  {data.todayAttStatus === 'on_time' ? 'On time — no penalty' : `Late — ₦${data.todayPenalty.toLocaleString('en-NG')} deducted`}
                </p>
              </div>
            </div>
          )}

          {/* No record yet — show check-in button or pending state */}
          {data?.todayAttStatus === null && (
            <div className={`rounded-xl border px-4 py-4 mb-4 ${
              data.checkinStatus === 'pending'
                ? 'bg-amber-500/5 border-amber-500/20'
                : 'bg-[var(--card)] border-[var(--border)]'
            }`}>
              {data.checkinStatus === 'pending' ? (
                /* State 3: waiting — auto-polls every 12s */
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse flex-shrink-0" />
                    <div>
                      <p className="text-amber-400 text-sm font-semibold">Waiting for confirmation…</p>
                      <p className="text-[var(--text-dim)] text-xs mt-0.5">Cajetan will confirm when he sees you</p>
                    </div>
                  </div>
                  <button onClick={load} className="text-[var(--text-faint)] text-xs hover:text-[var(--text)] transition-colors">
                    Refresh
                  </button>
                </div>
              ) : window_.open ? (
                /* State 2: window open — show button */
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[var(--text)] text-sm font-semibold">Ready to check in?</p>
                    <p className="text-[var(--text-dim)] text-xs mt-0.5">Tap when you arrive at the salon</p>
                  </div>
                  <button
                    onClick={checkIn}
                    disabled={checkingIn}
                    className="bg-[var(--text)] text-[var(--bg)] font-semibold text-sm px-5 py-2.5 rounded-xl hover:bg-[var(--text-muted)] active:scale-[0.98] transition-all disabled:opacity-40"
                  >
                    {checkingIn ? 'Sending…' : 'Check In'}
                  </button>
                </div>
              ) : (
                /* State 1: outside window — disabled */
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[var(--text-dim)] text-sm font-medium">{window_.reason}</p>
                    <p className="text-[var(--text-faint)] text-xs mt-0.5">Mon–Sat: 6:30am – 3:00pm · Sunday: 10:00am – 2:00pm</p>
                  </div>
                  <button disabled
                    className="bg-[var(--elevated)] text-[var(--text-faint)] font-semibold text-sm px-5 py-2.5 rounded-xl cursor-not-allowed border border-[var(--border-strong)]">
                    Check In
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Today's earnings hero */}
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-2xl p-6 mb-6">
        {loading ? (
          <div className="animate-pulse space-y-2">
            <div className="h-3 w-24 bg-[var(--border-strong)] rounded" />
            <div className="h-9 w-40 bg-[var(--border-strong)] rounded" />
            <div className="h-3 w-32 bg-[var(--border-strong)] rounded" />
          </div>
        ) : (
          <>
            <p className="text-[var(--text-muted)] text-xs font-medium uppercase tracking-wider mb-2">Your earnings today</p>
            <p className="text-[var(--text)] text-4xl font-bold tracking-tight tabular-nums">
              {fmtNaira(data?.todayEarnings ?? 0)}
            </p>
            <div className="mt-4 pt-4 border-t border-[var(--border)] grid grid-cols-2 gap-3">
              <div>
                <p className="text-[var(--text-dim)] text-xs mb-1">Commission</p>
                <p className="text-[var(--text)] text-base font-semibold tabular-nums">{fmtNaira(data?.todayCommission ?? 0)}</p>
              </div>
              <div>
                <p className="text-[var(--text-dim)] text-xs mb-1">Tips</p>
                <p className={`text-base font-semibold tabular-nums ${(data?.todayTips ?? 0) > 0 ? 'text-[var(--accent)]' : 'text-[var(--text-faint)]'}`}>
                  {fmtNaira(data?.todayTips ?? 0)}
                </p>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Two stat mini-cards */}
      {!loading && (
        <div className="grid grid-cols-2 gap-3 mb-8">
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4">
            <p className="text-[var(--text-muted)] text-xs font-medium uppercase tracking-wider mb-2">Services done</p>
            <p className="text-[var(--text)] text-2xl font-bold">{data?.todayServices ?? 0}</p>
          </div>
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4">
            <p className="text-[var(--text-muted)] text-xs font-medium uppercase tracking-wider mb-2">Appointments</p>
            <p className="text-[var(--text)] text-2xl font-bold">{data?.appointments.length ?? 0}</p>
          </div>
        </div>
      )}

      {/* Today's Appointments */}
      {!loading && (data?.appointments.length ?? 0) > 0 && (
        <section className="mb-8">
          <h2 className="text-[var(--text-dim)] text-xs font-semibold uppercase tracking-wider mb-4">Your Appointments Today</h2>
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden divide-y divide-[var(--border)]">
            {data!.appointments.map((a) => (
              <div key={a.id} className="flex items-center justify-between px-4 py-3.5">
                <div>
                  <p className="text-[var(--text)] text-sm font-medium">{mask.name(a.clients?.name)}</p>
                  <p className="text-[var(--text-dim)] text-xs mt-0.5">{fmt12h(a.scheduled_at)}</p>
                </div>
                <span className={`text-[11px] font-medium px-2.5 py-1 rounded-full border capitalize ${
                  STATUS_STYLES[a.status] ?? STATUS_STYLES.pending
                }`}>
                  {a.status.replace('_', ' ')}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Services done today */}
      {!loading && (data?.services.length ?? 0) > 0 && (
        <section className="mb-8">
          <h2 className="text-[var(--text-dim)] text-xs font-semibold uppercase tracking-wider mb-4">Services Completed Today</h2>
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden divide-y divide-[var(--border)]">
            {data!.services.map((s, i) => (
              <div key={i} className="flex items-center justify-between px-4 py-3.5">
                <div>
                  <p className="text-[var(--text)] text-sm font-medium">{s.services?.name ?? '—'}</p>
                  <p className="text-[var(--text-dim)] text-xs mt-0.5">
                    {mask.name(s.visits?.clients?.name, 'Unknown client')} · {fmt12h(s.created_at)}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[var(--accent)] text-sm font-semibold tabular-nums">
                    {fmtNaira(s.commission_ngn)}
                  </p>
                  {s.material_cost_ngn > 0 ? (
                    <p className="text-[var(--text-faint)] text-[11px] tabular-nums leading-tight">
                      30% of {fmtNaira(s.price_ngn - s.material_cost_ngn)} service<br />
                      <span className="text-[var(--text-faint)]">{fmtNaira(s.material_cost_ngn)} product → salon</span>
                    </p>
                  ) : (
                    <p className="text-[var(--text-faint)] text-xs tabular-nums">of {fmtNaira(s.price_ngn)}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Empty state */}
      {!loading && data?.todayServices === 0 && data?.appointments.length === 0 && (
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-2xl px-4 py-12 text-center">
          <p className="text-[var(--text-dim)] text-sm">Nothing recorded yet today.</p>
          <p className="text-[var(--text-faint)] text-sm mt-1">Services will appear here after the manager logs them.</p>
        </div>
      )}

      {/* Next payout */}
      {!loading && payout && (
        <section className="mt-8">
          <h2 className="text-[var(--text-dim)] text-xs font-semibold uppercase tracking-wider mb-3">
            {payout.pending.alreadyPaid ? 'This Week — Paid' : 'Next Payout (Sunday)'}
          </h2>
          <div className={`bg-[var(--card)] border rounded-2xl p-5 ${
            payout.pending.alreadyPaid ? 'border-emerald-500/30' : 'border-[var(--accent)]/30'
          }`}>
            <div className="flex items-end justify-between gap-3 mb-3">
              <div>
                <p className="text-[var(--text-dim)] text-xs mb-1">
                  {new Date(payout.weekStart + 'T12:00:00').toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}
                  {' – '}
                  {new Date(payout.weekEnd + 'T12:00:00').toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}
                </p>
                <p className={`text-3xl font-bold tracking-tight tabular-nums ${
                  payout.pending.alreadyPaid ? 'text-emerald-500' : 'text-[var(--accent)]'
                }`}>
                  {fmtNaira(payout.pending.alreadyPaid?.paid_amount_ngn ?? payout.pending.total_ngn)}
                </p>
              </div>
              {payout.pending.alreadyPaid && (
                <span className="text-xs px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-500 font-medium">
                  ✓ Paid
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs pt-3 border-t border-[var(--border)]">
              <div>
                <p className="text-[var(--text-dim)] text-[10px] uppercase tracking-wider">Commission</p>
                <p className="text-[var(--text)] font-semibold tabular-nums">{fmtNaira(payout.pending.commission_ngn)}</p>
              </div>
              <div>
                <p className="text-[var(--text-dim)] text-[10px] uppercase tracking-wider">Tips</p>
                <p className={`font-semibold tabular-nums ${payout.pending.tips_ngn > 0 ? 'text-emerald-500' : 'text-[var(--text-faint)]'}`}>
                  {payout.pending.tips_ngn > 0 ? fmtNaira(payout.pending.tips_ngn) : '—'}
                </p>
              </div>
              <div>
                <p className="text-[var(--text-dim)] text-[10px] uppercase tracking-wider">Penalty</p>
                {(() => {
                  const total = payout.pending.penalty_ngn + payout.pending.manual_penalty_ngn
                  return (
                    <p className={`font-semibold tabular-nums ${total > 0 ? 'text-red-400' : 'text-[var(--text-faint)]'}`}>
                      {total > 0 ? `-${fmtNaira(total)}` : '—'}
                    </p>
                  )
                })()}
              </div>
              <div>
                <p className="text-[var(--text-dim)] text-[10px] uppercase tracking-wider">Advance</p>
                <p className={`font-semibold tabular-nums ${payout.pending.advance_ngn > 0 ? 'text-amber-400' : 'text-[var(--text-faint)]'}`}>
                  {payout.pending.advance_ngn > 0 ? `-${fmtNaira(payout.pending.advance_ngn)}` : '—'}
                </p>
              </div>
            </div>
            {!payout.pending.alreadyPaid && (payout.pending.penalty_carry_ngn ?? 0) > 0 && (
              <p className="mt-3 text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
                Your penalties are {fmtNaira(payout.pending.penalty_carry_ngn ?? 0)} more than this week&apos;s pay. That amount will carry over to next week.
              </p>
            )}
            {payout.manualPenalties && payout.manualPenalties.length > 0 && (
              <div className="mt-3 pt-3 border-t border-[var(--border)]">
                <p className="text-[var(--text-dim)] text-[10px] uppercase tracking-wider mb-1.5">Manual Penalties This Week</p>
                <div className="space-y-1">
                  {payout.manualPenalties.map(p => (
                    <div key={p.id} className="flex items-center justify-between text-xs">
                      <span className="text-[var(--text-muted)] truncate">
                        {new Date(p.given_at + 'T12:00:00').toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })} · {p.reason}
                      </span>
                      <span className="text-red-400 font-medium tabular-nums">-{fmtNaira(p.amount_ngn)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {payout.advances && payout.advances.length > 0 && (
              <div className="mt-3 pt-3 border-t border-[var(--border)]">
                <p className="text-[var(--text-dim)] text-[10px] uppercase tracking-wider mb-1.5">Outstanding Advances</p>
                <div className="space-y-1">
                  {payout.advances.map(a => {
                    const remaining = a.remaining_ngn ?? a.amount_ngn
                    const thisWeek  = a.this_week_ngn ?? remaining
                    const onPlan    = thisWeek < remaining
                    return (
                      <div key={a.id} className="flex items-center justify-between text-xs">
                        <span className="text-[var(--text-muted)] truncate">
                          {new Date(a.given_at + 'T12:00:00').toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}
                          {a.reason ? ` · ${a.reason}` : ''}
                          {onPlan && <span className="text-[var(--text-faint)]"> · {fmtNaira(thisWeek)} this week</span>}
                        </span>
                        <span className="text-amber-400 font-medium tabular-nums">{fmtNaira(remaining)}</span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

          {payout.history.length > 0 && (
            <div className="mt-4">
              <p className="text-[var(--text-dim)] text-[11px] uppercase tracking-wider mb-2 px-1">Recent Payments</p>
              <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden divide-y divide-[var(--border)]">
                {payout.history.map(h => (
                  <div key={h.week_start} className="flex items-center justify-between px-4 py-3 text-sm">
                    <span className="text-[var(--text-muted)]">
                      {new Date(h.week_start + 'T12:00:00').toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}
                      {' – '}
                      {new Date(h.week_end + 'T12:00:00').toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}
                    </span>
                    <span className="text-emerald-500 font-semibold tabular-nums">{fmtNaira(h.paid_amount_ngn ?? h.total_ngn)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Link to history */}
      <Link href="/dashboard/staff/history"
        className="flex items-center justify-between bg-[var(--card)] border border-[var(--border)] hover:border-[var(--border-strong)] rounded-xl px-5 py-4 transition-colors group mt-6">
        <div>
          <p className="text-[var(--text)] text-sm font-semibold">My Earnings History</p>
          <p className="text-[var(--text-dim)] text-xs mt-0.5">See your weekly and monthly totals</p>
        </div>
        <svg className="w-4 h-4 text-[var(--text-faint)] group-hover:text-[var(--text-muted)] transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
        </svg>
      </Link>
    </div>
  )
}
