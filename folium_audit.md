# Folium audit: spec vs. code, security, go-live blockers, viability

Date: 2026-12-05. Compared `specs/v0.1.md` with all source in `src/`, `src-tauri/` and `tests/`.

## 1. Verdict

**Not ready to go live. Do not put notes you care about in it with sync turned on.**

- **The foundation is good.** The code is small, typed and readable, with two runtime dependencies and clean storage interfaces. Type check, build and all 36 existing tests pass.
- **Sync loses data.** I reproduced several ways that ordinary use destroys, hides or duplicates notes. The existing tests miss them because they cover mostly the simple cases.
- **Google sign-in probably won't work as designed.** This needs a real-world test before any other work (blocker 1).
- **Two of the three target platforms don't exist yet.** The Windows and Android shell does not compile as delivered.
- **The status document overstates progress.** It marks 14 of 17 requirements "Complete". I count 6 working, 8 partial and 3 not built.
- **The idea has merit** as a personal or open-source tool, but not as a mass-market product. The spec contains contradictions to settle first (section 6).

### How sure each finding is

| Label | Meaning |
|---|---|
| **Reproduced** | I ran it and saw it fail, in a test or in the real app in Chromium against a fake Google backend |
| **Code** | Clear from reading the code; not run |
| **Knowledge** | Depends on how Google behaves. This machine cannot reach Google, so check it yourself |

Nothing was tested against real Google Drive, Windows or Android.

## 2. Must be resolved before going live

Ordered by what to tackle first. IDs such as S1 refer to the tests in `repro-tests/`.

### Blockers

| # | Weak point | What happens | Where | Evidence |
|---|---|---|---|---|
| 1 | **Google sign-in design** | The app exchanges the login code without a client secret. Google normally rejects that for "Web application" clients, and the setup guide itself warns of it. Google also blocks sign-in inside embedded webviews, which is how the Windows and Android apps would attempt it. | `google-auth-provider.ts:159`, `docs/google-oauth-setup.md` | Knowledge |
| 2 | **An open note overwrites newer edits** | Leave a note open, sync in a change made on another device, keep typing, sync. The other device's text is gone from the current version, with no conflict shown. The editor never reloads after a sync. | `NoteEditor.tsx:117-151` | Reproduced in app |
| 3 | **Inserting one image never stops** | One click on **Insert** in the gallery added 27 copies in 5 seconds and kept going. Opening a different note put copies in that one too. | `NoteEditor.tsx:196-200` | Reproduced in app |
| 4 | **Edits made during an upload are lost to sync** | Text typed while that note is uploading is marked "Synced" but never uploaded. A later remote change then replaces it. | `sync-engine.ts:121, 241, 308` | Reproduced (S1) |
| 5 | **Notes leak between Google accounts** | Alice logs out and Bob signs in on the same browser. Alice's unsynced notes upload to Bob's Drive. | `App.tsx:175-187` | Reproduced (S9) |
| 6 | **Changing Drive folder wipes local notes** | After picking another folder, the next sync deletes every synced note from the device. Copies stay in the old Drive folder. | `sync-engine.ts:472-481` | Reproduced (S8) |
| 7 | **Folders over 500 items lose notes** | Only the first page of Drive results is read. The rest are treated as deleted and removed from the device: 600 notes became 500. | `drive-provider.ts:182-193` | Reproduced (S2) |
| 8 | **Images break on every other device** | Notes store `folium-img://<random local ID>`, and that ID never reaches Drive. The link fails on a second device, after clearing browser data, and in any other Markdown editor. | `images.ts:58-61` | Reproduced (S10) |
| 9 | **One click deletes a whole folder** | No confirmation, undo or trash. Notes not yet synced are erased permanently. | `LibraryView.tsx:160`, `storage-service.ts:181` | Reproduced in app |

### High priority

| # | Weak point | What happens | Evidence |
|---|---|---|---|
| 10 | Sync is manual only | Nothing uploads until **Sync Now** is pressed. 15 seconds after reconnecting, an offline note was still pending. Retry delays are calculated, but nothing schedules a retry. | Reproduced in app |
| 11 | Sync failures are invisible | When Drive returned an error, the user saw nothing. | Reproduced in app |
| 12 | Sign-in and folder choice are forgotten | Every page reload signs you out and forgets the Drive folder. When the token expires (normally 1 hour), pressing Sync drops you to the sign-in screen. | Reproduced in app |
| 13 | A failed delete brings the note back | If Drive fails while deleting, the note reappears and the deletion is forgotten. | Reproduced (S5) |
| 14 | Deleting ignores newer remote edits | A note edited on your phone and deleted on your laptop goes to Drive's trash without a conflict. | Reproduced (S6) |
| 15 | Some conflicts can't be resolved | For a note edited here and deleted there, **Keep Local** recreates the same conflict every time. | Reproduced (S7) |
| 16 | Lost connection creates duplicates | If an upload succeeds but the reply is lost, the retry creates a second copy. | Reproduced (S11) |
| 17 | Moves on Drive make notes vanish | A note moved into a subfolder on Drive disappears from the app on the next sync. | Reproduced (S4) |
| 18 | Deleting a folder trashes hidden files | A PDF you placed in that Drive folder is trashed too, though Folium never showed it. | Reproduced (S14) |
| 19 | Folder mismatches | Folders deleted on Drive stay in the app (S13). A second `Images` folder is created on Drive if you add an image before the first sync (S12). | Reproduced |
| 20 | Last edits can be dropped | A keystroke made while a save is being written is not saved (E1; I slowed the save to 100 ms to show it). A ticked checkbox is lost if you switch notes within 350 ms (E2). | Reproduced |
| 21 | Slows down as notes grow | Every autosave re-reads every note: about 0.1 s at 100 notes, 0.8 s at 1,000 and 3.9 s at 5,000. The "under 500 ms" search test covers only the in-memory lookup. All images are reloaded after each save as well. | Reproduced in app; images: Code |
| 22 | Large images | Uploads use Google's simple method, documented for files up to 5 MB. Many phone photos are larger. There is no resumable upload. | Code + Knowledge |
| 23 | Sign-in errors are hidden | If Google rejects the login, the user returns to the sign-in page with no message. A client ID typed into the form is lost during the redirect, so that route can never succeed. | Reproduced in app |

Moving a note between folders is also broken in the sync code (S3). Users can't trigger it today because there is no Move button. Fix it before adding one.

## 3. Security review

### Flaws

| Severity | Finding | Fix |
|---|---|---|
| **High** | **Logout leaves all notes readable.** After logging out, **Continue in Local-Only Mode** shows everything with no sign-in. Reproduced. | On logout, offer to remove local data, and warn about unsynced notes |
| **High** | **Cross-account leak** (blocker 5). Reproduced. | Keep a separate local database per Google account |
| **Medium** | **No Content Security Policy on the web version.** Only the Tauri config has one. | Add a policy at the host or in `index.html` |
| **Medium** | **Remote images load automatically.** Viewing a note with an external image contacts that server, revealing your IP address and when you read it. This conflicts with the spec's "no unnecessary network calls". Reproduced. | Block by default, with click to load |
| **Medium** | **Notes are stored unencrypted on the device**, and the optional encryption in section 10.4 is not built. | Rely on device encryption and say so, or build it (see section 6) |
| **Low today** | **The link filter can be bypassed.** `java<TAB>script:` passes `isSafeUrl` (E3). React 19 blocked it in my test, so it is not exploitable now, but React is the only protection. | Strip control characters, then allow only known schemes |
| **Low** | **Revoke Access always looks successful**, even offline or if Google refuses. Code. | Check the response and tell the user |
| **Low** | **The login code stays in the address bar** after a failed sign-in. Reproduced. | Clear the URL on failure too |

### Not verified

- **Known vulnerabilities in dependencies:** `npm audit` could not run here. Run it yourself, plus `cargo audit`. There is no `Cargo.lock`, so Rust builds are not repeatable.
- **Native token storage:** Android Keystore and Windows credential storage are required by section 10.2. None of that code exists yet.

### Done well

Login uses PKCE and a state check. Tokens are held only in memory. The Drive permission is the narrow `drive.file`. I found no secrets in the code, no raw HTML rendering, no telemetry and no logging of note contents. Tauri permissions are minimal.

## 4. Spec vs. code

### Functional requirements

| ID | Requirement | Status doc | Actual | Gap |
|---|---|---|---|---|
| FR-001 | Google sign-in | Complete | **Partial** | Tested only against mocks; likely rejected by Google; no session renewal |
| FR-002 | Drive folder selection | Complete | **Partial** | Choice not remembered; switching wipes local notes |
| FR-003 | Browse folders | Complete | **Working** | |
| FR-004 | TXT files | Complete | **Working** | No delete confirmation |
| FR-005 | Markdown files | Complete | **Working** | No delete confirmation |
| FR-006 | Images | Complete | **Partial** | Endless insert; links break on other devices |
| FR-007 | Markdown editor | Complete | **Working** | All listed syntax renders; no H4 button |
| FR-008 | Local caching | Complete | **Partial** | Offline options have no screen; "clear cache" frees no space (S15) |
| FR-009 | Offline use | Complete | **Partial** | Works if already open; the web app cannot be opened offline |
| FR-010 | Drive sync | Complete | **Partial** | Manual only; data-loss defects |
| FR-011 | Conflict detection | Complete | **Partial** | Misses several cases; one type can't be resolved |
| FR-012 | Search | Complete | **Working** | Slow index rebuild on every save |
| FR-013 | Autosave | Complete | **Partial** | Can drop the last edits |
| FR-014 | Responsive web | Complete | **Working** | Split view is cramped on phones |
| FR-015 | Android app | Scaffolded | **Not built** | No Android project |
| FR-016 | Windows app | Scaffolded | **Not built** | Does not compile: icon files are missing. With a placeholder icon it compiles on Linux, but it is an empty window shell |
| FR-017 | Settings and storage | Planned | **Not built** | Only account and folder controls exist |

### Acceptance scenarios

| Result | Scenarios |
|---|---|
| **Met** (using mocks) | AT-003 create note, AT-004 edit TXT, AT-005 upload image (small files), AT-007 edit offline, AT-014 search offline |
| **Partly met** | AT-006 open offline (only if already loaded), AT-008 reconnect (manual), AT-009 conflict, AT-010 interrupted sync (duplicates), AT-011 logout (notes remain), AT-013 delete, AT-015 standard files (image links are not standard) |
| **Not met** | AT-002 login without Google is denied: Local-Only Mode gives full access. AT-012 references stay valid: fails across devices |
| **Unproven** | AT-001 Google login |

AT-002's test checks a helper function the app never calls. Local-Only Mode is useful, but it isn't in the spec. Approve it there or remove it.

### Other differences from the spec

- **Native storage (6.2, ADR-003):** no SQLite, native files or Rust code. Everything uses browser storage.
- **Browser storage can be evicted:** the app never asks the browser to keep its data permanently.
- **Sync queue:** each autosave adds an entry, so one note saved 50 times shows "51 pending sync" (S16).
- **Image references (8.3):** "Remove image references" has code but no button.
- **Spec rules (section 16):** requirements have no individual acceptance criteria, and decisions are recorded only as a table.

### Milestones

| Milestone | State |
|---|---|
| 1. Proof of concept | **Not met:** real Google login and file creation have never been shown |
| 2. Core notes | Mostly done; fix images and delete safety |
| 3. Local-first | Partly done, in the browser only |
| 4. Sync | **Not met:** the exit test is "without silent data loss" |
| 5. Platforms | Not started beyond a skeleton |
| 6. Hardening | Not started |

## 5. What to do next

Effort figures are rough estimates for one experienced developer.

1. **Prove Google sign-in on each platform (2-4 days).** Real account, real Drive, one file created. The result may change the architecture, so do it first.
2. **Settle the spec decisions in section 6 (1 day).**
3. **Stop the data loss (2-3 weeks).** Blockers 2-9, then items 10-20. Fixes that remove several defects at once:
   - Re-read a note's current state before marking it synced, and clear only the queue entries that were actually uploaded.
   - Before removing a note locally, ask Drive about that specific file. Never infer deletion from a missing list entry.
   - Match files by Drive ID across the whole library, not folder by folder.
   - Reserve the Drive file ID before uploading, so a retry cannot duplicate.
   - Store images as relative paths such as `../Images/photo.png`.
4. **Finish the web version (1-2 weeks).** Automatic sync, visible errors, settings, export, offline loading, security policy, faster indexing.
5. **Build one native platform (4-8 weeks).** Android first, because offline phone use is the strongest reason for the app to exist.
6. **Harden.** Dependency audit, large-library and interrupted-sync tests on real Drive, then several weeks of your own daily use with a separate backup.

Put the project under git before starting. The uploaded folder has no history.

## 6. Is the spec viable, and is the project worth it?

### Does it solve a real problem?

**Yes, for a narrow group:** people who want plain files they own, already use Google Drive, want offline editing on Android, and don't want a subscription or a server.

The comparison below is from general knowledge, not checked today:

| Alternative | What it leaves open for Folium |
|---|---|
| Obsidian | Plain Markdown files and very capable, but its own sync is paid and Drive on Android needs workarounds |
| Joplin | Free and mature, but stores notes in its own sync format and has no built-in Google Drive sync |
| Google Keep / Docs | Free and effortless, but not plain files |
| Markor plus a Drive sync app | Closest free equivalent on Android, but two apps to set up and weak conflict handling |

- **As a personal or open-source tool: worthwhile.** The "boring, no lock-in" goal is clear and the scope is sensible.
- **As a commercial product: weak.** The spec rules out payment, free rivals are strong, and asking each user to create a Google Cloud client ID excludes most people. A public version needs one shared client ID that you own.
- **The value rests on trust.** People choose this kind of app so they never lose notes, so sync reliability matters more than any new feature.

Before investing months, use Obsidian or Markor with a Drive sync app for two weeks. If that satisfies you, Folium is a learning project. If specific things annoy you, those are your real requirements.

### Contradictions to settle in the spec

| Conflict | Recommendation |
|---|---|
| No server, no client secret and no stored browser tokens, but a web app with lasting Google login. Google does not offer all of these together. | Accept about 1-hour sessions on the web using Google's own token library. Give the native apps long-lived login through the system browser |
| "Never embed a client secret", yet Google issues one for desktop apps and expects it to be included | Allow this one exception in section 10.2; Google does not treat it as confidential |
| Your files are open to any tool, but `drive.file` lets Folium see only files it created or you explicitly picked. Notes you add to the folder another way stay invisible. | Keep `drive.file`, state the limit clearly and add an import step. Full Drive access triggers a costly Google security review |
| Optional encryption vs. "no proprietary format" and "readable without the app" | Remove encryption from version 1 |
| "Stable relative reference **or** managed ID" for images | Require relative paths; the ID option caused blocker 8 |
| No tables or code blocks, but general Markdown files are supported | Add code blocks at least; existing notes display badly without them |

### Missing from the spec

Switching accounts, trash and undo, note history, importing existing notes, file size limits, two tabs open at once, database upgrades between versions, and what happens when a Google test-mode login expires (7 days, to my knowledge).