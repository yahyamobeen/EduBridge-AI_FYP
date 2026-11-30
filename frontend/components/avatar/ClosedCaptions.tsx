'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { getCurrentAudioElement } from '@/lib/voice/useSpeech'

/** Strip raw Markdown syntax so captions never show literal `**`, `*`, etc. */
function stripMarkdown(text: string): string {
  return text
    .replace(/\*\*/g, '') // bold
    .replace(/\*(?=\S)/g, '') // italic start
    .replace(/\*(?=\s|$)/g, '') // italic end
    .replace(/__(?=\S)/g, '') // bold underline start
    .replace(/__(?=\s|$)/g, '') // bold underline end
    .replace(/_(?=\S)/g, '') // italic underscore start
    .replace(/_(?=\s|$)/g, '') // italic underscore end
    .replace(/`{1,3}/g, '') // code spans / blocks
    .replace(/#{1,6}\s/g, '') // headings
    .replace(/>\s/g, '') // blockquotes
    .replace(/~~/g, '') // strikethrough
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links -> text
    .trim()
}

/** Splits spoken text into sentences for caption display. */
function splitIntoSentences(text: string): string[] {
  return text
    .split(/([.!?।؟]+(?:\s|$))/)
    .reduce<string[]>((acc, part, idx, arr) => {
      if (!part.trim()) return acc
      const combined = part + (arr[idx + 1] ?? '')
      const last = acc[acc.length - 1]
      if (last && /[.!?।؟]\s*$/.test(last.trim()) && !/[.!?।؟]$/.test(part.trim())) {
        acc[acc.length - 1] = (last + ' ' + combined).trim()
      } else {
        acc.push(combined.trim())
      }
      return acc
    }, [])
    .filter((s) => s.length > 0)
}

/** Average speaking characters per second, used to estimate sentence duration. */
const CHARS_PER_SECOND = 14

type Props = {
  /** The full TTS text currently being spoken (from the active message). */
  text: string
  /** Web locale: 'en' | 'ur' | 'ur-Latn'. Drives LTR/RTL direction. */
  lang: string
  /** Whether TTS is currently playing/paused. */
  speaking: boolean
}

/**
 * Closed captions displayed as YouTube-style subtitles at the bottom-center
 * of the avatar viewport. Shows sentence-split chunks synchronized with the
 * TTS audio queue. Clears when speech ends.
 *
 * Direction: English ('en', 'ur-Latn') → LTR (text-start); Urdu ('ur') → RTL (text-end, dir="rtl").
 * Logical Tailwind properties are used throughout so no layout shift occurs
 * when switching between LTR and RTL locales.
 */
export function ClosedCaptions({ text, lang, speaking }: Props) {
  const isRtl = lang === 'ur'
  const cleanText = stripMarkdown(text)
  const sentences = useMemo(() => splitIntoSentences(cleanText), [cleanText])
  const [currentIndex, setCurrentIndex] = useState(0)
  const sentenceStartTimeRef = useRef(0)
  const sentenceDurationsRef = useRef<number[]>([])

  useEffect(() => {
    if (!speaking || sentences.length === 0) {
      setTimeout(() => setCurrentIndex(0), 0)
      sentenceStartTimeRef.current = 0
      sentenceDurationsRef.current = []
      return
    }

    sentenceDurationsRef.current = sentences.map((s) => Math.max(0.6, s.length / CHARS_PER_SECOND))
    sentenceStartTimeRef.current = performance.now()
    setTimeout(() => setCurrentIndex(0), 0)
  }, [speaking, sentences])

  useEffect(() => {
    if (!speaking || sentences.length === 0 || sentenceDurationsRef.current.length === 0) return

    let rafId: number | null = null

    const tick = () => {
      if (!speaking) return
      const el = getCurrentAudioElement()
      const elapsed = el
        ? el.currentTime
        : (performance.now() - sentenceStartTimeRef.current) / 1000
      let total = 0
      let idx = 0
      for (let i = 0; i < sentenceDurationsRef.current.length; i++) {
        total += sentenceDurationsRef.current[i] ?? 0
        if (elapsed < total) {
          idx = i
          break
        }
        idx = i
      }
      setCurrentIndex(Math.min(idx, sentences.length - 1))

      if (elapsed < total) {
        rafId = requestAnimationFrame(tick)
      } else {
        setCurrentIndex(sentences.length - 1)
      }
    }

    rafId = requestAnimationFrame(tick)
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
    }
  }, [speaking, sentences])

  if (!speaking || sentences.length === 0) return null

  const current = sentences[currentIndex] ?? ''

  return (
    <div
      role="region"
      aria-label="closed captions"
      aria-live="polite"
      dir={isRtl ? 'rtl' : 'ltr'}
      className={`inline-flex items-center justify-center gap-2 px-4 py-2 rounded-full bg-black/60 backdrop-blur-sm text-white ${
        isRtl ? 'text-end' : 'text-start'
      } max-w-[80%]`}
    >
      <span className="text-body-md font-semibold">{current}</span>
    </div>
  )
}
