# Contextos Backend (Cloud Run AI Proxy)

A lightweight, containerized Node.js + TypeScript proxy deployed to **Google Cloud Run** so `GEMINI_API_KEY` stays secret in **Google Cloud Secret Manager** instead of inside the Chrome extension bundle or GitHub.

It also integrates with Firebase project `protfolio-b8314` to verify Firebase Auth ID tokens (`Authorization: Bearer <token>`) sent by the Contextos extension.

---

## 1. Local Development

1. `backend/.env` is already gitignored (never commit `.env`). Copy `backend/.env.example` if creating on another machine.
2. Install dependencies & run locally:
   ```bash
   cd backend
   npm install
   npm run dev
   ```
3. Health check:
   ```bash
   curl http://localhost:8080/health
   ```

---

## 2. One-Time GCP Setup (Secret Manager + Artifact Registry)

Set your project (`protfolio-b8314`) and enable required APIs:
```bash
gcloud config set project protfolio-b8314
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com
```

Create the Artifact Registry repo (if not created yet):
```bash
gcloud artifacts repositories create contextos \
  --repository-format=docker \
  --location=europe-west1
```

Store your Gemini API key securely in **Secret Manager** (never in GitHub or Dockerfile):
```bash
printf "YOUR_GEMINI_API_KEY" | gcloud secrets create gemini-api-key --data-file=-
```
*(If the secret already exists, add a new version instead: `printf "YOUR_GEMINI_API_KEY" | gcloud secrets versions add gemini-api-key --data-file=-`)*

Grant the Cloud Run runtime service account access to read `gemini-api-key`:
```bash
PROJECT_NUMBER=$(gcloud projects describe protfolio-b8314 --format="value(projectNumber)")
gcloud secrets add-iam-policy-binding gemini-api-key \
  --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" \
  --role="roles/secretmanager.secretAccessor"
```

---

## 3. Deploy from GitHub to Cloud Run

### Option 1: Google Cloud Build Trigger (Direct GitHub → GCP)
Connect your GitHub repository in **Cloud Build → Triggers**, point it to `backend/cloudbuild.yaml`, and push to `main`.

### Option 2: GitHub Actions (`.github/workflows/deploy-backend.yml`)
Add `GCP_SA_KEY` (a service account JSON with `Cloud Run Admin`, `Artifact Registry Writer`, and `Service Account User`) in **GitHub → Settings → Secrets and variables → Actions**. Pushing to `backend/**` on `main` automatically builds the Docker image and deploys to Cloud Run.

### Option 3: Manual `gcloud` deploy from your laptop
```bash
cd backend
gcloud run deploy contextos-api \
  --source . \
  --region europe-west1 \
  --no-invoker-iam-check \
  --set-env-vars "FIREBASE_PROJECT_ID=protfolio-b8314,REQUIRE_FIREBASE_AUTH=false,ALLOWED_ORIGINS=chrome-extension://*" \
  --set-secrets "GEMINI_API_KEY=gemini-api-key:latest"
```

---

## 4. Connect the Chrome Extension to Cloud Run

Once Cloud Run gives you the service URL (e.g. `https://contextos-api-xxxxx-ew.a.run.app`):
1. Put it in `contextos/.env` (local, gitignored):
   ```env
   VITE_API_BASE_URL=https://contextos-api-xxxxx-ew.a.run.app
   ```
2. Rebuild the extension:
   ```bash
   cd contextos
   npm run build
   ```
3. Optional tightening: once you publish the extension and know its fixed ID, set `ALLOWED_ORIGINS=chrome-extension://<EXTENSION_ID>` and `REQUIRE_FIREBASE_AUTH=true` on Cloud Run.
