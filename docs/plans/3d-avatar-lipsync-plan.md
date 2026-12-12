# Implementation Plan — 3D Avatar with Lip-Sync and Closed Captions

**Feature ID:** `AVATAR-001`
**Branch:** `feature/avatar-001-3d-lipsync-captions`
**Grounding docs:** `frontend/CLAUDE.md`, `Claude/RULES.md`, `Claude/DOC-SYNC-MAP.md`, `frontend/Architecture/architecture.md`, `backend/app/voice/routes.py`, `frontend/lib/voice/useSpeech.ts`, `frontend/components/tutor/PhysicsChatView.tsx`, `frontend/components/voice/SpeakButton.tsx`

**Status:** IMPLEMENTED — AVATAR-001 initial build + AVATAR-002 VRM fixes complete. All 5 issues resolved: (1) primitive sphere removed on VRM load, (2) VRM pose/idle/camera fixed, (3) captions bottom-center YouTube-style, (4) TTS audio on avatar click with AudioContext unlock, (5) audio-driven lip-sync via VRM expressionManager. Tests green, docs updated, HISTORY.md appended. Ready for user commit.

---

## 1. Codebase Audit Summary

### 1.1 AI Tutor chatbot views (where TTS/SpeakButton is used)

Only **one** component is an AI Tutor chatbot view:

| # | File | Role | TTS usage |
|---|------|------|-----------|
| 1 | `frontend/components/tutor/PhysicsChatView.tsx:775-788` | Main AI tutor chat (all books) | `SpeakButton` on each assistant message bubble; `stopSpeech()` imported from `useSpeech.ts` |

**NOT an AI Tutor chatbot** (explicitly out of scope per user decision):

| # | File | Role | TTS usage |
|---|------|------|-----------|
| 2 | `frontend/components/classroom/ChatTab.tsx:262-274` | Class-public chat between students/teachers | `SpeakButton` on each message — **DO NOT add avatar here** |

**Entry point to the tutor:** `frontend/components/tutor/SubjectModal.tsx:98-103` renders `PhysicsChatView` inside a modal dialog when a subject is chosen.

### 1.2 Existing TTS / audio playback files

| File | Purpose |
|------|---------|
| `frontend/lib/voice/useSpeech.ts` | Shared single audio player. Module-level `HTMLAudioElement` (private). `speak()` synthesizes via `speakText()` (POST `/voice/speak`), plays blob URL, `onended` → `stopSpeech()`. Exports `useSpeech()`, `speak()`, `stopSpeech()`, `pauseSpeech()`, `resumeSpeech()`. **The `audio` element reference is module-private and NOT exported — must be exported via `getCurrentAudioElement()`.** |
| `frontend/lib/voice/useDictation.ts` | STT recording hook (MediaRecorder + Web Audio level meter) |
| `frontend/components/voice/SpeakButton.tsx` | Per-message speaker control: idle/loading/playing/paused states, stop button |
| `frontend/lib/api/endpoints.ts:746-753` | `speakText(text, language, gender, signal)` → `POST /voice/speak`, returns `Blob` (MP3) |
| `frontend/lib/api/endpoints.ts:734-744` | `transcribeAudio(blob, languageHint, targetScript, signal)` → `POST /voice/transcribe` |

### 1.3 Backend voice API

| File | Endpoint | Shape |
|------|----------|-------|
| `backend/app/voice/routes.py:123-168` | `POST /api/voice/speak` | Body: `{text, voice, gender_preference, language}`. Returns MP3 audio bytes. No sentence-level timing or viseme data. |
| `backend/app/voice/routes.py:74-120` | `POST /api/voice/transcribe` | STT via faster-whisper |
| `backend/app/voice/routes.py:171-192` | `POST /api/voice/clean` | Text cleaning / sentence splitting preview |

**No sentence-level timing endpoint exists.** Lip-sync must be client-side using Web Audio API `AnalyserNode` on the playing audio element.

### 1.4 Icon library

| File | Purpose |
|------|---------|
| `frontend/components/ui/Icon.tsx` | Inline SVG icons, all decorative (`aria-hidden="true"`). Existing icons listed at `frontend/components/ui/Icon.tsx:45-356`. **No avatar/head/tutor 3D icon exists yet — must add `AvatarIcon`.** |

### 1.5 Test framework

| Item | Detail |
|------|--------|
| Runner | Vitest v4.1.10 (`frontend/vitest.config.mts`) |
| Rendering | `@testing-library/react` v16.3.2, `@testing-library/jest-dom` v7.0.0, jsdom environment |
| Pattern | Colocated `<Name>.test.tsx`, wrapped in `NextIntlClientProvider` with real `messages/en.json`, query by accessible role/label (no test ids) |
| Existing tutor test | `frontend/components/tutor/PhysicsChatView.test.tsx` (mocks `askTutor`, `listTutorSessions`, `getTutorSession`, `speakText`, `transcribeAudio`, `apiFetch`) |
| No mock layer | Deleted phase 1b. Tests stub `globalThis.fetch` or specific endpoint functions |

### 1.6 3D dependencies and assets

| Item | Status |
|------|--------|
| `three` | NOT installed — must add via npm |
| `@pixiv/three-vrm` | NOT installed — must add via npm |
| `@react-three/fiber` | NOT installed — **not used** (plain Three.js per user decision) |
| `@react-three/drei` | NOT installed — **not used** |
| `wawa-lipsync` | NOT installed — must add via npm |
| `Avatar.vrm` | User states it is in the base repository — place in `frontend/public/` |
| Fallback model | Stylized Three.js primitive head/face with animated jaw/mouth mesh (built in code, no asset needed) |
| WebGL canvas in any component | None — this feature introduces it |

---

## 2. Architecture & Data Flow

### 2.1 Current TTS flow

```
User clicks SpeakButton on assistant message
    ↓
SpeakButton calls speak({id, text, language, gender}) [useSpeech.ts]
    ↓
useSpeech.stopSpeech() — stops previous clip, aborts in-flight synthesis
    ↓
speakText() → POST /voice/speak → returns MP3 Blob
    ↓
URL.createObjectURL(blob) → new Audio(objectUrl) → element.play()
    ↓
element.onended → stopSpeech() → state = idle
```

The `audio` element is module-private in `useSpeech.ts`. New export `getCurrentAudioElement()` will expose it.

### 2.2 Proposed flow with avatar + lip-sync + captions

```
User clicks AvatarToggle (icon-only, aria-pressed) in PhysicsChatView header
    ↓
AvatarView mounts → loads Avatar.vrm from /public/ (or falls back to Three.js primitive head) → idle animation (blink/breathe)
    ↓
User clicks SpeakButton → TTS audio starts playing
    ↓
LipSyncEngine:
  - AudioContext created (or reused)
  - createMediaElementSource(getCurrentAudioElement()) → AnalyserNode
  - requestAnimationFrame loop: getByteTimeDomainData → RMS amplitude
  - wawa-lipsync: RMS → viseme weights (aa, ee, ih, oh, ou) → VRM blend shape targets
  - Fallback: RMS → jaw morph target on primitive placeholder mesh
    Synced within ±40ms via RAF aligned to audio playback position
    ↓
ClosedCaptions:
  - Subscribes to useSpeech() state
  - When status is playing/paused: shows current sentence (from TTS text, sentence-split)
  - Updates on sentence start, clears on speech end (idle)
  - LTR (en / ur-Latn) → text-start; RTL (ur) → text-end, dir="rtl"
    ↓
User clicks AvatarToggle again OR speech ends:
  - AvatarView unmounts → dispose WebGL context, geometries, textures, audio nodes, cancel RAF
```

### 2.3 Panel positioning

- **Desktop:** Collapsible side panel alongside the chat (textbook page scans, figures, chat history remain visible)
- **Mobile:** Compact top-pinned drawer or bottom sheet that does not block reading the chat/captions

### 2.4 Integration points

1. **`useSpeech.ts`** — Export `getCurrentAudioElement(): HTMLAudioElement | null`. Set `crossOrigin = 'anonymous'` on the audio element for CORS compatibility with `createMediaElementSource`.

2. **`PhysicsChatView.tsx`** — Add `AvatarToggle` button in header action row. Render `AvatarView` + `ClosedCaptions` as side panel (desktop) or drawer (mobile) when toggled open. Wire `useSpeech()` state changes to caption updates.

3. **`ClosedCaptions.tsx`** — Subscribes to `useSpeech()` state. When status is `playing`/`paused`, shows the active message's text split into sentences. Clears on `idle`. Direction follows `lang` state.

---

## 3. Component & File Breakdown

### 3.1 New files to create

| File | Purpose |
|------|---------|
| `frontend/components/avatar/AvatarToggle.tsx` | Icon-only toggle button. `aria-label`, `aria-pressed`, `title` tooltip. No visible text. |
| `frontend/components/avatar/AvatarView.tsx` | 3D avatar container (Three.js canvas). Loads Avatar.vrm or falls back to primitive head. Idle animations. Full disposal on unmount. Error boundary fallback. |
| `frontend/components/avatar/LipSyncEngine.ts` | Web Audio API + AnalyserNode. wawa-lipsync viseme mapping. RMS amplitude-to-jaw fallback. RAF loop ±40ms sync. |
| `frontend/components/avatar/ClosedCaptions.tsx` | Caption display below avatar. Sentence-split chunks. LTR + RTL. Updates on sentence start, clears on end. |
| `frontend/components/avatar/AvatarErrorFallback.tsx` | Fallback UI when WebGL or model load fails. TTS audio continues uninterrupted. |
| `frontend/components/avatar/AvatarToggle.test.tsx` | Tests: renders in PhysicsChatView, no visible text, aria-label/aria-pressed/title, click toggles. |
| `frontend/components/avatar/AvatarView.test.tsx` | Tests: mounts/unmounts cleanly, disposes WebGL resources, fallback on load failure. |
| `frontend/components/avatar/LipSyncEngine.test.ts` | Tests: reacts to analyser data, handles WebGL/asset load failure without crashing. |
| `frontend/components/avatar/ClosedCaptions.test.tsx` | Tests: captions render/update with TTS events, English LTR + Urdu RTL, clears on end. |

### 3.2 Files to modify

| File | Change |
|------|--------|
| `frontend/components/tutor/PhysicsChatView.tsx` | Add `AvatarToggle` button to header action bar (no text, icon only). Render `AvatarView` + `ClosedCaptions` when toggled open. Wire `useSpeech()` state to captions. |
| `frontend/lib/voice/useSpeech.ts` | Export `getCurrentAudioElement(): HTMLAudioElement \| null`. Set `crossOrigin = 'anonymous'` on audio element. |
| `frontend/components/ui/Icon.tsx` | Add `AvatarIcon` (3D head/avatar/tutor silhouette) matching existing inline SVG style. |
| `frontend/messages/en.json` | Add `tutor.chat.avatar` key (tooltip/aria-label). |
| `frontend/messages/ur.json` | Same key, Urdu translation. |
| `frontend/messages/ur-Latn.json` | Same key, Roman Urdu translation. |
| `frontend/Architecture/architecture.md` | Document new components, dependencies, and data flow (per DOC-SYNC-MAP). |
| `frontend/Architecture/architecture.html` | Update Mermaid diagrams if they reference changed areas (per RULES.md A4). |
| `Claude/HISTORY.md` | Append one line (per RULES.md §A2). |

### 3.3 Files NOT to touch

- `frontend/components/classroom/ChatTab.tsx` — human-to-human class chat, not an AI Tutor chatbot. Out of scope.
- `frontend/lib/api/endpoints.ts` — no new endpoints needed.
- `frontend/components/voice/SpeakButton.tsx` — no changes needed; avatar is separate from TTS controls.
- `frontend/components/tutor/SubjectModal.tsx` — no changes; it renders PhysicsChatView which handles the avatar internally.

---

## 4. Dependencies & Assets

### 4.1 npm packages to install

| Package | Purpose |
|---------|---------|
| `three` | 3D rendering engine (WebGLRenderer, Scene, Camera, Mesh, MorphTargets, AnimationMixer) |
| `@pixiv/three-vrm` | VRM model loading + blend shape (viseme) control |
| `wawa-lipsync` | Audio-to-viseme mapping (RMS → viseme weights: aa, ee, ih, oh, ou) |

No `@react-three/fiber` or `@react-three/drei` — plain Three.js only, per user decision and codebase minimal-abstraction rule.

### 4.2 3D model asset

| Asset | Location | Notes |
|-------|----------|-------|
| `Avatar.vrm` | `frontend/public/Avatar.vrm` | User-provided. Loaded at runtime. If missing, falls back to Three.js primitive head/face with animated jaw mesh. |
| Primitive head fallback | Built in code (no asset) | Stylized sphere-based head with separate jaw mesh and mouth morph targets. Built into `AvatarView.tsx`. |

### 4.3 No new backend endpoints

The existing `POST /voice/speak` returns MP3 audio. Lip-sync is derived client-side from the playing audio element via `AnalyserNode`. No backend change required.

---

## 5. Test Plan

Test framework: Vitest + `@testing-library/react` + jsdom. Colocated `.test.tsx` files. Wrapped in `NextIntlClientProvider` with real `messages/en.json`. Query by accessible role/label.

### 5.1 `AvatarToggle.test.tsx`

| Test case | Description |
|-----------|-------------|
| Renders icon-only button with no visible text | `getByRole('button', { name: <aria-label> })` exists; no text node inside button |
| Has `aria-label`, `aria-pressed`, `title` | `aria-label` set; `aria-pressed="false"` initially, `"true"` when active; `title` shows tooltip |
| Click toggles `aria-pressed` | Click → `aria-pressed="true"`; click again → `aria-pressed="false"` |
| Renders in PhysicsChatView header | Render `PhysicsChatView`, find avatar toggle by aria-label |
| Icon is visible (SVG present) | Button contains an `<svg>` element |

### 5.2 `AvatarView.test.tsx`

| Test case | Description |
|-----------|-------------|
| Mounts when avatar open, unmounts when closed | Render parent with toggle state; `AvatarView` appears/disappears |
| Disposes WebGL resources on unmount | Spy on `renderer.dispose()`, geometry/texture dispose, `audioContext.close()` called |
| Idle animation runs when not speaking | Blink/breathing morph targets animate via RAF |
| Falls back to primitive head when `.vrm` missing | Mock VRM loader to reject; primitive head renders, TTS still works |
| No WebGL context leak on remount | Multiple open/close cycles don't accumulate canvases |
| Error fallback renders on WebGL failure | `AvatarErrorFallback` shows, chat/TTS unaffected |

### 5.3 `LipSyncEngine.test.ts`

| Test case | Description |
|-----------|-------------|
| Reacts to analyser RMS data | Mock `AnalyserNode.getByteTimeDomainData` returns varying amplitude; jaw/viseme updates |
| Syncs within ±40ms tolerance | RAF timestamp vs audio currentTime delta ≤ 40ms |
| Handles WebGL context loss gracefully | `loseContext()` — engine stops RAF, no crash |
| Handles asset load failure without crashing | Model loader rejects — engine enters error state, TTS audio continues |
| Stops RAF loop on dispose | `cancelAnimationFrame` called, no pending frames |
| wawa-lipsync viseme mapping | Viseme weights (aa, ee, ih, oh, ou) applied to VRM blend shapes when available |
| RMS amplitude-to-jaw fallback | When viseme targets unavailable, jaw mesh opens/closes with amplitude |

### 5.4 `ClosedCaptions.test.tsx`

| Test case | Description |
|-----------|-------------|
| Shows caption when TTS starts speaking | Mock `useSpeech()` returns `status: 'playing'` with active message text; caption renders |
| Updates on sentence change | New sentence → caption updates |
| Clears on speech end | `status: 'idle'` → caption empty |
| English LTR renders without layout shift | `text-start`, caption aligned left |
| Urdu RTL renders without layout shift | `lang="ur"` → `dir="rtl"` / `text-end`, aligned right, no horizontal jump |
| Does not render when idle | `status: 'idle'` → no caption element |

### 5.5 `PhysicsChatView.test.tsx` (modify existing)

Add test cases:
- Avatar toggle button renders in header (`getByLabelText(<avatar label>)`)
- Avatar button has no visible text (icon-only)
- Avatar button has `aria-pressed` toggling
- Clicking avatar button mounts/unmounts avatar container
- Closed captions render when TTS plays
- Closed captions clear when TTS stops
- Urdu captions render RTL (`dir="rtl"`)

### 5.6 Verification commands

```bash
cd frontend && npm test          # Vitest, all test files
cd frontend && npm run build     # includes TypeScript check
cd frontend && npm run lint      # ESLint
cd frontend && npm run typecheck # tsc --noEmit
```

---

## 6. User Decisions (locked)

| Question | Decision |
|----------|----------|
| Q1 — 3D model | `Avatar.vrm` placed in `frontend/public/`; fallback to Three.js primitive head/face with animated jaw mesh if missing |
| Q2 — Scope | AI Tutor views only (`PhysicsChatView`); NOT `ChatTab` |
| Q3 — Stack | Plain `three` + `@pixiv/three-vrm`; no `@react-three/fiber` / `drei` |
| Q4 — Positioning | Desktop: collapsible side panel; Mobile: compact top-pinned drawer / bottom sheet |
| Q5 — Captions | Sentence-split chunks, LTR English + RTL Urdu |
| Q6 — Audio access | Export `getCurrentAudioElement()` from `useSpeech.ts`; `crossOrigin = 'anonymous'` on audio element |
| Q7 — Lip-sync lib | `wawa-lipsync` mapped to VRM viseme morph targets (`aa`, `ee`, `ih`, `oh`, `ou`); RMS amplitude-to-jaw fallback for primitive |

---

## 7. Verification & Documentation Plan

| Step | Action | Verify |
|------|--------|--------|
| 1 | Install `three`, `@pixiv/three-vrm`, `wawa-lipsync` | `npm ls` succeeds |
| 2 | Create `AvatarIcon` in `Icon.tsx` | Icon renders, no text |
| 3 | Export `getCurrentAudioElement()` + `crossOrigin` from `useSpeech.ts` | LipSyncEngine can connect AnalyserNode |
| 4 | Create avatar components + fallback | TypeScript compiles (`npm run typecheck`) |
| 5 | Wire into `PhysicsChatView.tsx` | Avatar toggle visible in header, opens/closes panel |
| 6 | Add message keys to all 3 locale files | Keys identical across `en`, `ur`, `ur-Latn` |
| 7 | Write all test files | `npm test` passes (all test files green) |
| 8 | `npm run build` + `npm run lint` | Build passes, lint clean |
| 9 | Update `frontend/Architecture/architecture.md` + `.html` | Doc cites new files at correct lines |
| 10 | Append to `Claude/HISTORY.md` | One line summarizing the change |

Per RULES.md §4 (phase gate): tests green, docs updated, `HISTORY.md` appended, then user commits.
