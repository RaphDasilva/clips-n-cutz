'use client'

import { useEffect, useState } from 'react'
import { useClientMask } from '@/lib/demo-mode'

// Owner's change history ("who changed what") — reads /api/owner/activity.

interface Entry {
  id:         string
  created_at: string
  actor_name: string | null
  actor_role: string | null
  action:     string
  staff_name: string | null
  summary:    string
  flagged:    boolean
}

const FILTERS: { key: string; label: string }[] = [
  { key: 'all',        label: 'All' },
  { key: 'flagged',    label: 'Worth a look' },
  { key: 'attendance', label: 'Attendance' },
  { key: 'penalty',    label: 'Penalties' },
  { key: 'advance',    label: 'Advances' },
  { key: 'payout',     label: 'Payouts' },
  { key: 'staff',      label: 'Staff accounts' },
  { key: 'bank',       label: 'Bank details' },
  { key: 'security',   label: 'Security' },
]

const CATEGORY: Record<string, { label: string; dot: string }> = {
  attendance: { label: 'Attendance',    dot: 'bg-sky-500' },
  penalty:    { label: 'Penalty',       dot: 'bg-red-500' },
  advance:    { label: 'Advance',       dot: 'bg-amber-500' },
  payout:     { label: 'Payout',        dot: 'bg-emerald-500' },
  staff:      { label: 'Staff account', dot: 'bg-violet-500' },
  visit:      { label: 'Visit',         dot: 'bg-gray-400' },
  bank:       { label: 'Bank details',  dot: 'bg-orange-500' },
  security:   { label: 'Security',      dot: 'bg-red-600' },
}

function queryFor(filter: string, before?: string | null): string {
  const p = new URLSearchParams({ limit: '50' })
  if (filter === 'flagged') p.set('flagged', '1')
  else if (filter !== 'all') p.set('category', filter)
  if (before) p.set('before', before)
  return `/api/owner/activity?${p.toString()}`
}

function dayLabel(iso: string): string {
  const d     = new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' })
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' })
  const yest  = new Date(Date.now() - 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' })
  if (d === today) return 'Today'
  if (d === yest)  return 'Yesterday'
  return new Date(iso).toLocaleDateString('en-NG', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Lagos' })
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Africa/Lagos' })
}

export function ActivityLog() {
  const mask = useClientMask()
  const [filter, setFilter]         = useState('all')
  const [entries, setEntries]       = useState<Entry[]>([])
  const [nextBefore, setNextBefore] = useState<string | null>(null)
  const [loading, setLoading]       = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError]           = useState('')

  useEffect(() => {
    let cancelled = false
    fetch(queryFor(filter))
      .then(async res => {
        const j = await res.json().catch(() => ({}))
        if (cancelled) return
        if (!res.ok) { setError(j.error ?? 'Failed to load the change history.'); setEntries([]); setNextBefore(null) }
        else { setError(''); setEntries(j.entries ?? []); setNextBefore(j.nextBefore ?? null) }
      })
      .catch(() => { if (!cancelled) setError('Could not reach the server.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [filter])

  function pick(key: string) {
    if (key === filter) return
    setLoading(true)
    setFilter(key)
  }

  async function loadMore() {
    if (!nextBefore) return
    setLoadingMore(true)
    try {
      const res = await fetch(queryFor(filter, nextBefore))
      const j   = await res.json().catch(() => ({}))
      if (res.ok) {
        setEntries(prev => [...prev, ...(j.entries ?? [])])
        setNextBefore(j.nextBefore ?? null)
      }
    } finally {
      setLoadingMore(false)
    }
  }

  // Group by Lagos day, newest first
  const groups: { day: string; items: Entry[] }[] = []
  for (const e of entries) {
    const day = dayLabel(e.created_at)
    const last = groups[groups.length - 1]
    if (last && last.day === day) last.items.push(e)
    else groups.push({ day, items: [e] })
  }

  return (
    <div>
      <div className="flex flex-wrap gap-1.5 mb-5">
        {FILTERS.map(f => (
          <button key={f.key} onClick={() => pick(f.key)}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${
              filter === f.key
                ? 'bg-[var(--text)] text-[var(--bg)] border-[var(--text)]'
                : f.key === 'flagged'
                  ? 'text-amber-500 border-amber-500/40 hover:bg-amber-500/10'
                  : 'text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
            }`}>
            {f.key === 'flagged' ? '⚑ ' : ''}{f.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="space-y-2">
          {[0, 1, 2, 3, 4].map(i => <div key={i} className="bg-[var(--card)] border border-[var(--border)] rounded-xl h-16 animate-pulse" />)}
        </div>
      ) : error ? (
        <div className="bg-[var(--card)] border border-red-500/40 rounded-2xl px-6 py-10 text-center">
          <p className="text-red-400 text-sm">{error}</p>
        </div>
      ) : entries.length === 0 ? (
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-2xl px-6 py-16 text-center">
          <p className="text-[var(--text-faint)] text-sm">
            {filter === 'flagged' ? 'Nothing that needs your attention.' : 'No changes recorded yet.'}
          </p>
          <p className="text-[var(--text-faint)] text-xs mt-1">Changes are recorded from now on — older ones aren&apos;t in this list.</p>
        </div>
      ) : (
        <div className="space-y-6">
          {groups.map(g => (
            <div key={g.day}>
              <p className="text-[var(--text-dim)] text-[11px] font-semibold uppercase tracking-wider mb-2">{g.day}</p>
              <div className="bg-[var(--card)] border border-[var(--border)] rounded-2xl divide-y divide-[var(--border)] overflow-hidden">
                {g.items.map(e => {
                  const cat = CATEGORY[e.action.split('.')[0]] ?? { label: 'Other', dot: 'bg-gray-400' }
                  return (
                    <div key={e.id} className={`flex gap-3 px-4 py-3 ${e.flagged ? 'border-l-2 border-l-amber-500 bg-amber-500/[0.03]' : 'border-l-2 border-l-transparent'}`}>
                      <div className="pt-1.5 flex-shrink-0">
                        <span className={`block w-2 h-2 rounded-full ${cat.dot}`} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-0.5">
                          {e.staff_name && (
                            <span className="text-[var(--text)] text-sm font-semibold">{mask.name(e.staff_name)}</span>
                          )}
                          <span className="text-[var(--text-dim)] text-[10px] font-semibold uppercase tracking-wider">{cat.label}</span>
                          {e.flagged && (
                            <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-500">Check</span>
                          )}
                        </div>
                        <p className="text-[var(--text-muted)] text-sm leading-snug break-words">{e.summary}</p>
                        <p className="text-[var(--text-faint)] text-[11px] mt-1">
                          {timeLabel(e.created_at)} · by {e.actor_name ?? 'System'}{e.actor_role && e.actor_role !== 'system' ? ` (${e.actor_role})` : ''}
                        </p>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          ))}

          {nextBefore && (
            <div className="text-center">
              <button onClick={loadMore} disabled={loadingMore}
                className="text-xs font-semibold px-4 py-2 rounded-lg border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] disabled:opacity-40">
                {loadingMore ? 'Loading…' : 'Load older changes'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
