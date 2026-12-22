# RC Panel Simulator app: how it is built and how to update it

Updated: 22 Dec 2026 (Panel builder added). Built the same way as the PCB Firmware Tracker (GitHub Pages + Supabase), with its own Supabase project.

## Where things live
- **Live app (GitHub Pages):** https://hazratali-0909.github.io/Rc-panel-simulator/ (repo `hazratali-0909/Rc-panel-simulator`, public, branch `main`, root folder).
- **Code:** every file of the `rc-panel-simulator` folder, at the root of the repo. NO firmware files in GitHub.
- **Data + firmware:** Supabase project `brhjrbxuacbplhmemwin` (URL `https://brhjrbxuacbplhmemwin.supabase.co`).
  - Private bucket `simulator`: `fw/` = 4 built-in firmware images, `requests/` = files of new panel requests.
  - Table `panel_requests` (new panel requests).
  - Table `team(email, role admin|editor|viewer, name)`, same shape as the tracker's. Function `sim_role()`:
    - admin / editor / viewer can open the simulator
    - admin / editor can also save new panel requests
  - Login: this project's own users (Authentication → Users). Sign-ups OFF.
- Publishable (anon) key of this project in `config.js` (safe to be public). NEVER the service_role / secret key.

## First setup (once)
1. Supabase SQL Editor: run `supabase-setup-simulator.sql`. Then add the team in table `team` (email, role), and a login per email: Authentication → Users → Add user → Create new user (auto confirm).
2. Supabase → Storage → bucket `simulator` → create folder `fw` → upload the 4 files from `firmware_for_supabase/fw/`:
   - `fw_p2c34.json`
   - `fw_ui_u3.json`
   - `fw_bmc_main.json`
   - `fw_bmc_ui.json`
3. Open `rc-panel-simulator/config.js` and replace `YOUR-ANON-KEY` with this project's publishable (anon) key: Supabase → Project Settings → API keys.
4. GitHub → New repository `rc-panel-simulator` (Public) → **Add file → Upload files**.
   - Drag in **everything inside** the `rc-panel-simulator` folder, including the `vendor` and `datasheets` subfolders → Commit changes.
5. Repo → **Settings → Pages → Source: Deploy from a branch, `main`, `/ (root)`** → Save.
6. Supabase → Authentication → URL Configuration → Redirect URLs: add `https://hazratali-0909.github.io/Rc-panel-simulator/`.
7. After 1–2 minutes, open the link and sign in with the email and password made in step 1.
   - This is a separate Supabase project, so the login is separate from the tracker's (a password can be the same, but it is set separately).

## Install on laptop / phone
- Laptop (Chrome / Edge): Install icon in the address bar.
- Phone: browser menu → Add to Home screen.

## Team
- New member: Authentication → Users → Add user, then add the email + role to table `team`.
- Remove: delete the row from `team`, and the user from Authentication.

## How to ship an update
Claude.ai does NOT keep the working files between chats. **The files in the GitHub repo are the source of truth.**
1. Open a new chat in the project "Controller IoT MQTT". Attach:
   - this notes file
   - the repo as a zip: GitHub repo → green **Code** button → **Download ZIP**
   Then describe the change.
2. Claude gives only the changed files (and says which folder each goes in), plus a `.sql` file if the database must change.
3. If there is a `.sql` file, run it in the Supabase SQL Editor **before** uploading the files.
4. GitHub repo → Add file → Upload files → drop the new files (same names replace the old ones) → Commit changes.
   - For a file inside a folder (`vendor/…`, `datasheets/…`): first open that folder in the repo, then Upload files there.
   - To make a new folder: Add file → Create new file → type `foldername/readme.txt` → Commit, then upload into it.
5. Wait 1–2 minutes, then Ctrl + F5. Installed apps pick the update up on the next open.
6. New built-in firmware: replace the file in Supabase bucket `simulator/fw/`. Never put it in GitHub.

## Small changes without Claude
GitHub → open the file → pencil ✏️ → edit → Commit changes. Examples:
- the key in `config.js`
- a number in `components.json` (change only the number; keep commas, quotes and brackets)

## Undo a bad update
GitHub → open the file → **History** → open the older version → copy its content back with the pencil. Or give Claude a screenshot of the file history.

## Datasheets
- Put the PDFs in the repo's `datasheets/` folder. Name them without spaces, max 25 MB each.
- Tell Claude which PDF belongs to which component. Claude then updates `components.json` (Refer) / `components_bmc.json` (BMC) with the file name and the nameplate values.
- The repo is public: only maker datasheets here, never wiring diagrams, BOM, schematics or firmware.
- Datasheets uploaded inside the app (Components tab) stay in that one browser only.

## Other copy
The older claude.ai artifact "RC Panel Simulator" is a separate copy and is not updated any more. The GitHub app is the main one.

## Panel builder (+ Add new panel), from 22 Dec 2026
- Page `newpanel.html`: describe a panel on the same RC main + UI board without code:
  - relays R1–R9: what each one switches (compressor with kW and phase, fans, SV, heater, agitator, pump…)
  - DI1–DI10: what switch is wired (mains present, voltage relay, HP / LP switch, door, MCB aux…)
  - T1–T5 and A/0–A/2: where each sensor is fitted
  - supply: 1 or 3 phase, inverter kVA, battery
  - main .elf (required) and UI .elf (optional)
- Saved in table `panel_requests` (`data.kind = 'builder'`). The .elf files go to bucket `simulator/requests/<id>/`.
  - Admin / editor can save panels.
  - Every team member can open them.
- `custom.html?id=<id>` runs the panel. Tabs: Wiring view (drawing made from the settings), Panels, Fault report (conditions made from the settings), Test lab, Debug, Panel setup.
- Files: `plant_gen.js` (generic model), `scenarios_gen.js`, `wiring_gen.js`, `panelstore.js`, `custom.html`, `custom.js`, `newpanel.html`, `newpanel.js`.
- Limits:
  - The firmware logic is exact.
  - Temperatures and pressures come from a generic model: one cooled space, R404A-like pressures, and a compressor that stalls if restarted against high pressure.
  - Refer and BMC keep their own detailed models.
  - Names of firmware scenarios / issues come from a chosen set (Refer-like, BMC-like or numbers). The Debug tab needs a Debug build .elf.

## Do not
- Do not upload `fw_*.json`, `.elf`, `.bin` or `.hex` to GitHub: the repo and the Pages site are public. Firmware is confidential (QC F7).
- Do not make the `simulator` bucket public.

## What stays in each person's browser (not shared)
- .elf uploaded in the Firmware tab of the Refer / BMC pages (Panel builder firmware is shared, see above)
- Own test scenarios (share them with Test lab → Export / Import)
- Edited component values
- Regression results
