'use client'
import { useState, useRef, useEffect } from 'react'

const TOOL_LABELS = {
  scan_sourcing: 'Scanning sourcing hubs',
  tariff_lookup: 'Looking up tariff',
  trade_risk: 'Scoring lane risk',
  sanctions_check: 'Screening sanctions lists',
  supply_chain_incidents: 'Checking disruptions',
  news_headlines: 'Reading headlines',
  commodity_prices: 'Fetching commodity prices',
  fx_rates: 'Fetching FX rates',
}

const SUGGESTIONS = [
  'Where should I source neodymium magnets, and is the top supplier sanctioned?',
  'What are the biggest supply chain disruptions right now?',
  'Duty and lane risk for stamped steel brackets from China to the US',
]

export default function AgentPanel() {
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const endRef = useRef(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, busy, open])

  async function send(text) {
    const content = (text ?? input).trim()
    if (!content || busy) return
    const next = [...messages, { role: 'user', content }]
    setMessages(next)
    setInput('')
    setBusy(true)
    try {
      const res = await fetch('/api/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: next.map(m => ({ role: m.role, content: m.content })) }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMessages([...next, { role: 'assistant', content: data.error || 'Something went wrong.', error: true }])
      } else {
        setMessages([...next, { role: 'assistant', content: data.reply, steps: data.steps }])
      }
    } catch {
      setMessages([...next, { role: 'assistant', content: 'Network error. Please retry.', error: true }])
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {!open && (
        <button
          onClick={() => setOpen(true)}
          aria-label="Open NAUTILUS Assistant"
          className="fixed bottom-6 right-6 z-[60] flex items-center gap-2 rounded-full bg-sky-400 px-5 py-3 text-sm font-bold text-slate-950 shadow-[0_0_24px_rgba(56,189,248,0.6)] ring-2 ring-sky-200/60 transition hover:scale-105 hover:bg-sky-300"
        >
          <span aria-hidden="true" className="inline-block h-2 w-2 animate-pulse rounded-full bg-slate-950" />
          ASK NAUTILUS
        </button>
      )}
      {open && (
        <div className="fixed bottom-6 right-6 z-[60] flex h-[32rem] max-h-[80vh] w-[22rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-white/10 bg-slate-950/95 shadow-2xl backdrop-blur">
          <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
            <span className="font-mono text-xs text-sky-300">NAUTILUS ASSISTANT</span>
            <button onClick={() => setOpen(false)} aria-label="Close assistant" className="text-slate-400 hover:text-white">
              ×
            </button>
          </div>
          <div className="flex-1 space-y-3 overflow-y-auto px-3 py-3 text-xs text-slate-200">
            {messages.length === 0 && (
              <div className="space-y-2">
                <p className="text-slate-400">Ask me to search the terminal for you. I can check sourcing hubs, tariffs, lane risk, sanctions, disruptions, commodity prices and FX.</p>
                {SUGGESTIONS.map(s => (
                  <button key={s} onClick={() => send(s)} className="block w-full rounded border border-white/10 px-2 py-1.5 text-left text-slate-300 hover:border-sky-400/40">
                    {s}
                  </button>
                ))}
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className={m.role === 'user' ? 'text-right' : ''}>
                {m.steps?.length > 0 && (
                  <div className="mb-1 space-y-0.5 text-[10px] font-mono text-slate-500">
                    {m.steps.map((s, k) => (
                      <div key={k}>{s.ok ? '✓' : '✗'} {TOOL_LABELS[s.tool] || s.tool}</div>
                    ))}
                  </div>
                )}
                <div
                  className={`inline-block max-w-full whitespace-pre-wrap rounded-lg px-2.5 py-1.5 text-left ${
                    m.role === 'user' ? 'bg-sky-500/20 text-sky-100' : m.error ? 'bg-red-500/10 text-red-300' : 'bg-white/5'
                  }`}
                >
                  {m.content}
                </div>
              </div>
            ))}
            {busy && <div className="font-mono text-[10px] text-slate-500">Working on it...</div>}
            <div ref={endRef} />
          </div>
          <form
            onSubmit={e => { e.preventDefault(); send() }}
            className="flex gap-2 border-t border-white/10 p-2"
          >
            <input
              value={input}
              onChange={e => setInput(e.target.value)}
              maxLength={500}
              placeholder="Ask about a part, supplier or lane"
              className="flex-1 rounded border border-white/10 bg-black/40 px-2 py-1.5 text-xs text-white outline-none focus:border-sky-400/50"
            />
            <button disabled={busy || !input.trim()} className="rounded bg-sky-500/80 px-3 text-xs text-black disabled:opacity-40">
              Send
            </button>
          </form>
          <p className="px-3 pb-2 text-[9px] text-slate-600">AI answers use terminal data; verify before acting.</p>
        </div>
      )}
    </>
  )
}
