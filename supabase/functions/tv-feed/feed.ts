// tv-feed core: a family-safe feed for the house TV. Pure: no network, no Deno APIs (vitest imports this file). Read-only.
// Reads only safety_alerts and da_prices through the Port. No person data and no health value ever enters an item (health = a fixed time table).
import { distanceKm, QUAKE_RULES, ZONES } from '../alerts-ingest/parse.ts'

export interface AlertRead { id: string; kind: string; level: string | null; title: string | null; where_text: string | null; source: string; issued_at: string | null; lat: number | null; lon: number | null; stale: boolean; expires_at: string | null }
export interface PriceRead { price_date: string; commodity: string; price_php: number; unit: string; specification?: string | null }
export interface Port { alerts(): Promise<AlertRead[]>; prices(): Promise<PriceRead[]> }
export interface Part { name: string; php: number; unit: string; delta: number }
export interface Item { id: string; kind: 'quake' | 'hazard' | 'market' | 'health'; title?: string; sub: string; at?: string; until: string; parts?: Part[] }
export interface Feed { v: 1; at: string; items: Item[] }

const H = 3_600_000
const MANILA = 8 * H // Asia/Manila has no daylight saving
const CONEL = ZONES.find((z) => z.id === 'conel')!
export const TEXT_MAX = 80
/** Health nudge table (D1): Manila minutes of the day [from, to). One constant; no database read. */
export const HEALTH_TABLE: { from: number; to: number; id: string; title: string }[] = [
  { from: 360, to: 420, id: 'health-stretch', title: 'Time for a morning stretch' },
  { from: 600, to: 630, id: 'health-water-am', title: 'Time for a glass of water' },
  { from: 900, to: 930, id: 'health-water-pm', title: 'Time for a glass of water' },
  { from: 1050, to: 1110, id: 'health-walk', title: 'Time for an evening walk' }
]
/** Market windows (Manila minutes): 07:00-09:00 and 16:30-18:00. */
export const MARKET_WINDOWS: [number, number][] = [[420, 540], [990, 1080]]
// Copied from src/features/garden/daPrices.ts COMMON (that file imports React, so it is not imported here).
const RICE = [/regular milled/i]
const GALUNGGONG = [/galunggong/i]

const clip = (s: string, n = TEXT_MAX) => { const t = s.replace(/<[^>]*>/g, '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t }
const manilaMin = (ms: number) => Math.floor((((ms + MANILA) % (24 * H)) + 24 * H) % (24 * H) / 60_000)
const iso = (ms: number) => new Date(ms).toISOString()
const clock = (ms: number) => new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(ms))
const day = (d: string) => { const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(d); return m ? `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[1]) - 1] ?? ''} ${Number(m[2])}`.trim() : d }
const ms = (s: string | null) => { const t = s === null ? NaN : Date.parse(s); return Number.isFinite(t) ? t : null }

export function quakes(rows: AlertRead[], now: number): Item[] {
  const out: Item[] = []
  for (const r of rows.filter((x) => x.kind === 'quake' && !x.stale)) {
    const at = ms(r.issued_at)
    const mag = Number(/Magnitude (\d+(?:\.\d+)?)/.exec(r.level ?? '')?.[1])
    if (at === null || at > now || now - at > 6 * H || !Number.isFinite(mag) || r.lat === null || r.lon === null) continue // unknown is skipped, never guessed
    const km = distanceKm(CONEL, { lat: r.lat, lon: r.lon })
    if (!QUAKE_RULES.some((q) => mag >= q.minMag && km <= q.maxKm)) continue
    out.push({ id: r.id, kind: 'quake', title: clip(`Earthquake M${mag.toFixed(1)} · ${r.where_text || 'Location not given'}`), sub: clip(`USGS · ${clock(at)}`), at: iso(at), until: iso(at + 6 * H) })
  }
  return out.sort((a, b) => b.at!.localeCompare(a.at!)).slice(0, 2)
}

export function hazards(rows: AlertRead[], now: number): Item[] {
  const out: Item[] = []
  for (const r of rows.filter((x) => x.source === 'PAGASA' && x.id.endsWith('-conel') && !x.stale)) {
    const exp = ms(r.expires_at)
    if (r.expires_at !== null && (exp === null || exp <= now)) continue
    const at = ms(r.issued_at)
    out.push({ id: r.id, kind: 'hazard', title: clip(r.title || 'PAGASA warning'), sub: clip(at === null ? 'PAGASA' : `PAGASA · ${clock(at)}`), ...(at === null ? {} : { at: iso(at) }), until: iso(exp ?? now + 6 * H) })
  }
  return out.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, 2)
}

export function market(rows: PriceRead[], now: number): Item[] {
  const m = manilaMin(now)
  const win = MARKET_WINDOWS.find(([a, b]) => m >= a && m < b)
  if (!win) return []
  const dates = [...new Set(rows.map((r) => r.price_date))].sort().reverse()
  if (!dates.length) return []
  const pick = (d: string | undefined, re: RegExp[]) => { if (!d) return null; for (const p of re) { const h = rows.find((r) => r.price_date === d && p.test(r.commodity) && !/imported/i.test(r.commodity)); if (h) return h } return null }
  const parts: Part[] = []
  for (const [name, re] of [['Rice', RICE], ['Galunggong', GALUNGGONG]] as const) {
    const t = pick(dates[0], re)
    if (!t) continue
    const e = rows.find((r) => r.price_date === dates[1] && r.commodity === t.commodity && (r.specification ?? '') === (t.specification ?? ''))
    parts.push({ name, php: Math.round(t.price_php), unit: t.unit, delta: e ? Math.round(t.price_php - e.price_php) : 0 })
  }
  if (!parts.length) return []
  return [{ id: `market-${dates[0]}`, kind: 'market', parts, sub: clip(`DA prices · Metro Manila · ${day(dates[0])}`), until: iso(now + (win[1] - m) * 60_000) }]
}

export function health(now: number): Item[] {
  const m = manilaMin(now)
  const w = HEALTH_TABLE.find((x) => m >= x.from && m < x.to)
  return w ? [{ id: w.id, kind: 'health', title: w.title, sub: 'Health nudge · family goal', until: iso(now + (w.to - m) * 60_000) }] : []
}

/** Build the answer. A read error drops that kind only (D2 / 7.1). */
export async function buildFeed(port: Port, now: number): Promise<Feed> {
  const [a, p] = await Promise.allSettled([port.alerts(), port.prices()])
  const items = [
    ...(a.status === 'fulfilled' ? [...hazards(a.value, now), ...quakes(a.value, now)] : []),
    ...(p.status === 'fulfilled' ? market(p.value, now) : []),
    ...health(now)
  ]
  return { v: 1, at: iso(now), items }
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'x-tv-secret' }
const reply = (status: number, body: unknown, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS, ...extra } })

/** Constant-time compare (same as alerts-ingest/index.ts). */
export function same(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  let d = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return d === 0
}

/** Gate order (7.1): method, then secret set (32+ chars, else 500), then compare (else 401); no port call before a correct secret. 60 s memory copy. */
export function makeHandler(getSecret: () => string | undefined, port: Port, clock_: () => number = Date.now) {
  let cache: { at: number; body: string } | null = null
  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
    if (req.method !== 'GET') return reply(405, { ok: false, error: 'bad_input' })
    const secret = getSecret()
    if (!secret || secret.length < 32) return reply(500, { ok: false, error: 'not_configured' })
    if (!same(req.headers.get('x-tv-secret') ?? '', secret)) return reply(401, { ok: false, error: 'unauthorized' })
    const now = clock_()
    if (!cache || now - cache.at >= 60_000 || now < cache.at) cache = { at: now, body: JSON.stringify(await buildFeed(port, now)) }
    return new Response(cache.body, { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=60', Vary: 'x-tv-secret', ...CORS } })
  }
}
