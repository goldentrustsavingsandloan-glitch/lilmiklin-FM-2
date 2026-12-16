# Lilmiklin FM Staff App

Internal app for station staff. Enter a client's details and the system automatically
sends a welcome SMS plus a booking (or announcement) SMS through MNotifyBMS.

## Run it
1. Install Node.js 18 or newer
2. In this folder run (replace the values):

   MNOTIFY_API_KEY=your-key MNOTIFY_SENDER=LilmiklinFM node server.js

3. Open http://localhost:3000

The owner/admin is Adu Franklyn (0543205741). On the very first start, an activation code is sent
to that number by SMS. He taps "Activate account", enters his phone number, the code, and chooses his
password. (If SMS is not connected yet, the code is printed in the terminal.)

Without MNOTIFY_API_KEY, SMS are only simulated (printed in the terminal), which is good for testing.

## Settings (environment variables)
- ADMIN_NAME, ADMIN_PHONE: the owner account. Default: Adu Franklyn, 0543205741.
- ADMIN_PASSWORD: optional. If set, the owner logs in with it directly instead of using an SMS code.
- MNOTIFY_API_KEY: from your MNotifyBMS account
- MNOTIFY_SENDER: approved sender ID, max 11 characters
- SMS_API_URL: only if the provider gives a different SMS address
- DATA_FILE: where data is stored (point it at a persistent disk on your host)
- PORT: default 3000
- RESET_ADMIN=yes: one-time, for a forgotten owner password. On start it sends the owner a new
  activation code by SMS (or sets ADMIN_PASSWORD if you set one). Remove it afterwards.

## How logins work
- Everyone logs in with their own phone number and password.
- The admin opens the Staff tab and adds a person (name, phone, role). Choose role "Admin" to add
  another admin; any admin can add, reset, disable or remove staff. That person gets an
  activation code by SMS (valid 48 hours).
- The staff member opens the app, taps "Activate account", enters their phone number, the code,
  and chooses their own password. After that they log in normally.
- Forgot password: the admin taps "Reset password" on that person. They are logged out and get a new code.
- The admin can disable (instantly logs them out), enable, or remove a person.

Roles:
- Staff: add clients, edit records, resend SMS, change own password
- Admin: everything staff can do, plus delete records, edit the SMS wording, and manage staff

Every record shows who added it and when. Codes lock after 5 wrong tries, and logins lock for
15 minutes after repeated wrong attempts.

## Backup & restore (admin)
In the Staff tab, "Download backup" saves a file with all bookings, clients, message wording and staff
accounts (staff keep their passwords). Download one regularly, especially on free hosting, and keep the
file private because it contains staff login data.

"Restore backup" replaces everything in the app with a backup file, and logs everyone out. The app
checks the file first and refuses damaged files or ones with no admin who can log in. Before replacing
anything it saves the old data next to the data file as data.json.before-restore.

## Install on phones
Host the app online, then open its address on the phone:
- Android (Chrome): menu > Install app / Add to Home screen
- iPhone (Safari): Share > Add to Home Screen
- Computer (Chrome/Edge): install icon in the address bar

Phones only allow installing when the site uses HTTPS. Any hosting service below provides it.

## Hosting
Needs a host that can run Node.js and keep a small data file: Render, Railway, Fly.io, or a cheap VPS.
Set the environment variables in the host's dashboard. On hosts with temporary disks, attach a
persistent volume and point DATA_FILE at it, so staff accounts and bookings survive restarts.

## Files
- server.js: backend, accounts, records, SMS
- index.html, manifest.json, sw.js, icon.svg: the app screens and install files (can sit in a public/ folder or right next to server.js)
- data.json: created automatically; holds staff, clients and message wording (passwords are stored hashed)


## Offline mode
- Sign in online once on each device. A local session profile and previously loaded records are kept on that device.
- Cached bookings and client history remain viewable offline. New bookings/announcements, edits and payment updates, and deletions can be queued locally.
- Queued changes synchronise when connectivity returns. New records use a stable mutation ID to avoid duplicate creates after retry.
- SMS is not delivered offline; booking-related SMS is triggered when the queued record reaches the server.
- Staff administration, bulk SMS, templates, activity logs, SMS balance, backup/restore and fresh login/activation require internet.
- Local data is stored in browser storage on this device. Protect the phone with a screen lock and do not clear app storage while changes are pending.
- Check that the header says "Online · synced" before assuming pending changes have reached the server.
