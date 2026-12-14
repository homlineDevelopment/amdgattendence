# AMDG Staff & Intern Management Portal

A Google Apps Script web app. Staff sign in with their Google Workspace account. Data lives in a Google Sheet, and photos and ID cards live in Google Drive.

## Files

| File | Purpose |
|---|---|
| `Code.gs` | Backend: data, access control, Drive files, ID card generation |
| `Index.html` | The web page (admin and staff views) |
| `appsscript.json` | Manifest: timezone, OAuth scopes, web app access (domain only) |

## What it does

- **Admin:** view and search all staff and interns (filter by Staff, Intern, Active, Disabled, Exited), create and edit records, upload photos, generate PDF ID cards, disable or reactivate access, and record exits. Records are never deleted.
- **Staff / intern:** sign in with Google, view their own profile, and download their ID card.
- **ID card:** 54 × 85.6 mm, portrait, with photo, name, position, role, department, ID, and join date. Generated as a PDF in the "ID Cards" Drive folder and shared with the person. Regenerate after profile changes.
- **Aadhar number is not collected**, as requested.

## Setup (one time, about 15 minutes)

1. **Edit the admin list.** Open `Code.gs` and change `ADMIN_EMAILS` to your admin accounts. They must be on your Workspace domain.
2. **Create the project.** Go to https://script.google.com, click **New project**, and name it "AMDG Staff Portal".
3. **Add the files.** Delete the default `Code.gs` content and paste in this folder's `Code.gs`. Click **+ > HTML** and create a file named `Index` (the `.html` is added automatically), then paste in `Index.html`. Replace `appsscript.json` via **Project Settings > Show "appsscript.json" manifest file**, then paste this folder's version.
4. **Run setup.** In the editor, choose `setup` from the function dropdown and click **Run**. Approve the permissions prompt. This creates:
   - the Google Sheet "AMDG Staff Database"
   - the Drive folder "AMDG Staff Portal" with "Photos" and "ID Cards" subfolders
5. **Deploy the web app.** Click **Deploy > New deployment > Web app**:
   - **Execute as:** Me (the admin who deployed it)
   - **Who has access:** Anyone within *your domain name*
   - Click **Deploy**, then open the URL. Share that URL with staff.

Keep the deployment on "Execute as: Me". Data stays in the admin account's Drive, and staff never need Drive or Sheet access.

## Adding a staff member

1. Open the portal and click **+ New staff / intern**.
2. Enter details. The login email must be the person's Google Workspace email.
3. Save. The person can now sign in and see their own profile.
4. Upload a photo, then click **Generate ID card**.

Anyone whose email is not in the sheet, or whose status is not Active, sees "Access denied."

## Things to confirm

- **Timezone** is set to Asia/Kolkata in `appsscript.json`. Change it if needed.
- **Brand colour** is a placeholder navy (`#1F3A5F`) in `Code.gs`. Replace it with the official colour.
- **Logo:** the card shows the text "AMDG" for now. Adding the real logo needs a small change to the card function, which I can make once you send the file.
- **Drive folder layout:** the requirements document's Drive section did not come through in text form, so this uses a simple layout (root folder, Photos, ID Cards). Tell me if you want a different structure.

## Limits

- The app works only for accounts on your Workspace domain. Personal Gmail accounts are refused.
- Apps Script has daily quotas (for example, email and Drive operations). For a small organisation this is fine.
- Only one admin deployment owns the data. If that admin leaves the organisation, transfer the project and the Drive folder ownership first.
