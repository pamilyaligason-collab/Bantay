// Family-safe feed for the house TV. Read-only: reads safety_alerts and da_prices, writes nothing, no heartbeat. Not public: callable only with
// TV_FEED_SECRET in the x-tv-secret header. Deploy with --no-verify-jwt; the secret is the gate (docs/tv-feed-deploy.md).
// Function secrets (set by the owner): TV_FEED_SECRET. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
import { createClient } from 'npm:@supabase/supabase-js@2.118.0'
import { makeHandler, type Port } from './feed.ts'

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const port: Port = {
  async alerts() {
    const cols = 'id,kind,level,title,where_text,source,issued_at,lat,lon,stale,expires_at'
    const now = Date.now()
    const [q, h] = await Promise.all([
      sb.from('safety_alerts').select(cols).eq('kind', 'quake').eq('stale', false).gte('issued_at', new Date(now - 6 * 3_600_000).toISOString()).order('issued_at', { ascending: false }).limit(50),
      sb.from('safety_alerts').select(cols).eq('source', 'PAGASA').like('id', '%-conel').eq('stale', false).or(`expires_at.is.null,expires_at.gt.${new Date(now).toISOString()}`).order('issued_at', { ascending: false, nullsFirst: false }).limit(50)
    ])
    if (q.error || h.error) throw new Error('read')
    return [...(q.data ?? []), ...(h.data ?? [])]
  },
  async prices() {
    const { data, error } = await sb.from('da_prices').select('price_date,commodity,specification,price_php,unit').or('commodity.ilike.%regular milled%,commodity.ilike.%galunggong%').order('price_date', { ascending: false }).order('commodity').order('specification').limit(400)
    if (error) throw new Error('read')
    return (data ?? []).map((r) => ({ ...r, price_php: Number(r.price_php) }))
  }
}
Deno.serve(makeHandler(() => Deno.env.get('TV_FEED_SECRET'), port))
