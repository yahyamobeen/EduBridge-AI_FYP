'use client'

import { useSyncExternalStore } from 'react'
import { speakText } from '@/lib/api/endpoints'

/**
 * One audio element for the whole application.
 *
 * Every speaker button on every chat surface goes through this module, so
 * exactly one clip can play at a time: starting a new one stops the old one and
 * aborts its in-flight synthesis request. The state lives outside React so a
 * message that re-renders (or a list that virtualises) cannot leave a second
 * `Audio` playing behind it.
 */
export type SpeechStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'blocked'

export type SpeechState = {
  /** The control that owns the current clip, or null when nothing is active. */
  id: string | null
  status: SpeechStatus
}

const IDLE: SpeechState = { id: null, status: 'idle' }

let state: SpeechState = IDLE
let audio: HTMLAudioElement | null = null
let objectUrl: string | null = null
let abort: AbortController | null = null

/** Returns the currently playing audio element, or null when none is active.
 *  Used by the 3D avatar lip-sync engine to connect an AnalyserNode. */
export function getCurrentAudioElement(): HTMLAudioElement | null {
  return audio
}
/**
 * Monotonic token. A request that finishes after being superseded (a newer
 * speaker was pressed, or the clip was stopped) compares its captured value
 * against this and discards its result instead of starting a second clip.
 */
let token = 0

const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function setState(next: SpeechState) {
  state = next
  emit()
}

function releaseAudio() {
  if (audio) {
    audio.onended = null
    audio.onerror = null
    audio.pause()
    audio = null
  }
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl)
    objectUrl = null
  }
}

/** Stop whatever is playing and abort any synthesis still in flight. */
export function stopSpeech() {
  token += 1
  if (abort) {
    abort.abort()
    abort = null
  }
  releaseAudio()
  if (state.status !== 'idle' || state.id !== null) setState(IDLE)
}

export function pauseSpeech() {
  if (audio && state.status === 'playing') {
    audio.pause()
    setState({ ...state, status: 'paused' })
  }
}

export function resumeSpeech() {
  if (!audio) return
  if (state.status === 'paused') {
    void audio.play()
    setState({ ...state, status: 'playing' })
  } else if (state.status === 'blocked') {
    // The clip is already synthesized; only playback was refused. Retry it and
    // fall back to 'blocked' if the browser refuses again.
    const mine = token
    setState({ ...state, status: 'playing' })
    void audio.play().catch(() => {
      if (mine === token) setState({ ...state, status: 'blocked' })
    })
  }
}

/** POST /voice/speak rejects text longer than this (backend max_length). */
const MAX_SPEAK_TEXT = 1500

/** Sentence-ending punctuation: Latin, Urdu/Arabic and Devanagari. */
const SENTENCE_ENDINGS = ['.', '!', '?', '؟', '۔', '।']

/**
 * Fit `text` within the backend's 1500-char limit: cut at the last
 * sentence-ending punctuation inside the first 1500 chars, else hard-cut.
 */
function truncateForSpeech(text: string): string {
  if (text.length <= MAX_SPEAK_TEXT) return text
  const head = text.slice(0, MAX_SPEAK_TEXT)
  let cut = -1
  for (const ending of SENTENCE_ENDINGS) {
    const at = head.lastIndexOf(ending)
    if (at > cut) cut = at
  }
  return cut >= 0 ? head.slice(0, cut + 1) : head
}

/**
 * Synthesize `text` and play it, replacing whatever was playing.
 *
 * `language` is the tutor's reply language (`en` / `ur` / `ur-Latn`); the
 * backend converts Roman Urdu to Urdu script and picks the matching voice.
 */
export async function speak(opts: {
  id: string
  text: string
  language?: string
  gender?: string
}): Promise<void> {
  const text = truncateForSpeech(opts.text.trim())
  if (!text) return

  // One audio at a time: stop the previous clip and abort its request.
  stopSpeech()
  const mine = token
  setState({ id: opts.id, status: 'loading' })

  const controller = new AbortController()
  abort = controller
  try {
    const blob = await speakText(text, opts.language, opts.gender, controller.signal)
    if (mine !== token) return

    objectUrl = URL.createObjectURL(blob)
    const element = new Audio(objectUrl)
    element.crossOrigin = 'anonymous'
    audio = element
    element.onended = () => {
      if (mine === token) stopSpeech()
    }
    element.onerror = () => {
      if (mine === token) stopSpeech()
    }

    try {
      await element.play()
    } catch {
      if (mine !== token) return
      // Playback was refused (e.g. NotAllowedError once transient user
      // activation expired during a long stream). Keep the clip so the user
      // can resume it with a fresh gesture; surface it as 'blocked'.
      setState({ id: opts.id, status: 'blocked' })
      return
    }
    if (mine !== token) {
      // A stop arrived while the browser was starting playback.
      releaseAudio()
      return
    }
    setState({ id: opts.id, status: 'playing' })
  } catch {
    if (mine === token) stopSpeech()
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): SpeechState {
  return state
}

const SERVER_SNAPSHOT: SpeechState = IDLE
function getServerSnapshot(): SpeechState {
  return SERVER_SNAPSHOT
}

/** Subscribe a component to the shared player's state. */
export function useSpeech(): SpeechState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
