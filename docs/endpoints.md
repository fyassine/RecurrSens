# Endpoint Access Map

This document shows where each service can be accessed in development and production.

## Source of Truth

- [docker-compose.yml](../docker-compose.yml)
- [docker-compose.dev.yml](../docker-compose.dev.yml)
- [docker-compose.prod.yml](../docker-compose.prod.yml)
- [nginx/default.conf](../nginx/default.conf)
- [backend/config/urls.py](../backend/config/urls.py)
- [backend/patients/urls.py](../backend/patients/urls.py)
- [docs/architecture.md](architecture.md)
- [docs/server.md](server.md)

## Service Access in Browser

| Service | Dev URL | Prod URL | Notes |
|---|---|---|---|
| Frontend (React) | http://localhost:5173 | https://recurrsens.eu/ | Vite dev server in dev, nginx-served SPA in prod. See [frontend/vite.config.ts](../frontend/vite.config.ts) and [nginx/default.conf](../nginx/default.conf). |
| Backend API (Django/DRF) | http://localhost:8000/api/ and via frontend /api proxy | https://recurrsens.eu/api/ | Proxy rules in [nginx/default.conf](../nginx/default.conf). Dev port mapping in [docker-compose.dev.yml](../docker-compose.dev.yml). |
| Django Admin | http://localhost:8000/admin/ | https://recurrsens.eu/admin/ | Route in [backend/config/urls.py](../backend/config/urls.py), proxy in [nginx/default.conf](../nginx/default.conf). |
| Dozzle (container logs) | Not enabled in dev override | https://recurrsens.eu/logs/ | Service in [docker-compose.prod.yml](../docker-compose.prod.yml), routed in [nginx/default.conf](../nginx/default.conf). |
| MinIO Console | http://localhost:9001 | Not exposed externally in prod | Base ports in [docker-compose.yml](../docker-compose.yml), removed in prod by [docker-compose.prod.yml](../docker-compose.prod.yml). |
| MinIO S3 API | http://localhost:9000 | Not exposed externally in prod | API endpoint, not a typical UI. Same port rules as above. |
| PostgreSQL | No browser UI | No browser UI | TCP only. Base mapping in [docker-compose.yml](../docker-compose.yml), removed in prod by [docker-compose.prod.yml](../docker-compose.prod.yml). |
| Redis | No browser UI | No browser UI | TCP only. Base mapping in [docker-compose.yml](../docker-compose.yml), removed in prod by [docker-compose.prod.yml](../docker-compose.prod.yml). |
| Celery worker | No HTTP endpoint | No HTTP endpoint | Background worker only. See [docker-compose.yml](../docker-compose.yml). |
| Celery beat | No HTTP endpoint | No HTTP endpoint | Scheduler only. See [docker-compose.yml](../docker-compose.yml). |

## Notes

- In production, PostgreSQL, Redis, and MinIO are internal-only services by design. See [docs/server.md](server.md).
- If you add Swagger/ReDoc later, include those URLs in this table as additional rows.

## Dashboard API (JWT)

Full route list: [backend/patients/urls.py](../backend/patients/urls.py). Behaviour that is not obvious from the routes:

### Centers and patient creation

| Request | Who | Notes |
|---|---|---|
| `GET /api/centers/` | SUPER_ADMIN | `[{"id", "name", "code"}]`, `code` may be `null` |
| `POST /api/patients/` | all dashboard users | Body: `patient_id` (optional), `start_post_op`, and `center` (uuid). Returns `id`, `patient_id`, `center` |
| `GET /api/patients/`, `GET /api/patients/{id}/` | | Include `center`, `center_name`, `center_code` |
| `GET /api/me/`, `GET /api/me/account/` | | Include `center_code` |

Rules for `POST /api/patients/`:

- SUPER_ADMIN must send `center` (otherwise `400` on `center`) and may send a manual `patient_id`.
- Other users always create in their own center; a sent `center` is ignored. Without a center on the profile: `403`.
- A blank `patient_id` is numbered `CODE_nnn`; if the center has no code: `400` on `patient_id`.
- CENTER_USER of a center with a code must leave `patient_id` blank (`400` otherwise).
- A manual ID (also when renaming through `PATCH`) must not start with another center's `CODE_`.
- A taken ID always returns the same message, whichever center holds it: `Diese Patienten-ID ist nicht verfügbar. Bitte wählen Sie eine andere.`

### Roles and permissions

`role` is `SUPER_ADMIN`, `CENTER_USER` or `null` (in the token, `/api/me/` and `/api/me/account/`).

- A user with role `null` gets `403` (`{"detail": …}`) on every dashboard endpoint except the two `/me` routes.
- Non-super-admins only reach their own center; other centers' records answer `404`.
- `PATCH`/`PUT /api/patients/{id}/` by a non-super-admin accepts only `pre_op_date` and `post_op_date`; any other field: `403` and nothing changes.

### Recording uploads and reassignment

A slot is (patient, phase, session, exercise). A request with a JWT counts as staff, without one as the patient link, so **dashboard uploads must send the JWT**.

| Request | Response on conflict |
|---|---|
| `POST /api/p/{token}/audio/upload/`, `…/presign/`, `…/confirm/` by staff below SUPER_ADMIN onto a filled slot | `409` `{"error": "Für diese Übung existiert bereits eine Aufnahme. Nur Super-Admins dürfen Aufnahmen ersetzen."}` |
| `PATCH /api/audio/{id}/reassign/` onto a filled slot (any role) | `409` `{"error": "Im Ziel existiert bereits eine Aufnahme für diese Übung."}` |

A malformed or unknown `session_id` / `session` answers `400`.

### Export

`GET /api/export/` — SUPER_ADMIN and CENTER_USER, always limited to the caller's center. Returns a streamed ZIP.

| Parameter | Meaning |
|---|---|
| `ids` | Comma-separated patient UUIDs. Unknown or foreign ids are dropped; if none are left: `404` |
| `new=1` | Only recordings not yet downloaded in the caller's scope (their center; super admins share one). Combines with `ids` |

| Response | Meaning |
|---|---|
| `200` | ZIP with `Content-Length`, `Content-Disposition`, `X-Export-Filename`; `X-Export-Failed: <n>` if `n` recordings are missing (see `errors.txt` inside) |
| `204` | `new=1` and nothing new (no body) |
| `404` / `400` | No accessible patient among `ids` / malformed id |
| `502` | None of the requested recordings could be fetched; nothing marked |

File name: `<patient_id>_export_<date>.zip` for a single requested patient, `neue_sprachproben_<date>.zip` with `new=1`, else `patienten_export_<date>.zip`.

Folders: `<patient_id>/prae_op/`, `prae_op_<n>/` from the second pre-op visit, `post_op_<n>/` (`post_op/` without session); duplicate names get `_2`, `_3`.

Recordings are marked as downloaded only after the server has handed out the whole body. Behind a buffering reverse proxy that means "handed to the proxy".

### No data expiry

Patient data does not expire and is never deleted automatically. `expires_at` is not part of any request or response, and the activity timeline no longer contains `expiry` events.
