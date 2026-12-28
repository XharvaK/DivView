# DivView

Hourly Currency Exchange price tracker for Path of Exile 2.

This product isn't affiliated with or endorsed by Grinding Gear Games in any way.

## Quick start (Windows)

```powershell
npm install
npm test
firebase emulators:exec --only firestore --project demo-divview "npm run test:phase3"
```

Run `npm run typecheck` to verify strict TypeScript types.
Run `npm run icons:download` once to populate `public/icons/`.

## Item icons

Icons are derived from RePoE's `visual_identity.dds_file` field and converted via `https://image.ggpk.exposed/poe2/<dds_file>?format=webp`, downloaded once and served locally from `public/icons/`. **Icons belong to Grinding Gear Games.**

All icons live in `public/icons/` so they can be removed in one step; the site still renders cleanly with fallback placeholders when the folder is empty.
