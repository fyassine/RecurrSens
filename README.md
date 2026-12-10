# RecurrSens

**Clinical voice-data platform for recurrent laryngeal nerve paresis: patients record pre- and post-operative voice samples from their own phone via QR code, an AI service scores them asynchronously with Grad-CAM explanations, and clinicians export a research-ready dataset.**

![CI](https://github.com/fyassine/RecurrSens/actions/workflows/ci.yml/badge.svg)
![Python](https://img.shields.io/badge/Python-3.12-blue)
![Django](https://img.shields.io/badge/Django-5.1-092E20)
![React](https://img.shields.io/badge/React-19-61DAFB)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED)

![Strong in-domain, weak transfer: AUC of SVD-trained models on the public corpus vs. RecurrSens clinic visits](docs/assets/results.png)

## Why it exists

Diagnosing vocal cord paralysis from voice needs paired recordings (before and after surgery) from many patients, collected consistently and under strict data-protection rules. Doing this on paper or by email does not scale. RecurrSens replaces that with a guided, login-free recording flow for patients and a role-aware dashboard for clinics, and it feeds each recording to an ML model so clinicians can see a prediction and *why* the model made it.

## What you get

| Capability | How it works |
|---|---|
| Patient workflow | 5-state machine enforced server-side: `NEW → CONSENT_GIVEN → PRE_OP_DONE → POST_OP_STARTED → POST_OP_DONE` |
| Patient-facing wizard | Opened from a QR code, no account needed; consent, demographics, guided recordings per exercise |
| Recording quality gate | In-browser waveform, playback, and RMS level check (accepted range −30 to −6 dBFS) before upload |
| Direct-to-storage upload | Browser uploads audio to S3 via pre-signed URLs, so large files never pass through Django |
| Async AI inference | Celery task calls the inference service, stores label, confidence, Grad-CAM and reasoning; 3 retries, 30 s back-off |
| Multi-center access | `SUPER_ADMIN` and `CENTER_USER` roles; center users only see and create their own center's patients |
| Research export | CSV summary + audio ZIP for completed patients; per-patient PDF with QR code |
| Live demo mode | Booth-friendly flow that stores no audio and writes no database rows (see [design decisions](#design-decisions-and-trade-offs)) |

## Key results

The ML models are developed in a separate research repo and served to this platform as an inference service. They were trained on the public Saarbrücken Voice Database (SVD, 836 speakers) and then tested on visits collected with RecurrSens itself.

| Setting | Model | ROC-AUC (95% CI) | Notes |
|---|---|---|---|
| SVD, held-out speakers (126 speakers, 133 sessions) | FiLM (HuBERT + eGeMAPS, age/sex conditioned) | **0.938** (0.816 to 0.978) | 0.937 ± 0.007 over 5 seeds; sensitivity 0.88, specificity 0.82, Brier 0.107 |
| SVD, held-out speakers | gradCAM-Pro (ResNet-50 on mel-spectrograms) | 0.905 | Grad-CAM maps shown to clinicians |
| SVD, held-out speakers | biovoiceNet (Praat biomarkers) | 0.907 | Rule-based thresholds scored 0.725 on the same held-out speakers |
| RecurrSens clinic visits (220 visits, 27 paresis) | FiLM | 0.545 (0.401 to 0.683) | No better than chance within the CI |
| RecurrSens clinic visits | biovoiceNet, Praat rules | 0.645 (0.528 to 0.743) | Best of the four, still weak |

Speaker-grouped splits are used everywhere. An earlier audit found that naive session-level splits leaked speakers between train and test, which is fixed.

**The honest takeaway:** the models work in-domain and do not yet transfer to clinic recordings. Eight SVD/clinic training strategies (pooling, up-weighting, fine-tuning, per-corpus normalisation, domain-adversarial) were tested with participant-grouped cross-validation, and none improved significantly over SVD-only. With only 6 paresis participants in the clinic corpus, every clinic CI is wide. That is why this platform exists: it collects the paired pre- and post-operative data needed to close the gap.

## Architecture

```mermaid
graph TD
    Phone["Patient phone (QR link)"] -->|HTTPS| Nginx
    Clinician["Clinician browser"] -->|HTTPS| Nginx
    Nginx -->|/api, /admin| Django["Django + DRF (Gunicorn)"]
    Nginx -.->|serves| SPA["React SPA"]
    Phone -.->|pre-signed PUT| Garage[("Garage S3: audio")]
    Django --> PG[("PostgreSQL 16")]
    Django -->|presign, read| Garage
    Django -->|enqueue| Redis[("Redis")]
    Redis --> Celery["Celery worker"]
    Celery -->|/predict, /reasoning| Inference["Inference service (separate)"]
    Celery --> PG
```

Full write-up with data model and endpoint tables: [docs/architecture.md](docs/architecture.md).

| Layer | Choice |
|---|---|
| Frontend | React 19, Vite, TypeScript, Mantine 7, Tailwind CSS |
| Backend | Django 5.1, Django REST Framework, Python 3.12 |
| Data | PostgreSQL 16, Garage (self-hosted S3) |
| Async | Celery 5 + Redis 7 |
| Auth | JWT (SimpleJWT, rotating refresh tokens) for staff; UUID token for patients |
| Ops | Docker Compose (dev / demo / staging / prod overlays), Nginx, GitHub Actions (Ruff + backend tests, image build, deploy) |

## Quickstart

Needs Docker, Docker Compose and Node.js 22+.

```bash
git clone https://github.com/fyassine/RecurrSens.git && cd RecurrSens
cp .env.example .env        # defaults work for local development
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d
cd frontend && npm install && npm run dev
```

Open **http://localhost:5173**. The backend container applies migrations, loads the exercise fixtures and creates a default superuser on start. API runs at `http://localhost:8000/api/`, Django admin at `http://localhost:8000/admin/`.

Run the tests:

```bash
docker compose exec backend python manage.py test --verbosity=2
```

> The AI model is served by a separate inference service (`INFERENCE_SERVICE_URL`). Without it the platform still works end to end; predictions simply stay `TODO`.

<details>
<summary>Key environment variables</summary>

```env
DJANGO_SECRET_KEY=change-me-in-production
ALLOWED_HOSTS=localhost
DB_NAME=stimmbandlaesion
S3_BUCKET=stimmbandlaesion
S3_ACCESS_KEY=GK000000000000000000000000      # Garage key format, see .env.example
GARAGE_RPC_SECRET=<openssl rand -hex 32>
GARAGE_ADMIN_TOKEN=<openssl rand -hex 32>
INFERENCE_SERVICE_URL=http://inference:8001
DATA_RETENTION_DAYS=3
```

Full list in [.env.example](.env.example).
</details>

## Design decisions and trade-offs

- **Pre-signed uploads instead of proxying audio through Django.** Recordings are large and many; letting the browser PUT straight to S3 keeps Gunicorn workers free. Cost: an extra `presign → upload → confirm` round trip and a confirm step to avoid orphaned objects.
- **UUID-in-QR as the patient credential.** Patients are often elderly and on a clinic visit; forcing account creation would kill completion rates. The UUID is unguessable and scoped to a restricted serializer that hides AI results and sensitive fields. Cost: it is a bearer token, so anyone with the link can act as that patient until the workflow completes.
- **Server-enforced state machine.** All transitions go through one `advance_patient_step()` service, which also stamps dates and triggers inference, so the frontend cannot skip consent or reorder phases.
- **Celery for inference, not a synchronous call.** Model latency and GPU availability should never block an upload or a page load. Cost: results arrive later, so the UI treats predictions as eventually available.
- **Self-hosted S3 (Garage) instead of cloud storage.** Patient audio stays on infrastructure under our control, in line with the data-protection requirements. A migration script from the earlier MinIO setup is in [scripts/](scripts/).
- **Live-demo flow is deliberately separate from the clinical flow.** The clinical path persists everything by design; the demo path stores no audio and no rows, so it has a different data-protection contract and the two are never merged. Details: [docs/research/live-demo-qr-flow.md](docs/research/live-demo-qr-flow.md).

## Limitations and future work

- **Models do not yet transfer to clinic data** (AUC about 0.55 on 220 visits, see [key results](#key-results)); the clinic corpus has only 6 participants with paresis, and most healthy labels are assumed rather than laryngoscopy-confirmed.
- The model is not bundled: inference is a separate service, and the live-demo inference is currently a stub.
- CI runs Ruff and the backend test suite; frontend tests (Vitest) are not yet in the pipeline.
- Garage runs single-node, so there is no storage redundancy beyond backups.
- Patient access is bearer-token based; short-lived or one-time tokens would be a stronger model.
- Planned: more confirmed-paresis participants, device-controlled pre/post-op analysis (recording device is unknown for many visits), and promoting a retrained model bundle to the serving service.

## My role and context

<!-- Fill in: lab/chair, supervisor, clinic partner, time frame (repo started April 2026). -->
Research software built for a clinical voice-analysis study on vocal cord paresis. I designed and built it end to end as the sole committer: backend and API, patient and clinician frontends, storage and inference integration, CI/CD, and deployment (Docker Compose, Nginx, staging/demo/production environments).

## Repository layout

```
backend/     Django project (config/) and the patients app: models, services, tasks, tests
frontend/    React + Vite SPA (clinician dashboard, patient wizard, live demo)
nginx/       Reverse proxy config
garage/      S3 storage config
scripts/     Storage init and migration helpers
docs/        Architecture, API endpoints, deployment, backup, center management
.github/     CI, staging, demo and production deploy workflows
```

## Documentation

[Architecture](docs/architecture.md) · [API endpoints](docs/endpoints.md) · [Development](docs/development.md) · [Deployment](docs/deployment.md) · [Backups](docs/backup.md) · [Center and user management](docs/center-management.md)

## License

No license has been chosen yet; all rights reserved by default. <!-- add LICENSE (e.g. MIT) or state the terms here -->
