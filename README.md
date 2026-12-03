# TabKeeper

A Chrome extension (Manifest V3) to save, search and restore browser sessions. Local-first: everything lives in
`chrome.storage.local`. Cloud sync through an optional Google sign-in is available when the build is configured for it.

- See every open tab grouped by window or domain. Sort, filter stale tabs, multi-select, and close with Undo.
- Save sessions (all windows, tab groups, pinned tabs) and restore them to the original windows, a new window, the
  current window, or in place of your current tabs.
- Saved sessions: star, tag, sort, filter, rename windows, remove tabs, and add tabs by dragging (or with "Add to…").
  A session can track a live window and stay in sync with it.
- History: automatic snapshots every few minutes, plus a snapshot when you close a window.
- Search across open tabs and saved sessions: `"phrase"`, `-exclude`, `url:`, `title:`, `tag:`.
- Import URLs from any text, a OneTab export, or a TabKeeper backup. Export as links, Markdown, CSV or JSON.
- Optional: sign in with Google to sync sessions and history snapshots between computers.

## Install (unpacked)

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick this folder.
3. Click the toolbar icon (or press Alt+Shift+D) to open the dashboard.

## Tests

The pure logic (search, export formats, import parsing, backup validation, sync planning) is in `parse.js`.

```
node --test
```

Requires Node 18 or newer. There are no dependencies and no build step.

## Cloud sync setup

Sync is turned off unless `config.js` is filled in. Without it, the Account section in Settings says so and
everything stays local.

1. **Firebase project.** Create one at <https://console.firebase.google.com>.
2. **Auth.** Go to Authentication > Sign-in method and enable the **Google** provider.
3. **Firestore.** Create a Firestore database in **production mode**. Then deploy the rules in `firestore.rules`,
   either by pasting them into Firestore > Rules or with `firebase deploy --only firestore:rules`.
4. **OAuth client.** In the Google Cloud console for the same project, go to APIs & Services > Credentials and create
   an **OAuth 2.0 Client ID** of type **Web application**. Add this Authorized redirect URI:
   `https://<extension-id>.chromiumapp.org/`
   - The extension ID is listed on `chrome://extensions`. For an unpacked install, the ID comes from the folder path, so
     it changes if the folder moves or another machine loads it. To keep the ID fixed, add a `"key"` to
     `manifest.json`:
     - Pack the extension once (`chrome://extensions` > Pack extension) to get a `.pem` file. Keep it private and never
       commit it.
     - Get the public key from the `.pem`, for example
       `openssl rsa -in key.pem -pubout -outform DER | openssl base64 -A`, and put it in `"key"`.
     - Or upload the extension to the Chrome Web Store developer dashboard (as a draft is enough) and copy the public
       key it shows.
   - If the OAuth client belongs to a different Google Cloud project than Firebase, add its client ID under
     Authentication > Sign-in method > Google > **Whitelist client IDs from external projects**.
5. **config.js.** Fill in `FIREBASE.apiKey` and `FIREBASE.projectId` (Project settings > General > Web API key and
   Project ID) and `GOOGLE_CLIENT_ID`. These are public identifiers, not secrets. Access control comes from
   `firestore.rules`.

Data layout: `users/{uid}/sessions/{sessionId}` holds `{ data: <session JSON>, updated: <ms>, deleted: <bool>, auto: <bool> }`.
Deleting a session leaves a `deleted: true` doc behind so other devices delete it too. Settings > "Delete my cloud
data" removes every doc for the account and signs out. Sessions on the computer are kept.

### Costs and limits

- The Firestore free tier allows 20,000 writes and 50,000 reads per day.
- Auto snapshots every 5 minutes come to about 288 writes per user per day, plus edits. Each sync lists every doc for
  the user, so reads grow with the number of sessions times the number of syncs. Turn off "Sync history snapshots",
  or raise the snapshot interval, to cut both.
- A full sync (on the auto-snapshot alarm, at sign-in, and on "Sync now") lists only each doc's metadata and downloads
  just the docs that changed. Edits in between are pushed about 10s later without listing.
- A session whose JSON is over 900 KB is not synced. Settings shows how many were skipped.

### Limitations

- Conflicts are settled by each device's clock: the newer `updated` time wins. A device with a wrong clock can lose
  edits, or have its edits overwrite newer ones.
- Deletions are remembered for 30 days. A device that stays offline longer than that can bring deleted sessions
  back when it syncs again.
- History snapshots sync by default. Turn this off with "Sync history snapshots" in Settings.
- Each device's "keep last N snapshots" setting only trims its own copy. Snapshots it trims stay in the cloud and on
  other devices.
- "Delete my cloud data" signs out every other device at its next sync and does not re-upload their data.

### Publishing

A store listing that syncs user data to your backend needs a **privacy policy**. You must also fill in the Chrome Web
Store **data-use disclosure**: browsing history and website content, meaning tab URLs and titles, are sent to your
Firebase project.
