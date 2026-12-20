// Family-safe feed for the house TV. Read-only: reads safety_alerts and da_prices, writes nothing, no heartbeat. Not public: callable only with
// TV_FEED_SECRET in the x-tv-secret header. Deploy with --no-verify-jwt; the secret is the gate (docs/tv-feed-deploy.md).
// Function secrets (set by the owner): TV_FEED_SECRET. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
import { createClient } from 'npm:@supabase/supabase-js@2.118.0'
import { makeHandler, type Port } from './feed.ts'

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const port: Port = {
  async alerts() {
    const { data, error } = await sb.from('safety_alerts').select('id,kind,level,title,where_text,source,issued_at,lat,lon,stale,expires_at').eq('stale', false).in('source', ['USGS', 'PAGASA']).order('issued_at', { ascending: false, nullsFirst: false }).limit(200)
    if (error) throw new Error('read')
    return data ?? []
  },
  async prices() {
    const { data, error } = await sb.from('da_prices').select('price_date,commodity,price_php,unit').order('price_date', { ascending: false }).limit(400)
    if (error) throw new Error('read')
    return (data ?? []).map((r) => ({ ...r, price_php: Number(r.price_php) }))
  }
}
Deno.serve(makeHandler(() => Deno.env.get('TV_FEED_SECRET'), port))
