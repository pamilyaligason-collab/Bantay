# tv-feed deploy note (TV clock v2, lane L1)

Written only. The orchestrator / owner applies each step after gate G1; nothing here has been deployed or set.

`tv-feed` is a read-only feed for the house TV. It reads `safety_alerts` and `da_prices` and writes nothing. It holds no person data and no health value (the health nudge is a fixed time table). No database change, no migration, no cron.

## 1. Secret (names only)
- `TV_FEED_SECRET`: function secret, 32+ characters. Without it the function answers 500 `not_configured`.
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`: provided by the platform.
- The TV app holds the same value in its git-ignored `config.local.js`. A new value needs a redeploy of `tv-feed` (the only function that reads it) and a new TV install.

```
supabase secrets set TV_FEED_SECRET=<value, set in your shell only> --project-ref wuakimpssycbtnmoexuc
```

## 2. Deploy
Record the state first: `supabase functions list --project-ref wuakimpssycbtnmoexuc`.

```
supabase functions deploy tv-feed --no-verify-jwt --project-ref wuakimpssycbtnmoexuc
```

`tv-feed` bundles `alerts-ingest/parse.ts` (unchanged by this lane), so no other function needs a redeploy.

## 3. Test call
```
curl -i https://wuakimpssycbtnmoexuc.supabase.co/functions/v1/tv-feed -H "x-tv-secret: $TV_FEED_SECRET"
```
Expected: `200` with `"v":1` and an `items` list. The list can hold only a health nudge, or be empty, on a quiet day; that is a good answer. Without the header: `401`. `POST`: `405`. `OPTIONS`: `204`.
The answer is cached for 60 seconds in the function, so a second call inside that time shows the same `at`.

## 4. Rollback
```
supabase functions delete tv-feed --project-ref wuakimpssycbtnmoexuc
supabase secrets unset TV_FEED_SECRET --project-ref wuakimpssycbtnmoexuc
```
Then revert the merge commit with a new PR. There is no database part to undo.
