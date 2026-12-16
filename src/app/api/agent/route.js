// ============================================================
// NAUTILUS agent -- /api/agent
// The whole idea: an LLM, a loop, and tools.
//   1. send conversation + tool list to the model
//   2. if it asks for a tool, run it and append the result
//   3. repeat until it answers in plain text
// Requires env var ANTHROPIC_API_KEY (Vercel -> Settings -> Environment Variables).
// ============================================================

import { NextResponse } from 'next/server'
import { rateLimit } from '@/lib/rate-limit'
import { toolSpecs, runTool } from '@/lib/agent-tools'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MODEL = process.env.AGENT_MODEL || 'claude-sonnet-5-5'
const MAX_STEPS = 6
const MAX_HISTORY = 20

const SYSTEM = `You are NAUTILUS Assistant, the built-in agent of the NAUTILUS supply chain intelligence terminal.
You help procurement and supply chain users search for sourcing hubs, tariffs, trade risk, sanctions status, disruptions, commodity prices and FX, using your tools.

Rules:
- Use tools to get facts. Never invent prices, duty rates, supplier names or sanctions results.
- Combine tools when useful (e.g. scan sourcing, then check the top supplier against sanctions, then check lane risk).
- Some data is reference or simulated rather than live. If a tool result says so, say so.
- Sanctions screening is a first-pass name match, not legal clearance. Say that when reporting a result.
- Be concise: lead with the answer, then the key numbers. Short paragraphs or a short list. No filler.
- You cannot place orders, send RFQs or change anything. If asked, point the user to the terminal feature.`

async function callModel(messages) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({ model: MODEL, max_tokens: 1500, system: SYSTEM, tools: toolSpecs(), messages }),
    signal: AbortSignal.timeout(40000),
  })
  if (!res.ok) {
    const t = await res.text().catch(() => '')
    throw new Error(`Model API ${res.status}: ${t.slice(0, 200)}`)
  }
  return res.json()
}

export async function POST(req) {
  const rl = await rateLimit(req, { limit: 8, windowMs: 60_000 })
  if (!rl.ok) return rl.response

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json(
      { error: 'Assistant is not configured yet (missing ANTHROPIC_API_KEY on the server).' },
      { status: 503 }
    )
  }

  let body
  try { body = await req.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }

  const incoming = Array.isArray(body?.messages) ? body.messages : []
  // Accept only plain text user/assistant turns from the client; tool traffic stays server-side.
  const history = incoming
    .filter(m => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-MAX_HISTORY)
    .map(m => ({ role: m.role, content: m.content.slice(0, 2000) }))

  if (!history.length || history[history.length - 1].role !== 'user') {
    return NextResponse.json({ error: 'A user message is required' }, { status: 400 })
  }

  const ctx = {
    origin: new URL(req.url).origin,
    ip: req.headers.get('x-forwarded-for') || 'agent',
  }

  const conversation = [...history]
  const steps = []

  try {
    for (let i = 0; i < MAX_STEPS; i++) {
      const msg = await callModel(conversation)
      conversation.push({ role: 'assistant', content: msg.content })

      const toolUses = (msg.content || []).filter(b => b.type === 'tool_use')
      if (!toolUses.length) {
        const reply = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim()
        return NextResponse.json({ reply: reply || 'No answer produced.', steps })
      }

      const results = []
      for (const use of toolUses) {
        const out = await runTool(use.name, use.input, ctx)
        steps.push({ tool: use.name, input: use.input, ok: out.ok })
        results.push({ type: 'tool_result', tool_use_id: use.id, content: out.content, is_error: !out.ok })
      }
      conversation.push({ role: 'user', content: results })
    }
    return NextResponse.json({
      reply: 'I hit my step limit before finishing. Try a narrower question.',
      steps,
    })
  } catch (err) {
    console.error('[NAUTILUS] Agent error:', err)
    return NextResponse.json({ error: 'Assistant failed. Please retry.', steps }, { status: 502 })
  }
}
