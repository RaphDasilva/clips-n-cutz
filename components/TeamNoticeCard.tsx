'use client'

import { useCallback, useEffect, useState } from 'react'

interface Notice { id: string; message: string; created_at: string; users?: { name: string } | null }

// Post a notice to every staff member's dashboard. One notice is live
// at a time; posting a new one replaces it. Used on both the manager
// and owner Team pages.
export default function TeamNoticeCard() {
  const [notice, setNotice]   = useState<Notice | null>(null)
  const [draft, setDraft]     = useState('')
  const [busy, setBusy]       = useState(false)
  const [error, setError]     = useState('')
  const [loaded, setLoaded]   = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/announcements')
    if (res.ok) {
      const j = await res.json() as { notice: Notice | null }
      setNotice(j.notice)
    }
    setLoaded(true)
  }, [])

  useEffect(() => { load() }, [load])

  async function post(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if (!draft.trim()) { setError('Write the notice first.'); return }
    setBusy(true)
    try {
      const res = await fetch('/api/announcements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: draft.trim() }),
      })
      const j = await res.json()
      if (!res.ok) { setError(j.error ?? 'Failed to post the notice.'); return }
      setDraft('')
      load()
    } catch {
      setError('Connection error. Try again.')
    } finally {
      setBusy(false)
    }
  }

  async function takeDown() {
    if (!confirm('Take down the current notice? Staff will stop seeing it.')) return
    setBusy(true)
    try {
      const res = await fetch('/api/announcements', { method: 'DELETE' })
      if (res.ok) load()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5 mb-6">
      <h2 className="text-[var(--text-muted)] text-xs font-semibold uppercase tracking-wider mb-1">Team Notice</h2>
      <p className="text-[var(--text-faint)] text-[11px] mb-4">
        Shows as a banner on every staff member&rsquo;s dashboard until you take it down or replace it.
      </p>

      {!loaded ? (
        <div className="h-16 bg-[var(--elevated)] rounded-lg animate-pulse" />
      ) : notice ? (
        <div className="bg-sky-500/5 border border-sky-500/30 rounded-xl px-4 py-3.5 mb-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[var(--text)] text-sm whitespace-pre-wrap">{notice.message}</p>
              <p className="text-[var(--text-faint)] text-[11px] mt-1.5">
                Posted {new Date(notice.created_at).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' })}
                {notice.users?.name ? ` by ${notice.users.name}` : ''} · currently live
              </p>
            </div>
            <button onClick={takeDown} disabled={busy}
              className="text-[var(--text-muted)] hover:text-red-400 text-xs flex-shrink-0 disabled:opacity-40">
              Take down
            </button>
          </div>
        </div>
      ) : null}

      <form onSubmit={post}>
        <textarea
          value={draft}
          onChange={e => setDraft(e.target.value)}
          maxLength={500}
          rows={3}
          placeholder={notice ? 'Write a new notice — it will replace the current one…' : 'e.g. The app had a technical issue earlier today. It is fixed now — please re-enter anything that did not save.'}
          className="input w-full resize-none" />
        <div className="flex items-center justify-between gap-3 mt-3">
          {error ? <p className="text-red-400 text-xs">{error}</p> : <span className="text-[var(--text-faint)] text-[11px]">{draft.length}/500</span>}
          <button type="submit" disabled={busy || !draft.trim()}
            className="bg-[var(--text)] text-[var(--bg)] font-semibold px-5 py-2.5 rounded-xl text-sm disabled:opacity-40 hover:bg-[var(--text-muted)] transition-all">
            {busy ? 'Posting…' : notice ? 'Replace Notice' : 'Post Notice'}
          </button>
        </div>
      </form>
    </div>
  )
}
