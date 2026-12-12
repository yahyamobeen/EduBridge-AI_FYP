import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AvatarToggle } from './AvatarToggle'

function renderToggle({ isOpen = false, label = 'Avatar' } = {}) {
  return render(<AvatarToggle label={label} isOpen={isOpen} onToggle={vi.fn()} />)
}

describe('AvatarToggle', () => {
  it('renders an icon-only button with no visible text', () => {
    renderToggle()

    const btn = screen.getByRole('button', { name: 'Avatar' })
    expect(btn).toBeInTheDocument()
    // No text node inside the button
    expect(btn.textContent?.trim()).toBe('')
    // Contains an SVG icon
    expect(btn.querySelector('svg')).toBeInTheDocument()
  })

  it('has aria-label, aria-pressed, and title attributes', () => {
    renderToggle({ label: 'Open Avatar' })

    const btn = screen.getByRole('button', { name: 'Open Avatar' })
    expect(btn).toHaveAttribute('aria-label', 'Open Avatar')
    expect(btn).toHaveAttribute('aria-pressed', 'false')
    expect(btn).toHaveAttribute('title', 'Open Avatar')
  })

  it('toggles aria-pressed when parent re-renders with isOpen=true', () => {
    const onToggle = vi.fn()
    const { rerender } = render(
      <AvatarToggle label="Avatar" isOpen={false} onToggle={onToggle} />,
    )

    const btn = screen.getByRole('button', { name: 'Avatar' })
    expect(btn).toHaveAttribute('aria-pressed', 'false')

    // Click toggles via onToggle; parent re-renders with isOpen=true
    fireEvent.click(btn)
    expect(onToggle).toHaveBeenCalledTimes(1)
    rerender(<AvatarToggle label="Avatar" isOpen={true} onToggle={onToggle} />)
    expect(screen.getByRole('button', { name: 'Avatar' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    // Click again; parent re-renders with isOpen=false
    fireEvent.click(screen.getByRole('button', { name: 'Avatar' }))
    expect(onToggle).toHaveBeenCalledTimes(2)
    rerender(<AvatarToggle label="Avatar" isOpen={false} onToggle={onToggle} />)
    expect(screen.getByRole('button', { name: 'Avatar' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  it('renders with isOpen=true as pressed', () => {
    renderToggle({ isOpen: true })

    const btn = screen.getByRole('button', { name: 'Avatar' })
    expect(btn).toHaveAttribute('aria-pressed', 'true')
  })
})
