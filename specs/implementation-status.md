# Folium — Feature & Requirement Implementation Status

Tracks progress against [v0.1.md](./v0.1.md) feature by feature.

## Features Implemented

| Feature | Scope / Requirements | Status | Tests | Notes |
|---|---|---|---|---|
| **Feature 0** | Project Scaffold, Tauri 2 Skeleton & Tropical Theme (`ADR-001`..`ADR-011`, `Section 9`, `Section 14`) | Complete | `tests/app.test.tsx` (1/1 pass) | Warm sand, lagoon teal, palm green, hibiscus coral palette; distraction-free layout. |
| **Feature 1** | Storage Abstraction, Core Models & Local Provider (`FR-003`, `FR-004`, `FR-005`) | Complete | `tests/storage.test.ts` (7/7 pass) | Models, filename/MIME validation, `MemoryLocalProvider`, `IndexedDbLocalProvider`, `LocalFirstStorageService`. |
| **Feature 2** | Google OAuth 2.0 PKCE Auth & Setup Guide (`FR-001`, `AT-001`, `AT-002`, `AT-011`) | Complete | `tests/auth.test.ts` (5/5 pass) | PKCE `S256` flow, `drive.file` scope, memory-only tokens, logout/revoke, setup guide in `docs/google-oauth-setup.md`. |
| **Feature 3** | Google Drive API v3 & Folder Selection (`FR-002`, `FR-010`, `AT-003`, `AT-004`, `AT-015`) | Complete | `tests/drive.test.ts` (3/3 pass) | `GoogleDriveProvider` (multipart upload, metadata, revisions, trash), `DriveFolderSetup` UI. |
| **Feature 4** | Library Browser, Folder Navigation & Auto-Save (`FR-003`..`FR-005`, `FR-013`) | Complete | `tests/library.test.tsx` (1/1 pass) | Responsive Library breadcrumbs, `.md`/`.txt`/folder CRUD, debounced & blur auto-saving editor. |
| **Feature 5** | Lightweight Markdown Parser & Editor (`FR-007`) | Complete | `tests/markdown.test.tsx` (5/5 pass) | Safe AST parser (`#`..`####`, bold, italic, lists, checklists, sanitized links, images, blockquotes), Edit/Split/Read modes, toolbar, undo/redo, shortcuts. |
| **Feature 6** | Image Upload, Gallery & Stable References (`FR-006`, `AT-005`, `AT-012`) | Complete | `tests/images.test.tsx` (4/4 pass) | JPEG/PNG/WebP original-byte upload, paste-image, `ImageGallery`, separate viewer modal, `folium-img://` + relative path resolution. |
| **Feature 7** | Local Cache, Offline Read/Write & Restart Recovery (`FR-008`, `FR-009`, `AT-006`, `AT-007`, `AT-010`) | Complete | `tests/cache.test.ts` (3/3 pass) | `CacheManager` (3 cache strategies, referenced image caching, safe cache eviction, restart recovery), online/offline & pending indicators. |
| **Feature 8** | Synchronisation Engine & Conflict Resolution (`FR-010`, `FR-011`, `AT-008`, `AT-009`, `AT-013`) | Complete | `tests/sync.test.ts` (4/4 pass) | Revision-aware `SyncEngine`, exponential backoff, deletion tracking, conflict copy preservation & `ConflictResolver` UI. |
| **Feature 9** | Local Search & Indexing (`FR-012`, `AT-014`) | Complete | `tests/search.test.tsx` (3/3 pass) | Rebuildable `SearchIndex`, title/content search, type & folder filters, Recent tab, <500ms at 5,000 notes verified. |
| **Feature 10** | Settings, Cache Management, Export & Optional Encryption (`FR-017`, `Section 10.4`) | Planned | — | — |

## Functional Requirements Coverage

| ID | Requirement | Status |
|---|---|---|
| FR-001 | Google account authentication | Complete |
| FR-002 | Google Drive folder selection and initialisation | Complete |
| FR-003 | Browse folders and files | Complete |
| FR-004 | Create, read, update and delete TXT files | Complete |
| FR-005 | Create, read, update and delete Markdown files | Complete |
| FR-006 | Upload, view and delete images | Complete |
| FR-007 | Basic Markdown editor | Complete |
| FR-008 | Local file caching | Complete |
| FR-009 | Offline read and write | Complete |
| FR-010 | Google Drive synchronisation | Complete |
| FR-011 | Synchronisation conflict detection | Complete |
| FR-012 | Search notes | Complete |
| FR-013 | Automatic saving | Complete |
| FR-014 | Responsive web interface | Complete |
| FR-015 | Android application | Scaffolded (Tauri 2 config; requires Android SDK to compile) |
| FR-016 | Windows desktop application | Scaffolded (Tauri 2 config; requires Windows host/SDK to compile) |
| FR-017 | Application settings and storage management | Planned |
