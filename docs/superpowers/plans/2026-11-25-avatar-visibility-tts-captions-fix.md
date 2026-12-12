# Avatar Tutor Fix Plan — Visibility, Auto-TTS, Closed Captions

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the three reported defects in the 3D avatar tutor experience — (1) avatar not visible when the panel opens, (2) TTS not starting automatically after the LLM answer completes, (3) closed captions not shown — plus the latent defects the audit found that would break the feature later.

**Architecture:** All fixes are frontend-only in `frontend/components/avatar/`, `frontend/components/tutor/PhysicsChatView.tsx`, and `frontend/lib/voice/useSpeech.ts`. No backend or migration changes. The WebGL canvas must be mounted inside the avatar panel's viewport element (not the full-screen overlay), the lip-sync Web Audio graph must have a path to `destination` or it silences the TTS clip, and the auto-TTS call must use the real assistant message index so captions can resolve the spoken text.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Tailwind, three ^0.187.0, @pixiv/three-vrm ^3.6.0, Vitest + @testing-library/react (jsdom). Backend TTS: `POST /api/voice/speak` (`backend/app/voice/routes.py:123-168`, max `text` 1500 chars).

**Spec:** Original feature plan `docs/plans/3d-avatar-lipsync-plan.md` (AVATAR-001); audit findings below are the contract for this fix plan. Repo rules: `CLAUDE.md`, `frontend/CLAUDE.md` (plain `useState`, logical Tailwind properties, colocated tests with real `messages/en.json`, `npm test && npm run build`).

---

## Audit — Root Causes

### Issue 1: avatar window opens but avatar is not visible
- **RC1.1 (primary):** In `frontend/components/avatar/AvatarView.tsx:476-479` the `containerRef` is attached to the OUTER full-screen overlay (`fixed inset-0 z-50 flex flex-col`), and `initThree` appends the WebGL canvas to that same element (`AvatarView.tsx:184`). The actual viewport is the inner div at `AvatarView.tsx:519` — which has no ref. The canvas is therefore an in-flow flex child of the overlay, sized from the overlay's full-screen `clientWidth/clientHeight` (`AvatarView.tsx:178-179`), and it is painted UNDER the opaque inner panel (`z-20 bg-surface-container-lowest`, `AvatarView.tsx:490-495`) and the backdrop button (`absolute inset-0 z-10`, `AvatarView.tsx:485`). The canvas exists but can never be seen.
- **RC1.2 (fails later):** `dispose()` (`AvatarView.tsx:116-165`) never removes `renderer.domElement` from the DOM and never calls `renderer.dispose()` / `forceContextLoss()`. With `reactStrictMode: true` (`frontend/next.config.mjs:139`) every mount double-runs effects in dev, and every close/reopen appends another canvas while leaking a WebGL context. Browsers cap ~16 live contexts; after several toggles `new THREE.WebGLRenderer` throws and the panel shows `AvatarErrorFallback` ("avatar unavailable").
- **RC1.3 (verify after fix):** VRM scale is applied only to the `SkinnedMesh` child (`AvatarView.tsx:248-255`), not to `vrm.scene`, while the camera `lookAt(0, 0.9, 0)` (`AvatarView.tsx:192-193`) assumes a ~1.7-unit model. After the canvas is visible, confirm framing; standard three-vrm practice is `vrm.scene.scale.setScalar(VRM_SCALE)` plus a bounding-box camera fit.

### Issue 2: TTS did not start automatically
- **RC2.1 (deterministic audio killer):** `LipSyncEngine.start()` (`frontend/components/avatar/LipSyncEngine.ts:82-86`) wires `MediaElementSource → AnalyserNode` but NEVER connects anything to `audioContext.destination`. Once `createMediaElementSource(el)` runs, the audio element's output is routed exclusively through the Web Audio graph — with no path to `destination` the clip plays silently (element `currentTime` advances, status `'playing'`, zero sound). The lip-sync effect (`AvatarView.tsx:353-374`) engages the moment `captionSpeaking` flips true, i.e. right as auto-TTS starts.
- **RC2.2:** that lip-sync effect is not gated on `isOpen`, and `handleSend` sets `avatarViewOpen=true` on EVERY send even when the toggle is off (`PhysicsChatView.tsx:171`). A hidden AvatarView can therefore attach a MediaElementSource to audio started from the normal `SpeakButton` and silence that too.
- **RC2.3:** the `AudioContext` is created long after the click and `resume()` is fired but never awaited/verified (`LipSyncEngine.ts:78-80`); if it stays `suspended` the graph is silent. Separately, `element.play()` (`frontend/lib/voice/useSpeech.ts:128`) can reject with `NotAllowedError` once transient user activation (~5 s) expires during a long stream, and the `catch` silently calls `stopSpeech()`.
- **RC2.4 (fails later):** backend caps `text` at 1500 chars (`backend/app/voice/routes.py:53-56`) — longer answers get a 422 and `speak()` silently stops; `VOICE_SPEAK_LIMIT` can also 429.

### Issue 3: closed captions were not shown
- **RC3.1 (deterministic):** in the `done` handler, `assistantIdx` is assigned INSIDE the `setMessages` updater (`PhysicsChatView.tsx:249-261`), which React runs at render time — so at the `speak()` call (`PhysicsChatView.tsx:266-275`) it is still `-1` and the clip starts with `id: 'assistant--1'`. `speakingMsgIdx` then parses to `-1` (`PhysicsChatView.tsx:119-122`), so `captionText = ''`, and `ClosedCaptions` returns `null` for empty text (`ClosedCaptions.tsx:116`). The existing test only asserts `speak` was called, never with which id — that is why this passes CI.
- **RC3.2:** the captions wrapper is `absolute bottom-24 inset-x-0 z-30` (`AvatarView.tsx:543`) but its parent panel (`AvatarView.tsx:490`) is not `relative`, so captions would position against the full-screen overlay, not the panel.

### Other latent defects found
- **L4.1:** nothing returns the user to the chat prompt when the answer completes (the requirement); the panel stays open and no focus is moved (the input has no ref).
- **L4.2:** the re-trigger effect (`AvatarView.tsx:378-390`) re-calls `speak({ id: 'avatar-panel', ... })` whenever the audio element is paused — restarting under a different id breaks the caption mapping again; it also omits `gender`.
- **L4.3:** captions advance on a chars/14s time estimate from when `speaking` flips true (`ClosedCaptions.tsx:42,78-81`), not from actual audio `currentTime` — they drift from real speech.
- **L4.4:** the backdrop close button is focusable but `aria-hidden="true"` (`AvatarView.tsx:487`) — a11y violation.
- **L4.5:** `initThree`'s returned cleanup (`active = false`, `AvatarView.tsx:322-324`) is never wired into the effect, so a late `loader.load` callback can fire after close/unmount and mutate a disposed scene/state.
- **L4.6:** tests cannot see RC1.1/RC2.1 — jsdom has no WebGL, so `AvatarView.test.tsx` only exercises the error fallback; nothing asserts where the canvas is appended or how the audio graph is wired.

---

## Global Constraints

- Frontend-only changes; no backend, migration, or dependency changes (three / @pixiv/three-vrm are already in `frontend/package.json`).
- Plain `useState` — do NOT introduce `react-hook-form` or `zod` (`frontend/CLAUDE.md` §3).
- Logical Tailwind properties only (`ms`/`me`, `text-start`/`text-end`, `rtl:-scale-x-100`) — `lib/i18n-rules.test.ts` fails the build on physical classes.
- Colocated tests `<Name>.test.tsx`, Vitest + Testing Library, wrapped in `NextIntlClientProvider` with real `messages/en.json`, querying by accessible role/label.
- Verify with `cd frontend && npm test && npm run build` (build includes the TS check). Report real output.
- Per the repo update mandate (`CLAUDE.md` §4): any change here must update `frontend/Architecture/architecture.md` (and `architecture.html` if it cites these files) and append a line to `Claude/HISTORY.md` in the SAME change. Claude never commits — the owner performs all git operations.
- CSP already allows `media-src 'self' blob:` (`next.config.mjs:89`) — do not touch headers.

## Review Focus

1. **Long LLM answers (>1500 chars)** — backend rejects with 422; expected behavior: speech still plays (chunked or truncated), never silently nothing. → Task 6 test.
2. **Slow streams expiring browser autoplay activation** — `play()` rejects ~5 s after the click; expected: a visible "tap to hear" state instead of silence. → Task 6 test.
3. **Repeated open/close of the avatar panel** — leaked WebGL contexts must not eventually break rendering. → Task 2 test.
4. **Pausing TTS while the avatar is open** — must not restart under the wrong speech id or lose captions. → Task 4/8 test.
5. **RTL (Urdu) captions** — `dir="rtl"` must survive every caption change. → Task 5 test.

---

## Tasks

### Task 1: Mount the WebGL canvas inside the avatar viewport
**Files:**
- Modify: `frontend/components/avatar/AvatarView.tsx` (lines 178-184, 476-479, 490-495, 519)
- Test: `frontend/components/avatar/AvatarView.test.tsx`

**Interfaces:** Consumes nothing new. Produces: a `viewportRef` on the viewport div; `initThree` appends/sizes the renderer there.

- [ ] **Step 1: Write the failing test** in `AvatarView.test.tsx`: mock `THREE.WebGLRenderer` so `domElement` is a real `<canvas>`, render `<AvatarView isOpen .../>`, assert `viewport element contains the canvas` (query the viewport by a stable hook, e.g. add `aria-label="avatar viewport"` to the div at line 519, then `within(viewport).container.querySelector('canvas')`).
- [ ] **Step 2: Run** `npm test -- AvatarView.test.tsx` → expect FAIL (canvas is appended to the overlay root, not the viewport).
- [ ] **Step 3: Implement:** add `const viewportRef = useRef<HTMLDivElement>(null)`; attach it to the div at line 519; in `initThree` use `viewportRef.current` (with the existing zero-size fallback) for `clientWidth/clientHeight` and `appendChild(renderer.domElement)`; add `relative` to the panel div at line 490 (captions positioning, RC3.2).
- [ ] **Step 4: Run** `npm test -- AvatarView.test.tsx` → PASS.
- [ ] **Step 5: Commit** (owner performs): `fix(avatar): mount WebGL canvas inside the avatar viewport`.

### Task 2: Full renderer disposal (no stale canvases, no leaked GL contexts)
**Files:**
- Modify: `frontend/components/avatar/AvatarView.tsx` (`dispose`, lines 116-165)
- Test: `frontend/components/avatar/AvatarView.test.tsx`

- [ ] **Step 1: Failing test:** with the mocked renderer, open → close → reopen `AvatarView` (rerender `isOpen` false→true); assert exactly ONE `<canvas>` in the viewport and that `renderer.dispose` and `renderer.forceContextLoss` were called on close.
- [ ] **Step 2: Run** → FAIL (old canvas stays, dispose not called).
- [ ] **Step 3: Implement:** in `dispose()`, after the existing cleanup: `renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove()` (guard if already detached).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit.**

### Task 3: Fix the lip-sync audio graph so TTS is audible
**Files:**
- Modify: `frontend/components/avatar/LipSyncEngine.ts` (lines 76-91)
- Modify: `frontend/components/avatar/AvatarView.tsx` (lip-sync effect, lines 353-374)
- Test: `frontend/components/avatar/LipSyncEngine.test.ts`

**Interfaces:** `LipSyncEngine.start()` keeps its signature; adds `analyser.connect(audioContext.destination)` and awaited/verified context resume.

- [ ] **Step 1: Failing test** in `LipSyncEngine.test.ts`: mock `AudioContext` (`createMediaElementSource`, `createAnalyser`, `destination`, `resume` resolving); call `new LipSyncEngine({ audioElement }).start()`; assert `analyser.connect` was called with `audioContext.destination` AND `audioContext.resume()` was awaited (state `'running'` before `tick` starts).
- [ ] **Step 2: Run** → FAIL (no destination connection today).
- [ ] **Step 3: Implement:** in `start()`: `this.source.connect(this.analyser); this.analyser.connect(this.audioContext.destination)`; `await this.audioContext.resume()` inside the try (start becomes async-safe — keep `start(): void` and `void` the resume, but only begin `tick()` after resume resolves; on rejection, still connect the graph and run the loop so lip-sync degrades gracefully). In `AvatarView.tsx`, gate the effect on `isOpen` (add `isOpen` to the guard at line 354) so a hidden panel never touches the shared audio element.
- [ ] **Step 4: Run** `npm test -- LipSyncEngine AvatarView` → PASS.
- [ ] **Step 5: Commit.**

### Task 4: Auto-TTS uses the real assistant message index (fixes captions at the source)
**Files:**
- Modify: `frontend/components/tutor/PhysicsChatView.tsx` (done handler, lines 245-276; add a ref next to `streamingTextRef` at line 113)
- Test: `frontend/components/tutor/PhysicsChatView.test.tsx`

**Interfaces:** produces `speech.id === 'assistant-<index>'` where `<index>` is the real index of the assistant message in `messages`.

- [ ] **Step 1: Failing test:** in the existing "auto-triggers TTS" test (line 391), additionally assert `speak` was called with `id: 'assistant-1'` (user msg index 0, assistant index 1) — today it is called with `'assistant--1'`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement:** add `const streamingAssistantIdxRef = useRef(-1)`; set it in the `pages` handler where the assistant message is appended (`streamingAssistantIdxRef.current = updatedMessages.length`, i.e. index of the new assistant message); in `done`, use `streamingAssistantIdxRef.current` instead of the `assistantIdx` variable captured from the `setMessages` updater; reset to `-1` on `pages` (line 199).
- [ ] **Step 4: Run** → PASS, and existing avatar tests still pass.
- [ ] **Step 5: Commit.**

### Task 5: Captions render inside the panel and track real playback time
**Files:**
- Modify: `frontend/components/avatar/ClosedCaptions.tsx`
- Test: `frontend/components/avatar/ClosedCaptions.test.tsx`

- [ ] **Step 1: Failing tests:** (a) render `<ClosedCaptions text="One. Two." speaking lang="en"/>` with a mocked audio element whose `currentTime` is advanced — assert the visible sentence follows `currentTime`-based timing, not wall-clock from mount; (b) assert `dir="rtl"` when `lang="ur"`.
- [ ] **Step 2: Run** → FAIL for (a).
- [ ] **Step 3: Implement:** accept the shared audio element via `getCurrentAudioElement()` inside the tick effect; compute per-sentence estimated durations (keep `CHARS_PER_SECOND`) but measure elapsed from `audioElement.currentTime` when available, falling back to wall clock; keep the existing sentence-split/strip logic and RTL handling unchanged. Positioning is fixed by Task 1's `relative` panel (RC3.2) — no change needed here.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit.**

### Task 6: Auto-TTS robustness (long answers, autoplay rejection)
**Files:**
- Modify: `frontend/lib/voice/useSpeech.ts` (speak, lines 97-138)
- Modify: `frontend/components/tutor/PhysicsChatView.tsx` (done handler, ~line 266)
- Test: `frontend/lib/voice/useSpeech.test.ts` (create if absent), `PhysicsChatView.test.tsx`

- [ ] **Step 1: Failing tests:** (a) `speak({ text: <2000 chars> })` → assert `speakText` is called with text truncated/split to ≤1500 chars (decide: split on sentence boundaries, speak the first chunk — the avatar reads the opening of a long answer); (b) `element.play()` rejects with `NotAllowedError` → assert state does NOT silently become `'idle'`; it becomes a new `'blocked'` status (add to `SpeechStatus`) so the UI can show "tap to play".
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement:** in `speak()`, slice `text` to the first ≤1500 chars at a sentence boundary before `speakText`; in the `catch`, if the error is a play() rejection, `setState({ id, status: 'blocked' })` instead of `stopSpeech()`; export the status so `SpeakButton`/`AvatarView` can offer resume on next gesture (`resumeSpeech()` already re-plays). Keep one-audio-at-a-time semantics.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit.**

### Task 7: Return to the chat prompt when the answer finishes
**Files:**
- Modify: `frontend/components/tutor/PhysicsChatView.tsx`

- [ ] **Step 1: Failing test:** with avatar toggle on, send a query; after `done` and after speech ends (`speak` mocked to drive `useSpeech` state to `playing` then `idle`), assert the avatar region is gone (`queryByRole('region', { name: '3D tutor avatar' })` null) and `document.activeElement` is the chat input.
- [ ] **Step 2: Run** → FAIL (panel stays open today).
- [ ] **Step 3: Implement:** add `inputRef` on the text input (line 936); an effect on `speech.status` — when `avatarViewOpen && speech.status === 'idle'` after having played (track previous status in a ref), `setAvatarViewOpen(false)` and `inputRef.current?.focus()`. Keep manual close behavior unchanged.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit.**

### Task 8: Minor cleanups found in the audit
**Files:**
- Modify: `frontend/components/avatar/AvatarView.tsx` (lines 322-324, 378-390, 487)

- [ ] **Step 1:** wire `initThree`'s returned `active = false` cleanup into the mount effect (line 342-348) so a late VRM load can't touch a disposed scene.
- [ ] **Step 2:** guard the re-trigger effect (378-390) so it never calls `speak()` while `el.paused` due to a user pause — pass `gender: ttsGender` through a prop and skip when status is `'paused'` (needs `useSpeech().status` in AvatarView or a new prop from PhysicsChatView).
- [ ] **Step 3:** remove `aria-hidden="true"` from the focusable backdrop button (line 487).
- [ ] **Step 4:** Run `npm test -- Avatar` → PASS; run lint.
- [ ] **Step 5: Commit.**

### Task 9: Verify and update docs
- [ ] Run `cd frontend && npm test` → report real output (all green).
- [ ] Run `cd frontend && npm run build` → report real output (includes TS check).
- [ ] Manual smoke in `npm run dev`: toggle on → ask → avatar visible with idle animation during streaming → TTS speaks automatically with lip-sync → captions visible bottom-center of the panel → panel closes and focus returns to the input when speech ends.
- [ ] Update `frontend/Architecture/architecture.md` (+ `architecture.html` if it cites these files) and append to `Claude/HISTORY.md` in the same change (repo update mandate, `CLAUDE.md` §4). Do NOT commit — the owner performs all git operations.
A quick summary of the three root causes, in case it's useful while you save the file:
1. Avatar invisible — the WebGL canvas is appended to the full-screen overlay div (AvatarView.tsx:476-479 + :184), not the panel viewport (:519, which has no ref), so the opaque z-20 panel paints over it. Additionally dispose() never removes the canvas or releases the GL context, so repeated open/close leaks contexts until rendering fails outright.
2. TTS silent — LipSyncEngine.start() connects MediaElementSource → AnalyserNode but never to audioContext.destination (LipSyncEngine.ts:82-86), so the moment lip-sync engages it swallows all audio; compounded by an unverified AudioContext.resume() and a silently-swallowed play() rejection.
3. No captions — assistantIdx is read from inside a setMessages updater that hasn't run yet, so auto-TTS starts with id: 'assistant--1'; captionText then resolves to '' and ClosedCaptions renders nothing (PhysicsChatView.tsx:249-275).