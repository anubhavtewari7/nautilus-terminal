// ============================================================
// NAUTILUS agent -- /api/agent
// The whole idea: an LLM, a loop, and tools.
//   1. send conversation + tool list to the model
//   2. if it asks for a tool, run it and append the result
//   3. repeat until it answers in plain text
// Model: Google Gemini (free tier works). Requires env var GEMINI_API_KEY
// (key from aistudio.google.com). Optional: GEMINI_MODEL.
// ============================================================

import { NextResponse } from 'next/server'
import { rateLimit } from '@/lib/rate-limit'
import { toolSpecs, runTool } from '@/lib/agent-tools'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'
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

// Gemini rejects an OBJECT schema with empty properties, so no-arg tools omit "parameters".
function geminiTools() {
  return [{
    functionDeclarations: toolSpecs().map(t => {
      const hasProps = Object.keys(t.input_schema?.properties || {}).length > 0
      return hasProps
        ? { name: t.name, description: t.description, parameters: t.input_schema }
        : { name: t.name, description: t.description }
    }),
  }]
}

async function callModel(contents) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents,
        tools: geminiTools(),
        generationConfig: { maxOutputTokens: 1500, temperature: 0.2 },
      }),
      signal: AbortSignal.timeout(40000),
    }
  )
  if (!res.ok) {
    const t = await res.text().catch(() => '')
    throw new Error(`Model API ${res.status}: ${t.slice(0, 200)}`)
  }
  return res.json()
}

export async function POST(req) {
  const rl = await rateLimit(req, { limit: 8, windowMs: 60_000 })
  if (!rl.ok) return rl.response

  if (!process.env.GEMINI_API_KEY) {
    return NextResponse.json(
      { error: 'Assistant is not configured yet (missing GEMINI_API_KEY on the server).' },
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
    .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content.slice(0, 2000) }] }))

  if (!history.length || history[history.length - 1].role !== 'user') {
    return NextResponse.json({ error: 'A user message is required' }, { status: 400 })
  }

  const ctx = {
    origin: new URL(req.url).origin,
    ip: req.headers.get('x-forwarded-for') || 'agent',
  }

  const contents = [...history]
  const steps = []

  try {
    for (let i = 0; i < MAX_STEPS; i++) {
      const data = await callModel(contents)
      const content = data?.candidates?.[0]?.content
      const parts = content?.parts || []
      if (!parts.length) {
        const why = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason || 'empty response'
        return NextResponse.json({ reply: `No answer produced (${why}).`, steps })
      }
      // Keep the model's turn exactly as returned (preserves any thought signatures).
      contents.push({ role: 'model', parts })

      const calls = parts.filter(p => p.functionCall)
      if (!calls.length) {
        const reply = parts.filter(p => p.text).map(p => p.text).join('\n').trim()
        return NextResponse.json({ reply: reply || 'No answer produced.', steps })
      }

      const responses = []
      for (const p of calls) {
        const { name, args } = p.functionCall
        const out = await runTool(name, args, ctx)
        steps.push({ tool: name, input: args, ok: out.ok })
        responses.push({ functionResponse: { name, response: out.ok ? { result: out.content } : { error: out.content } } })
      }
      contents.push({ role: 'user', parts: responses })
    }
    return NextResponse.json({
      reply: 'I hit my step limit before finishing. Try a narrower question.',
      steps,
    })
  } catch (err) {
    console.error('[NAUTILUS] Agent error:', err)
    // Model errors are safe to surface (status + short message; the key is never in them).
    const detail = String(err?.message || '').slice(0, 300)
    return NextResponse.json({ error: 'Assistant failed. Please retry.', detail, steps }, { status: 502 })
  }
}
