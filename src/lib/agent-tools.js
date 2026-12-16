// ============================================================
// NAUTILUS agent -- tool registry
// Each tool = name + description + JSON-schema input + run().
// run() calls the terminal's own API routes, so the agent sees
// exactly the same data (and labels) the user sees on screen.
// ============================================================

const MAX_RESULT_CHARS = 6000

function clip(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > MAX_RESULT_CHARS ? text.slice(0, MAX_RESULT_CHARS) + '...[truncated]' : text
}

async function call(ctx, path, init) {
  const res = await fetch(ctx.origin + path, {
    ...init,
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ctx.ip, ...(init?.headers || {}) },
    cache: 'no-store',
    signal: AbortSignal.timeout(25000),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error || `${path} returned ${res.status}`)
  return data
}

const post = (ctx, path, body) => call(ctx, path, { method: 'POST', body: JSON.stringify(body) })
const get = (ctx, path) => call(ctx, path, { method: 'GET' })

export const TOOLS = [
  {
    name: 'scan_sourcing',
    description:
      'Find global sourcing hubs for a part, material or product described in plain words (e.g. "neodymium magnets", "stamped steel bracket"). Returns the recommended hub, route, tariff alert, supplier names and key risks. Use this first for any "where should I buy X" question.',
    input_schema: {
      type: 'object',
      properties: { material: { type: 'string', description: 'Plain-language description of the part or material' } },
      required: ['material'],
    },
    async run({ material }, ctx) {
      const d = await post(ctx, '/api/analyze', { material })
      return {
        category: d.category,
        directive: d.directive,
        hubs: (d.opportunities || []).map(h => ({
          hub: h.hub,
          stability_score: h.stability_score,
          duty_rate: h.customs?.duty_rate,
          hts_code: h.customs?.hts_code,
          port_wait_days: h.logistics?.port_wait_days,
          esg: h.esg?.ethical_rating,
          companies: (h.companies || []).slice(0, 3).map(c => c.name),
        })),
        risks: (d.risks || []).slice(0, 4).map(r => ({ title: r.title, severity: r.severity, mitigation: r.mitigation })),
      }
    },
  },
  {
    name: 'tariff_lookup',
    description: 'Look up the HTS code and import duty for a product.',
    input_schema: {
      type: 'object',
      properties: { product: { type: 'string' } },
      required: ['product'],
    },
    run: ({ product }, ctx) => post(ctx, '/api/tariff', { product }),
  },
  {
    name: 'trade_risk',
    description: 'Score the trade risk (geopolitical, weather, labor, etc.) of a lane between an origin country/region and a destination.',
    input_schema: {
      type: 'object',
      properties: {
        origin: { type: 'string', description: 'e.g. China' },
        destination: { type: 'string', description: 'e.g. United States' },
        product: { type: 'string', description: 'Optional product name' },
      },
      required: ['origin', 'destination'],
    },
    run: (input, ctx) => post(ctx, '/api/risk', input),
  },
  {
    name: 'sanctions_check',
    description: 'Screen a company or person name against sanctions lists (OFAC SDN and others). Always use this before recommending a named supplier.',
    input_schema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
    },
    run: ({ name }, ctx) => get(ctx, '/api/sanctions?q=' + encodeURIComponent(name)),
  },
  {
    name: 'supply_chain_incidents',
    description: 'Current supply chain disruptions by region (strikes, port closures, conflict, weather), from live news data.',
    input_schema: { type: 'object', properties: {} },
    run: (_i, ctx) => get(ctx, '/api/incidents'),
  },
  {
    name: 'news_headlines',
    description: 'Latest supply chain and trade news headlines.',
    input_schema: { type: 'object', properties: {} },
    run: (_i, ctx) => get(ctx, '/api/news'),
  },
  {
    name: 'commodity_prices',
    description: 'Current commodity prices (copper, steel, aluminum, oil, etc.). Prices flagged as reference are not live.',
    input_schema: { type: 'object', properties: {} },
    run: (_i, ctx) => get(ctx, '/api/commodities'),
  },
  {
    name: 'fx_rates',
    description: 'Current foreign exchange rates against USD.',
    input_schema: { type: 'object', properties: {} },
    run: (_i, ctx) => get(ctx, '/api/fx'),
  },
]

export function toolSpecs() {
  return TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema }))
}

export async function runTool(name, input, ctx) {
  const tool = TOOLS.find(t => t.name === name)
  if (!tool) return { ok: false, content: `Unknown tool: ${name}` }
  try {
    const out = await tool.run(input || {}, ctx)
    return { ok: true, content: clip(out) }
  } catch (err) {
    return { ok: false, content: `Tool error: ${err.message}` }
  }
}
