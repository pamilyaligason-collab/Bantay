import { describe, expect, it, vi } from 'vitest'
import { type AlertRead, buildFeed, health, makeHandler, type Port, type PriceRead } from './feed.ts'

const NOW = Date.parse('2026-12-20T23:30:00Z') // 07:30 Manila on 21 Dec: inside the morning market window
const at = (minAgo: number, base = NOW) => new Date(base - minAgo * 60_000).toISOString()
const alert = (o: Partial<AlertRead>): AlertRead => ({ id: 'x', kind: 'quake', level: 'Magnitude 4.6', title: null, where_text: '38 km SE of General Santos', source: 'USGS', issued_at: at(60), lat: 6.0, lon: 125.4, stale: false, expires_at: null, ...o })
const price = (d: string, c: string, p: number): PriceRead => ({ price_date: d, commodity: c, price_php: p, unit: 'kg' })
const port = (a: AlertRead[] | Error, p: PriceRead[] | Error = []): Port => ({
  alerts: () => (a instanceof Error ? Promise.reject(a) : Promise.resolve(a)),
  prices: () => (p instanceof Error ? Promise.reject(p) : Promise.resolve(p))
})
const kinds = async (a: AlertRead[], p: PriceRead[] = [], now = NOW) => (await buildFeed(port(a, p), now)).items.map((i) => i.kind)

describe('quake', () => {
  it('keeps M4.6 at about 30 km and builds the real-field text', async () => {
    const f = await buildFeed(port([alert({ id: 'usgs-a' })]), NOW)
    const q = f.items.find((i) => i.kind === 'quake')!
    expect(q.id).toBe('usgs-a')
    expect(q.title).toBe('Earthquake M4.6 · 38 km SE of General Santos')
    expect(q.sub).toBe('USGS · 6:30 AM') // 60 min before 07:30 Manila
  })
  it('drops M4.0 at 300 km (rule needs M4.5), keeps M4.5 at 300 km', async () => {
    expect(await kinds([alert({ level: 'Magnitude 4.0', lat: 8.9, lon: 125.2 })])).not.toContain('quake')
    expect(await kinds([alert({ level: 'Magnitude 4.5', lat: 8.9, lon: 125.2 })])).toContain('quake')
  })
  it('drops a quake older than 6 h, a stale row, an unknown position', async () => {
    expect(await kinds([alert({ issued_at: at(361) })])).not.toContain('quake')
    expect(await kinds([alert({ stale: true })])).not.toContain('quake')
    expect(await kinds([alert({ lat: null })])).not.toContain('quake')
  })
  it('newest first, maximum 2', async () => {
    const f = await buildFeed(port([alert({ id: 'a', issued_at: at(100) }), alert({ id: 'b', issued_at: at(10) }), alert({ id: 'c', issued_at: at(50) })]), NOW)
    expect(f.items.filter((i) => i.kind === 'quake').map((i) => i.id)).toEqual(['b', 'c'])
  })
})

describe('hazard', () => {
  const pg = (o: Partial<AlertRead>) => alert({ kind: 'rainfall', source: 'PAGASA', id: 'pagasa-rain-conel', title: 'General Flood Advisory for Conel', level: null, ...o })
  it('keeps -conel, drops -dampas', async () => {
    const f = await buildFeed(port([pg({}), pg({ id: 'pagasa-rain-dampas' })]), NOW)
    expect(f.items.filter((i) => i.kind === 'hazard').map((i) => i.id)).toEqual(['pagasa-rain-conel'])
  })
  it('drops an expired row, keeps null and future expiry', async () => {
    expect(await kinds([pg({ expires_at: at(1) })])).not.toContain('hazard')
    expect(await kinds([pg({ expires_at: null })])).toContain('hazard')
    expect(await kinds([pg({ expires_at: at(-60) })])).toContain('hazard')
  })
  it('drops a stale row', async () => { expect(await kinds([pg({ stale: true })])).not.toContain('hazard') })
})

describe('clip', () => {
  it('strips tags and any lone < or >; entities stay literal', async () => {
    const f = await buildFeed(port([alert({ where_text: '<b>x</b> &lt;b&gt; 3 < 4' })]), NOW)
    expect(f.items[0].title).toBe('Earthquake M4.6 · x &lt;b&gt; 3 4')
  })
})

describe('market', () => {
  const D1 = '2026-12-21', D0 = '2026-12-20'
  const rows = [price(D1, 'Regular Milled Rice', 52.4), price(D1, 'Galunggong', 240), price(D1, 'Imported Regular Milled Rice', 99), price(D0, 'Regular Milled Rice', 53.4), price(D0, 'Galunggong', 240)]
  it('2 days: delta is today minus earlier day, rounded to PHP 1', async () => {
    const m = (await buildFeed(port([], rows), NOW)).items.find((i) => i.kind === 'market')!
    expect(m.id).toBe('market-2026-12-21')
    expect(m.parts).toEqual([{ name: 'Rice', php: 52, unit: 'kg', delta: -1 }, { name: 'Galunggong', php: 240, unit: 'kg', delta: 0 }])
    expect(m.sub).toBe('DA prices · Metro Manila · Dec 21')
    expect(m.until).toBe('2026-12-21T01:00:00.000Z') // 09:00 Manila
  })
  it('2 rice specs: delta matches the same specification', async () => {
    const sp = (d: string, spec: string, p: number): PriceRead => ({ ...price(d, 'Regular Milled Rice', p), specification: spec })
    const r2 = [sp(D1, 'Local', 50), sp(D1, 'Premium', 60), sp(D0, 'Premium', 58), sp(D0, 'Local', 49), price(D1, 'Galunggong', 240)]
    const m = (await buildFeed(port([], r2), NOW)).items.find((i) => i.kind === 'market')!
    expect(m.parts![0]).toEqual({ name: 'Rice', php: 50, unit: 'kg', delta: 1 })
    expect(m.parts![1].delta).toBe(0)
  })
  it('1 day: delta 0', async () => {
    const m = (await buildFeed(port([], rows.filter((r) => r.price_date === D1)), NOW)).items.find((i) => i.kind === 'market')!
    expect(m.parts!.map((p) => p.delta)).toEqual([0, 0])
  })
  it('0 rows or no matching commodity: no market item', async () => {
    expect(await kinds([], [])).not.toContain('market')
    expect(await kinds([], [price(D1, 'Pork', 300)])).not.toContain('market')
  })
  it('outside its hours: none (09:00 and 16:29 off, 16:30 on)', async () => {
    const base = Date.parse('2026-12-21T00:00:00Z') // 08:00 Manila
    const k = (manilaMin: number) => kinds([], rows, base + (manilaMin - 480) * 60_000)
    expect(await k(420)).toContain('market')
    expect(await k(539)).toContain('market')
    expect(await k(540)).not.toContain('market')
    expect(await k(989)).not.toContain('market')
    expect(await k(990)).toContain('market')
    expect(await k(1080)).not.toContain('market')
  })
})

describe('health windows (Manila)', () => {
  const at_ = (h: number, m: number) => Date.parse('2026-12-20T00:00:00Z') + ((h - 8) * 60 + m) * 60_000
  it('06:00 edges', () => {
    expect(health(at_(5, 59))).toEqual([])
    expect(health(at_(6, 0))[0].title).toBe('Time for a morning stretch')
    expect(health(at_(6, 59))).toHaveLength(1)
    expect(health(at_(7, 0))).toEqual([])
  })
  it('water and walk windows', () => {
    expect(health(at_(10, 0))[0].title).toBe('Time for a glass of water')
    expect(health(at_(10, 30))).toEqual([])
    expect(health(at_(15, 29))[0].title).toBe('Time for a glass of water')
    expect(health(at_(17, 30))[0].title).toBe('Time for an evening walk')
    expect(health(at_(18, 30))).toEqual([])
  })
  it('until is the window end', () => { expect(health(at_(6, 0))[0].until).toBe(new Date(at_(7, 0)).toISOString()) })
})

describe('answer shape', () => {
  it('permitted keys only, no HTML, title cut at 80', async () => {
    const long = 'x'.repeat(200)
    const f = await buildFeed(port([alert({ where_text: `<b>${long}</b>`, id: 'usgs-q' }), alert({ kind: 'rainfall', source: 'PAGASA', id: 'pagasa-rain-conel', title: long, level: null })],
      [price('2026-12-21', 'Regular Milled Rice', 50), price('2026-12-21', 'Galunggong', 200)]), NOW)
    const allowed = new Set(['id', 'kind', 'title', 'sub', 'at', 'until', 'parts'])
    expect(Object.keys(f).sort()).toEqual(['at', 'items', 'v'])
    for (const i of f.items) {
      for (const k of Object.keys(i)) expect(allowed.has(k)).toBe(true)
      for (const t of [i.title, i.sub]) { expect((t ?? '').length).toBeLessThanOrEqual(80); expect(t ?? '').not.toMatch(/[<>]/) }
      for (const p of i.parts ?? []) expect(Object.keys(p).sort()).toEqual(['delta', 'name', 'php', 'unit'])
    }
    expect(f.items.find((i) => i.kind === 'hazard')!.title).toHaveLength(80)
  })
  it('a table read error drops that kind only', async () => {
    const rows = [price('2026-12-21', 'Regular Milled Rice', 50)]
    const a = await kinds([alert({})], new Error('read'))
    expect(a).toContain('quake'); expect(a).not.toContain('market')
    const b = await buildFeed(port(new Error('read'), rows), NOW)
    expect(b.items.map((i) => i.kind)).toEqual(['market'])
  })
})

describe('handler gate order', () => {
  const S = 's'.repeat(32)
  const mk = (secret: string | undefined, p = port([])) => makeHandler(() => secret, p, () => NOW)
  const get = (h?: Record<string, string>, method = 'GET') => new Request('https://x/tv-feed', { method, headers: h })
  it('405 for POST, 204 + CORS for OPTIONS', async () => {
    expect((await mk(S)(get({}, 'POST'))).status).toBe(405)
    const o = await mk(S)(get({}, 'OPTIONS'))
    expect(o.status).toBe(204)
    expect(o.headers.get('access-control-allow-origin')).toBe('*')
    expect(o.headers.get('access-control-allow-headers')).toBe('x-tv-secret')
  })
  it('500 not_configured when secret missing or under 32 chars, before any read', async () => {
    const p = port([]); const spy = vi.spyOn(p, 'alerts')
    expect((await mk(undefined, p)(get({ 'x-tv-secret': 'a' }))).status).toBe(500)
    expect((await mk('short', p)(get({ 'x-tv-secret': 'short' }))).status).toBe(500)
    expect(spy).not.toHaveBeenCalled()
  })
  it('401 for a wrong or missing header and no database read', async () => {
    const p = port([]); const spy = vi.spyOn(p, 'alerts'); const spy2 = vi.spyOn(p, 'prices')
    expect((await mk(S, p)(get())).status).toBe(401)
    expect((await mk(S, p)(get({ 'x-tv-secret': 'a'.repeat(32) }))).status).toBe(401)
    expect(spy).not.toHaveBeenCalled(); expect(spy2).not.toHaveBeenCalled()
  })
  it('200 with v:1, cache header, and a 60 s memory copy', async () => {
    const p = port([]); const spy = vi.spyOn(p, 'alerts')
    let t = NOW
    const h = makeHandler(() => S, p, () => t)
    const r = await h(get({ 'x-tv-secret': S }))
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('private, max-age=60')
    expect((await r.json()).v).toBe(1)
    t += 59_000; await h(get({ 'x-tv-secret': S }))
    expect(spy).toHaveBeenCalledTimes(1)
    t += 2_000; await h(get({ 'x-tv-secret': S }))
    expect(spy).toHaveBeenCalledTimes(2)
  })
})
