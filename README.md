# DivView

Hourly Currency Exchange price tracker for Path of Exile 2.

This product isn't affiliated with or endorsed by Grinding Gear Games in any way.

## Quick start (Windows)

```powershell
npm install
npm test
npm run phase1:fetch; npm run items:refresh; npm run phase1:analyze
```

Run `npm run typecheck` to verify strict TypeScript types.
Run `npm run probe:lag` within the first 15 minutes after an hour (UTC) to record publication lag in `data/raw/release-lag.jsonl`.
