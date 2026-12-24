# Center & User Management Guide

This guide explains how to create clinical centers (Zentren), create center-scoped users, and assign patients to centers.

---

## Role overview

| Role | Can see | Create patients | Advance status / sessions | Edit patient data | Replace a recording | Delete patients | Export / Download | Django Admin |
|---|---|---|---|---|---|---|---|---|
| **SUPER_ADMIN** | All patients across all centers | ✅ (chooses the center) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ (needs *staff*) |
| **CENTER_USER** | Only their own center's patients | ✅ (own center) | ✅ | Prä-OP and Post-OP date only | ❌ | ❌ | ✅ (own center) | ❌ |
| no profile | Nothing | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |

- **Every user needs a `UserProfile`.** Without one they can log in but get no data (`403`). Exception: Django superusers are always SUPER_ADMIN, whatever their profile says.
- A new profile defaults to `CENTER_USER`, which requires a center.
- Migration `0018` gave every user who existed without a profile a `SUPER_ADMIN` profile, i.e. the access they had before.
- Django Admin is not limited by center, so only SUPER_ADMINs with *staff status* can enter it, regardless of Django permissions.
- CENTER_USERs can fill empty recording slots but not overwrite a recording. Patients can re-record through their link as before.

---

## Step 1 — Open Django Admin

Navigate to **http://recurrsens.eu/admin/** and log in with your superuser account.

---

## Step 2 — Create a Center (Zentrum)

1. In the sidebar click **Patienten → Zentren → Zentrum hinzufügen**
2. Enter the center name (e.g. `MRI`, `Uniklinikum Leipzig`)
3. Optionally enter a **Kürzel** (see below)
4. Click **Speichern**

> The center name is used as the display label everywhere and must be unique.

### Center codes and patient numbering

The **Kürzel** is 2–10 characters, `A–Z` and `0–9` only (input is upper-cased), and unique.

- **With a code**, patients are numbered automatically: `MRI_001`, `MRI_002`, …. CENTER_USERs of that center cannot type their own ID. A SUPER_ADMIN may still enter one by hand.
- **Without a code**, every patient ID has to be entered by hand.
- A number is never reused, also not after a patient has been deleted. Numbering continues after the highest existing `CODE_<number>` ID.
- Hand-typed IDs must not start with another center's `CODE_`.
- Changing or adding a code never renames existing patients.

Migration `0017` sets the code `MRI` on the center named exactly `MRI`; all other centers start without one.

---

## Step 3 — Create a Django user for the center

1. Go to **Authentifizierung und Autorisierung → Benutzer → Benutzer hinzufügen**
2. Set a **username** and **password**, then click **Speichern und weiterbearbeiten**
3. On the detail page you can leave all permission checkboxes empty — access is controlled by the `UserProfile` (Step 4), not by Django's built-in system. Until the profile exists the user sees nothing

---

## Step 4 — Assign the user to a center and role

1. Go to **Patienten → Benutzerprofile → Benutzerprofil hinzufügen**
2. Select the **Benutzer** you just created
3. Set **Rolle** to `CENTER_USER`
4. Set **Zentrum** to the center you created in Step 2
5. Click **Speichern**

> For an additional super admin, create a `UserProfile` with role `SUPER_ADMIN` and leave the center blank. Tick *staff status* on the user if they should use Django Admin.

---

## Step 5 — Assign existing (legacy) patients to a center

Patients created before the center structure was introduced have `center = NULL` and are visible only to SUPER_ADMIN users. To make them visible to a CENTER_USER, assign them to a center.

### Option A — Management command (bulk, recommended for one-time migration)

Run inside the backend container:

```bash
docker compose exec backend python manage.py assign_center "MRI"
```

This assigns **all unassigned patients** (center = NULL) to the center named `MRI`.

Additional flags:

```bash
# Preview without saving
python manage.py assign_center "MRI" --dry-run

# Reassign ALL patients (even those already in another center)
python manage.py assign_center "MRI" --all
```

If the center name doesn't exist the command will list available centers and exit without modifying any data.

### Option B — Django Admin (individual or small groups)

1. Go to **Patienten → Patienten**
2. Use the **Zentrum** filter on the right sidebar to show patients with no center assigned (select the `---------` option)
3. Click a patient → edit the **Zentrum** field directly → **Speichern**

---

## Step 6 — Verify

Log in as the CENTER_USER account. You should see only the patients assigned to that center. Deleting patients is only available to SUPER_ADMIN. CENTER_USERs can download their own center's recordings, either everything or only what is new since their center's last download (see [Downloads](#downloads)).

---

## Downloads

- A CENTER_USER's ZIP only ever contains their own center's patients.
- "New recordings" means: not yet downloaded by anyone **in the same center**. All SUPER_ADMINs share one separate scope, so an admin download does not affect what a center sees as new, and vice versa.
- Every successful download marks its recordings (full, selected or new-only). An interrupted or failed one marks nothing, and a recording that could not be fetched stays new (it is listed in `errors.txt`).
- A re-recording is new again.
- Migration `0019` marks recordings made before a patient's last export as downloaded for SUPER_ADMINs. For centers, everything starts as new.

---

## Summary checklist

- [ ] Create center in Django Admin → Zentren
- [ ] Create Django user (no special permissions needed)
- [ ] Create UserProfile linking user → center → role = CENTER_USER
- [ ] Assign legacy patients: `python manage.py assign_center "<center-name>"`
- [ ] Log in as the new user and verify patient visibility
