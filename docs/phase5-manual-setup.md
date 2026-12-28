# Phase 5 Manual Setup — Click by Click

Nothing runs automatically until the final push. The hourly collector **must never run before the backfill finishes**. Follow these steps in exact order.

## 1. Create the Firebase Project (Spark, free, no card)

1. Open [https://console.firebase.google.com/](https://console.firebase.google.com/) and sign in.
2. Click **Create a project** (or **Add project**).
3. Enter the project name `divview`.
4. **Before clicking Continue / Create project**, edit the **Project ID** (it can never be changed later): click the small **pencil (Edit)** icon below **Project name** and set it to **`divview-poe2`**. The public address **`https://divview.web.app`** is added as a Hosting site inside `divview-poe2` (`"site": "divview"` in `firebase.json`).
5. Keep or disable **Google Analytics** as preferred — DivView never loads Analytics, tracking, or cookies in the site.
6. Click **Create project** and confirm the bottom-left plan badge reads **Spark plan** (no card attached).

## 2. Create the Firestore Database in `europe-west3` (Frankfurt)

The database location **cannot be changed later**.

- **Choice:** **`europe-west3` (Frankfurt)** — single region.
- **Why (verified 2026-12-28):**
  - Same Spark free quotas as `eur3`: **50,000 reads**, **20,000 writes**, **20,000 deletes/day**, **1 GiB storage**, **10 GiB/mo egress** ([Firestore Pricing](https://firebase.google.com/docs/firestore/pricing)).
  - Half the Blaze cost if ever upgraded: **$0.03 / 100k reads** and **$0.09 / 100k writes** vs. **$0.06 / $0.18** on `eur3` ([Firestore Pricing](https://cloud.google.com/firestore/pricing)).
  - Low Central European latency; public hourly snapshots can always be rebuilt from GGG's CDN.

Steps:
1. Open **Build → Firestore Database → Create database**.
2. Keep **(default)** database ID and pick **`europe-west3` (Frankfurt)**.
3. Choose **Start in production mode** and click **Create**.

## 3. Deploy Firestore Rules and Indexes

```powershell
npx firebase login
npx firebase deploy --only firestore:rules,firestore:indexes --project divview-poe2
```

## 4. Run the Local Whole-League Backfill

Authenticate once with Google Cloud Application Default Credentials (no key file):

```powershell
gcloud auth application-default login
gcloud auth application-default set-quota-project divview-poe2
npm run backfill -- --project divview-poe2 --dry-run
npm run backfill -- --project divview-poe2 --verify
```

Expected writes: ~2,835–2,850 (well under the 20,000/day Spark cap). Confirm `Integrity check` reports `ok: true` before proceeding.

## 5. Build and Deploy Firebase Hosting

```powershell
$env:VITE_FIRESTORE_EMULATOR_HOST=""; $env:VITE_FIREBASE_PROJECT_ID="divview-poe2"; npm run build
npx firebase hosting:sites:create divview --project divview-poe2
npx firebase deploy --only hosting --project divview-poe2
```

Verify **`https://divview.web.app`** loads rates, items, Hardcore, and light mode with zero errors.

## 6. Create an Empty GitHub Repository

1. Open [https://github.com/new](https://github.com/new).
2. Owner: `XharvaK`. Repository name: `DivView`.
3. Visibility: **Public** (free GitHub Actions minutes; `monthly-archive.yml` resets the 60-day schedule timer).
4. Leave **Add a README**, **.gitignore**, and **license** unchecked so the repository stays empty.
5. Click **Create repository**. Do **not** push yet.

## 7. Run the Cloud Shell Script (Keyless Auth)

1. Open [https://shell.cloud.google.com/](https://shell.cloud.google.com/).
2. Run the bash script in [github-action-setup.md](github-action-setup.md) with `PROJECT_ID="divview-poe2"` and `REPO="XharvaK/DivView"`.
3. Copy the four printed lines (`FIREBASE_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_COLLECTOR_SA`, `GCP_HOSTING_DEPLOYER_SA`).

## 8. Add the 4 GitHub Secrets

In the GitHub repo, open **Settings → Secrets and variables → Actions → New repository secret** and add:

- `FIREBASE_PROJECT_ID` (`divview-poe2`)
- `GCP_WORKLOAD_IDENTITY_PROVIDER`
- `GCP_COLLECTOR_SA`
- `GCP_HOSTING_DEPLOYER_SA`

## 9. Push Last (Starts the Hourly Schedule)

Only after backfill, Hosting, Cloud Shell, and all 4 secrets are in place, rename the local branch to `main` (matching the OIDC rule in `github-action-setup.md`) and push:

```powershell
git branch -M main
git remote add origin https://github.com/XharvaK/DivView.git
git push -u origin main
```

Then run **Actions → Collect hourly prices → Run workflow** once to verify the keyless hourly collector catches up cleanly from `meta/collector.lastFinishedHour`.
