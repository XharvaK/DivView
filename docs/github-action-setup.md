# GitHub Action & Google Cloud Setup — Cloud Shell (bash)

Checked against official Google Cloud and GitHub documentation on **2026-12-28**:
- Workload Identity Federation with GitHub Actions: https://cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines
- Required APIs (`iam.googleapis.com`, `iamcredentials.googleapis.com`, `sts.googleapis.com`, `cloudresourcemanager.googleapis.com`): https://github.com/google-github-actions/auth#setup
- Least-privilege Firestore role (`roles/datastore.user`): https://cloud.google.com/firestore/docs/security/iam
- Least-privilege Hosting role (`roles/firebasehosting.admin`): https://firebase.google.com/docs/projects/iam/roles-predefined-product#hosting
- GitHub 60-day schedule disable rule: https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows

Runs completely on the **Firebase Spark (free, no card)** plan using keyless OIDC Workload Identity Federation. No JSON service account key is created or stored anywhere.

## 1. Run once in Google Cloud Shell (bash)

Open [Google Cloud Shell](https://shell.cloud.google.com/) in your browser, set `PROJECT_ID` to your Firebase project ID, and run:

```bash
PROJECT_ID="divview-poe2"
REPO="XharvaK/DivView"
POOL="github-pool"
PROVIDER="github-provider"
COLLECTOR_SA="divview-collector"
DEPLOYER_SA="divview-deployer"

PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"

# 1. Switch on required APIs first
gcloud services enable \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  sts.googleapis.com \
  cloudresourcemanager.googleapis.com \
  firestore.googleapis.com \
  firebase.googleapis.com \
  firebasehosting.googleapis.com \
  --project="$PROJECT_ID"

# 2. Create Workload Identity Pool and GitHub OIDC Provider (restricted to repo + main branch)
gcloud iam workload-identity-pools create "$POOL" \
  --project="$PROJECT_ID" \
  --location="global" \
  --display-name="GitHub Actions Pool"

gcloud iam workload-identity-pools providers create-oidc "$PROVIDER" \
  --project="$PROJECT_ID" \
  --location="global" \
  --workload-identity-pool="$POOL" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
  --attribute-condition="assertion.repository=='${REPO}' && assertion.ref=='refs/heads/main'"

# 3. Hourly collector SA: Firestore read/write ONLY (roles/datastore.user)
gcloud iam service-accounts create "$COLLECTOR_SA" \
  --project="$PROJECT_ID" \
  --display-name="DivView Hourly Collector"

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${COLLECTOR_SA}@${PROJECT_ID}.iam.gserviceaccount.com" \
  --role="roles/datastore.user"

gcloud iam service-accounts add-iam-policy-binding "${COLLECTOR_SA}@${PROJECT_ID}.iam.gserviceaccount.com" \
  --project="$PROJECT_ID" \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL}/attribute.repository/${REPO}"

# 4. Separate Hosting deployer SA: Firebase Hosting ONLY (roles/firebasehosting.admin)
gcloud iam service-accounts create "$DEPLOYER_SA" \
  --project="$PROJECT_ID" \
  --display-name="DivView Hosting Deployer"

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${DEPLOYER_SA}@${PROJECT_ID}.iam.gserviceaccount.com" \
  --role="roles/firebasehosting.admin"

gcloud iam service-accounts add-iam-policy-binding "${DEPLOYER_SA}@${PROJECT_ID}.iam.gserviceaccount.com" \
  --project="$PROJECT_ID" \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL}/attribute.repository/${REPO}"

# Print exact values to paste into GitHub Secrets
echo "FIREBASE_PROJECT_ID=${PROJECT_ID}"
echo "GCP_WORKLOAD_IDENTITY_PROVIDER=projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL}/providers/${PROVIDER}"
echo "GCP_COLLECTOR_SA=${COLLECTOR_SA}@${PROJECT_ID}.iam.gserviceaccount.com"
echo "GCP_HOSTING_DEPLOYER_SA=${DEPLOYER_SA}@${PROJECT_ID}.iam.gserviceaccount.com"
```

*(Note: verify `GCP_SERVICE_ACCOUNT` in `.github/workflows/collect.yml` matches `GCP_COLLECTOR_SA` or add both names — `.github/workflows/collect.yml` uses `GCP_COLLECTOR_SA`.)*

## 2. Add 4 GitHub Actions Secrets (Settings -> Secrets and variables -> Actions)

- `FIREBASE_PROJECT_ID`
- `GCP_WORKLOAD_IDENTITY_PROVIDER`
- `GCP_COLLECTOR_SA` (Firestore read/write only; used by `collect.yml` and read step of `monthly-archive.yml`)
- `GCP_HOSTING_DEPLOYER_SA` (`roles/firebasehosting.admin` only; used by `monthly-archive.yml` to publish closed months and app builds)

## 3. Who does what (least privilege)

| Workflow | Schedule | GitHub token | GCP Service Account | Role |
|---|---|---|---|---|
| `.github/workflows/collect.yml` | every ~20 minutes by itself (section 5), plus `12,27,42,57 * * * *` | `contents: read`, `id-token: write`; job `next`: `actions: write` | `divview-collector` | `roles/datastore.user` |
| `.github/workflows/monthly-archive.yml` | `15 3 2 * *` (2nd of month, 03:15 UTC) | `contents: write`, `id-token: write` | `divview-collector` (read closed month), then `divview-deployer` (publish Hosting) | `roles/datastore.user`, then `roles/firebasehosting.admin` |

## 4. 60-day public repo protection

GitHub disables scheduled workflows in public repositories after 60 consecutive days without repository activity.

- **Automated prevention:** `monthly-archive.yml` commits the closed previous month into `public/history/` once a month (every ~30 days), which is genuine repository activity and keeps the 60-day timer reset.
- **Note on GitHub branch protection:** If you later enable branch protection on `main`, either allow the workflow token to bypass for `public/history/` or switch to pushing a manual commit every <60 days.
- **Manual fallback & detection:** GitHub emails the repo owner before disabling a scheduled workflow. Re-enable under **Actions -> workflow -> Enable workflow**. The site also shows a warning automatically whenever prices are older than 3 hours.

## 5. Hourly prices without GitHub's schedule

GitHub does not promise that scheduled runs start. So each collection starts the next one: the job `next` in `collect.yml` waits and then triggers the workflow again. GitHub allows this with the built-in token, no extra key is needed.

One-time setup by the repository owner:

1. **Settings -> Environments -> New environment**, name `next-collection`.
2. Tick **Wait timer**, enter `20` minutes, **Save protection rules**. No machine runs during the wait.
3. **Actions -> Collect Hourly PoE2 Prices -> Run workflow** once, to get it going.

Without the wait timer the job stops with an error on purpose. If the chain is ever interrupted, step 3 or the next scheduled run picks it up again, and up to 48 missed hours are filled in. Two chains cannot run side by side, because an older run leaves the next start to a newer one.

## 6. What search engines and AI assistants read

- **Plain price list:** every collection also writes `latest/<league>-prices` in Firestore: all prices of the league as readable text. The website never loads it.
- **Pages with text:** `npm run build` ends with `src/publish/pages.ts`. It loads the current prices and writes one page per item and league, `sitemap.xml`, `robots.txt` and `llms.txt` into `dist/`. So the build needs an internet connection, and plain `vite build` alone is not enough for a deploy.
- The numbers in those pages are from the time of the last deploy and say so. They point to the plain price list for the newest ones.
