import { describe, expect, it, vi } from 'vitest'
import { EpochGuard } from './epochGuard'

describe('EpochGuard (async render & song switch isolation)', () => {
  it('invalidates stale render and song callbacks and runs owned cleanups', () => {
    const guard = new EpochGuard()
    const cleanupA = vi.fn()

    const tokenA = guard.nextSong()
    guard.registerCleanup(cleanupA)
    expect(guard.isCurrent(tokenA)).toBe(true)

    const tokenARerender = guard.nextRender()
    expect(cleanupA).toHaveBeenCalledTimes(1)
    expect(guard.isCurrent(tokenA)).toBe(false)
    expect(guard.isSameSong(tokenA)).toBe(true)
    expect(guard.isCurrent(tokenARerender)).toBe(true)

    const tokenB = guard.nextSong()
    expect(guard.isCurrent(tokenARerender)).toBe(false)
    expect(guard.isSameSong(tokenARerender)).toBe(false)
    expect(guard.isCurrent(tokenB)).toBe(true)
  })
})
