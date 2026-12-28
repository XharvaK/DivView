# Phase 5 Manual Setup — Click by Click

Nothing in this guide runs automatically, and nothing creates a billing account or asks for a card. Follow these steps in order only when you decide to go live.

## 1. Create the Firebase Project (Spark, free, no card)

1. Open [https://console.firebase.google.com/](https://console.firebase.google.com/) and sign in.
2. Click **Create a project** (or **Add project**).
3. Enter the project name `DivView`.
4. **Before clicking Continue / Create project**, edit the **Project ID** — it **can never be changed later**:
   - Directly below the **Project name** field, click the small **pencil (Edit)** icon next to the auto-generated project ID chip (e.g. `divview-12345`).
   - Replace it with **`divview`** so the live address becomes **`https://divview.web.app`**.
   - Wait for the checkmark confirming availability. If `divview` is already taken, use **`divview-poe2`** (`https://divview-poe2.web.app`), or **`divview-app`** (`https://divview-app.web.app`).
5. Disable **Google Analytics** (DivView uses no tracking or cookies), then click **Create project**.
6. Confirm the bottom-left plan badge reads **Spark plan** (no card attached).

## 2. Create the Firestore Database and Choose `europe-west3` (Frankfurt)

The database location **cannot be changed later**.

- **Recommendation:** **`europe-west3` (Frankfurt)** — single region.
- **Why (verified 2026-12-28):**
  - Same Spark free quotas as `eur3`: **50,000 reads**, **20,000 writes**, **20,000 deletes/day**, **1 GiB storage**, **10 GiB/mo egress** ([Firestore Pricing](https://firebase.google.com/docs/firestore/pricing)).
  - If you ever upgrade to Blaze later, single-region `europe-west3` costs half as much as multi-region `eur3`: **$0.03 / 100k reads** and **$0.09 / 100k writes** vs. **$0.06 / $0.18** on `eur3` ([Firestore Pricing](https://cloud.google.com/firestore/pricing)).
  - Central European latency for your mostly European visitors; multi-region redundancy (`eur3`: Belgium + Netherlands) is unnecessary for public hourly snapshots that can always be re-derived from GGG's CDN.

Steps:
1. In the left sidebar, open **Build → Firestore Database**.
2. Click **Create database**.
3. Keep **(default)** database ID and pick **`europe-west3` (Frankfurt)** from the Location dropdown.
4. Click **Next**.
5. Choose **Start in production mode** (denies all client writes; we deploy our exact `firestore.rules` next) and click **Create**.

## 3. Create the GitHub Repository

1. Open [https://github.com/new](https://github.com/new).
2. Owner: `XharvaK`. Repository name: `DivView` (if you pick a different name, update `REPO` in the Cloud Shell script).
3. Visibility: **Public** (free GitHub Actions minutes for public repos; remember scheduled workflows auto-disable after 60 days without activity, which `monthly-archive.yml` prevents).
4. Leave **Add a README**, **.gitignore**, and **license** unchecked (we already have local commits).
5. Click **Create repository**.
6. On your PC (only after you confirm the history scan is clean), rename the branch from `master` to `main` so it matches the OIDC rule in `docs/github-action-setup.md`, add the remote, and push:
   ```powershell
   git branch -M main
   git remote add origin https://github.com/XharvaK/DivView.git
   git push -u origin main
   ```

## 4. Enable APIs and Keyless Auth (Google Cloud Shell, bash)

1. Open [https://shell.cloud.google.com/](https://shell.cloud.google.com/).
2. Run the bash script in [github-action-setup.md](github-action-setup.md) with `PROJECT_ID="your-project-id"` and `REPO="XharvaK/DivView"`.
3. Copy the four lines printed at the end (`FIREBASE_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_COLLECTOR_SA`, `GCP_HOSTING_DEPLOYER_SA`).

## 5. Add the 4 GitHub Secrets

1. In your GitHub repo, open **Settings → Secrets and variables → Actions**.
2. Click **New repository secret** four times and add:
   - `FIREBASE_PROJECT_ID`
   - `GCP_WORKLOAD_IDENTITY_PROVIDER`
   - `GCP_COLLECTOR_SA`
   - `GCP_HOSTING_DEPLOYER_SA`

*(Note: verify `FIREBASE_PROJECT_ID` also appears cleanly for Vite builds — `monthly-archive.yml` and your first deploy pass `VITE_FIREBASE_PROJECT_ID` without `VITE_FIRESTORE_EMULATOR_HOST`.)*

## 6. First Rules Deploy, Local Backfill, and First Hosting Deploy (Windows PowerShell)

1. Sign in with Firebase CLI on your PC:
   ```powershell
   npx firebase login
   npx firebase use your-project-id
   npx firebase deploy --only firestore:rules,firestore:indexes
   ```
2. Run the single-pass whole-league backfill from your cached files (writes each `history` and `daily` doc once, ~2,835 writes total — well under 20,000/day). Authenticate once with Google Cloud Application Default Credentials (no key file):
   ```powershell
   gcloud auth application-default login
   npm run backfill -- --project divview --dry-run
   npm run backfill -- --project divview --verify
   ```
   *(Replace `divview` with your actual project ID if you had to use a fallback.)*
3. Build and publish the site to Firebase Hosting for the first time:
   ```powershell
   $env:VITE_FIRESTORE_EMULATOR_HOST=""; $env:VITE_FIREBASE_PROJECT_ID="divview"; npm run build
   npx firebase deploy --only hosting
   ```
4. Open **GitHub → Actions → Collect hourly prices → Run workflow** once to confirm the keyless hourly collector succeeds end-to-end.
5. Check the live site (`https://divview.web.app`) for fresh rates, working item pages (`item.html?item=fracturing-orb`), and no browser console errors.
