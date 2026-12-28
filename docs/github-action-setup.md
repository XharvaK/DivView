# GitHub Action Setup — Spark Plan (Keyless WIF)

This collector runs on the **Firebase Spark (free, no card)** plan using **Workload Identity Federation (WIF)**. No JSON service account key is stored in the repository or in GitHub Secrets.

## 1. Create the least-privilege service account and WIF pool (run locally once, after you create your Firebase project)

Replace `PROJECT_ID`, `PROJECT_NUMBER`, and `OWNER/REPO` with your own values.

```powershell
$PROJECT_ID = "your-firebase-project-id"
$PROJECT_NUMBER = (gcloud projects describe $PROJECT_ID --format="value(projectNumber)")
$REPO = "XharvaK/DivView"
$POOL = "github-pool"
$PROVIDER = "github-provider"
$SA = "divview-collector"

gcloud iam service-accounts create $SA --project=$PROJECT_ID --display-name="DivView Hourly Collector"

# Least-privilege Firestore read/write role (no owner, no admin, no storage/hosting deploy rights).
gcloud projects add-iam-policy-binding $PROJECT_ID `
  --member="serviceAccount:$SA@$PROJECT_ID.iam.gserviceaccount.com" `
  --role="roles/datastore.user"

gcloud iam workload-identity-pools create $POOL `
  --project=$PROJECT_ID --location="global" --display-name="GitHub Actions Pool"

gcloud iam workload-identity-pools providers create-oidc $PROVIDER `
  --project=$PROJECT_ID --location="global" `
  --workload-identity-pool=$POOL `
  --issuer-uri="https://token.actions.githubusercontent.com" `
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" `
  --attribute-condition="assertion.repository=='$REPO' && assertion.ref=='refs/heads/main'"

gcloud iam service-accounts add-iam-policy-binding "$SA@$PROJECT_ID.iam.gserviceaccount.com" `
  --project=$PROJECT_ID `
  --role="roles/iam.workloadIdentityUser" `
  --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$POOL/attribute.repository/$REPO"
```

## 2. Add 3 GitHub Actions Secrets (in GitHub -> Settings -> Secrets and variables -> Actions)

- `FIREBASE_PROJECT_ID`: your Firebase project ID
- `GCP_SERVICE_ACCOUNT`: `divview-collector@<PROJECT_ID>.iam.gserviceaccount.com`
- `GCP_WORKLOAD_IDENTITY_PROVIDER`: `projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/github-pool/providers/github-provider`

None of these three values is a private key. Do not put any JSON key file in the repo or in Secrets.

## 3. Schedule, Concurrency, and the 60-day Public Repo Disable

- The workflow runs at minutes `12` and `42` past each hour (`12,42 * * * *`) to avoid minute-0 congestion on GitHub Actions. The second run exits immediately when no new hour is finished.
- Two layers prevent concurrent writes: GitHub Actions `concurrency: { group: divview-collector, cancel-in-progress: false }` AND a Firestore transaction lease lock on `meta/collector` (`lockOwner` / `lockExpiresAtMs`).
- **60-day inactivity rule:** GitHub disables scheduled workflows in public repositories after 60 consecutive days without repository activity ([GitHub Docs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows)).
  - **Prevention:** Exporting closed monthly history (`history/*.json`) to the repo once a month resets the 60-day timer naturally with real commits.
  - **Detection:** GitHub emails the repo owner before disabling a workflow, AND the DivView web page automatically shows a late banner whenever `latest.hourId` is older than 3 hours.

## 4. Switching to Blaze / Cloud Scheduler Later

The collector (`src/collector/run-collector.ts`) is a plain CLI program. Moving to Blaze later only replaces `.github/workflows/collect.yml` with a thin Cloud Scheduler / scheduled Function trigger calling `runCatchUp(...)`.
