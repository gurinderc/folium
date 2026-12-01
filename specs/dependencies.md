# Folium — Dependency Justification Register

Per **Section 16, Rule 9** of [v0.1.md](./v0.1.md), every external dependency must be justified before introduction.

## Runtime Dependencies (Frontend / Shared Core)

| Package | Purpose | Justification |
|---|---|---|
| `react` | UI component rendering | Required by ADR-009 / Section 3.1 (`React + TypeScript`). |
| `react-dom` | Browser/WebView DOM binding | Required companion for `react` on Web, Windows WebView2, and Android WebView. |

*No external state-management, CSS framework, routing, Markdown, or editor libraries are added; custom lightweight implementations keep bundle footprint minimal and auditable.*

## Development & Test Dependencies

| Package | Purpose | Justification |
|---|---|---|
| `typescript` | Static type checking | Required by Section 3.1 (`React + TypeScript`). |
| `vite` | Build tool and dev server | Minimal, fast standard bundler compatible with Tauri 2 and static web hosting. |
| `@vitejs/plugin-react` | React JSX transform for Vite | Standard Vite React plugin. |
| `vitest` | Unit & integration test runner | Required by Section 16, Rule 6 (automated tests alongside implementation). |
| `jsdom` | Browser DOM simulation in tests | Enables testing React components and browser storage adapters cleanly in Node. |
| `@testing-library/react` | Component behavior assertions | Tests UI interactions against acceptance criteria without brittle internals. |
| `@testing-library/jest-dom` | DOM assertion matchers | Concise accessibility/DOM assertions in component tests. |
| `@types/react`, `@types/react-dom` | TypeScript declarations | Required for strict TypeScript checking of React components. |

## Native Shell (`src-tauri/`)

| Crate | Purpose | Justification |
|---|---|---|
| `tauri` (v2) | Native application shell | Required by ADR-001 / Section 3.1 (Tauri 2 for Windows & Android). |
| `serde`, `serde_json` | IPC payload serialization | Required by Tauri command serialization. |
