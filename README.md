# DivView

Hourly Currency Exchange price tracker for Path of Exile 2.

This product isn't affiliated with or endorsed by Grinding Gear Games in any way.

## Quick start (Windows)

```powershell
# 1. Start local Firestore emulator (keep open)
firebase emulators:start --only firestore --project demo-divview

# 2. Seed cached 48-hour data into the emulator
npm run seed:emulator

# 3. Build and serve locally against the emulator
$env:VITE_FIRESTORE_EMULATOR_HOST="127.0.0.1:8080"; $env:VITE_FIREBASE_PROJECT_ID="demo-divview"; npm run build; npm run preview
```

Tests and checks: `npm run typecheck`, `npm run typecheck:web`, `npm test`, and `firebase emulators:exec --only firestore --project demo-divview "npm run test:phase3"`.
Run `npm run icons:download` once to populate `public/icons/`.

## Item icons

Icons are derived from RePoE's `visual_identity.dds_file` field and converted via `https://image.ggpk.exposed/poe2/<dds_file>?format=webp`, downloaded once and served locally from `public/icons/`. **Icons belong to Grinding Gear Games.**

All icons live in `public/icons/` so they can be removed in one step; the site still renders cleanly with fallback placeholders when the folder is empty.
