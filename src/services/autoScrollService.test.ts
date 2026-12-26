import { describe, expect, it, vi } from 'vitest'
import { AutoScrollController, type AutoScrollSnapshot } from './autoScrollService'

describe('AutoScrollController (Scenario C: countdown, hands-free scroll, manual-scroll yield, background pause)', () => {
  it('runs 3-second countdown, scrolls smoothly, yields immediately on manual scroll, and pauses on background', () => {
    let scrollTop = 0
    const maxScrollTop = 1000
    let fakeNow = 0
    let rafQueue: Array<(ts: number) => void> = []
    let timerQueue: Array<() => void> = []
    const states: AutoScrollSnapshot[] = []
    const wakeHints: boolean[] = []

    const ctrl = new AutoScrollController(
      {
        getScrollPosition: () => ({ scrollTop, maxScrollTop }),
        applyScrollTop: (next) => { scrollTop = next },
        onStateChange: (s) => states.push(s),
        onWakeLockHint: (keep) => wakeHints.push(keep),
        now: () => fakeNow,
        scheduleFrame: (cb) => { rafQueue.push(cb); return rafQueue.length },
        cancelFrame: () => { rafQueue = [] },
        setCountdownTimer: (cb) => { timerQueue.push(cb); return timerQueue.length },
        clearCountdownTimer: () => { timerQueue = [] },
      },
      40,
    )

    ctrl.startWithCountdown(3)
    expect(ctrl.getSnapshot()).toMatchObject({ phase: 'countdown', countdownRemaining: 3 })
    expect(wakeHints[wakeHints.length - 1]).toBe(true)

    // Tick 3 -> 2 -> 1 -> scrolling
    timerQueue.shift()!()
    expect(ctrl.getSnapshot().countdownRemaining).toBe(2)
    timerQueue.shift()!()
    expect(ctrl.getSnapshot().countdownRemaining).toBe(1)
    timerQueue.shift()!()
    expect(ctrl.getSnapshot().phase).toBe('scrolling')

    // Advance 250ms at 40 px/s -> +10px
    fakeNow = 250
    rafQueue.shift()!(fakeNow)
    expect(scrollTop).toBe(10)

    // User manually scrolls -> MUST yield immediately and never fight!
    expect(ctrl.notifyUserScroll()).toBe(true)
    expect(ctrl.getSnapshot()).toMatchObject({ phase: 'paused_user', manualYieldCount: 1 })
    expect(wakeHints[wakeHints.length - 1]).toBe(false)

    // Resume and verify background interruption pauses cleanly
    ctrl.resume()
    expect(ctrl.getSnapshot().phase).toBe('scrolling')
    expect(ctrl.notifyBackground()).toBe(true)
    expect(ctrl.getSnapshot().phase).toBe('paused_background')

    ctrl.stop()
    expect(ctrl.getSnapshot().phase).toBe('idle')
    void vi
  })
})
