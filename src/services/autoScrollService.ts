export type AutoScrollPhase =
  | 'idle'
  | 'countdown'
  | 'scrolling'
  | 'paused_user'
  | 'paused_manual'
  | 'paused_background'
  | 'completed'

export interface AutoScrollSnapshot {
  phase: AutoScrollPhase
  countdownRemaining: number
  speedPxPerSec: number
  manualYieldCount: number
}

export interface AutoScrollCallbacks {
  getScrollPosition: () => { scrollTop: number; maxScrollTop: number }
  applyScrollTop: (nextTop: number) => void
  onStateChange: (snapshot: AutoScrollSnapshot) => void
  onWakeLockHint?: (keepAwake: boolean) => void
  now?: () => number
  scheduleFrame?: (cb: (ts: number) => void) => number
  cancelFrame?: (id: number) => void
  setCountdownTimer?: (cb: () => void, ms: number) => number
  clearCountdownTimer?: (id: number) => void
}

export class AutoScrollController {
  private readonly callbacks: AutoScrollCallbacks
  private phase: AutoScrollPhase = 'idle'
  private countdownRemaining = 0
  private speedPxPerSec = 36
  private manualYieldCount = 0
  private rafId: number | null = null
  private timerId: number | null = null
  private lastTimestamp = 0
  private fractionalCarry = 0
  private programmaticStepActive = false

  constructor(callbacks: AutoScrollCallbacks, initialSpeed = 36) {
    this.callbacks = callbacks
    this.speedPxPerSec = this.clampSpeed(initialSpeed)
  }

  private clampSpeed(speed: number): number {
    return Math.max(12, Math.min(140, Math.round(speed)))
  }

  private now(): number {
    return this.callbacks.now ? this.callbacks.now() : performance.now()
  }

  private requestFrame(cb: (ts: number) => void): number {
    return this.callbacks.scheduleFrame ? this.callbacks.scheduleFrame(cb) : window.requestAnimationFrame(cb)
  }

  private cancelFrame(id: number): void {
    if (this.callbacks.cancelFrame) this.callbacks.cancelFrame(id)
    else window.cancelAnimationFrame(id)
  }

  private setTimer(cb: () => void, ms: number): number {
    return this.callbacks.setCountdownTimer ? this.callbacks.setCountdownTimer(cb, ms) : window.setTimeout(cb, ms)
  }

  private clearTimer(id: number): void {
    if (this.callbacks.clearCountdownTimer) this.callbacks.clearCountdownTimer(id)
    else window.clearTimeout(id)
  }

  getSnapshot(): AutoScrollSnapshot {
    return {
      phase: this.phase,
      countdownRemaining: this.countdownRemaining,
      speedPxPerSec: this.speedPxPerSec,
      manualYieldCount: this.manualYieldCount,
    }
  }

  isProgrammaticScroll(): boolean {
    return this.programmaticStepActive
  }

  isActiveOrPaused(): boolean {
    return this.phase !== 'idle' && this.phase !== 'completed'
  }

  setSpeed(speedPxPerSec: number): AutoScrollSnapshot {
    this.speedPxPerSec = this.clampSpeed(speedPxPerSec)
    this.emit()
    return this.getSnapshot()
  }

  adjustSpeed(delta: number): AutoScrollSnapshot {
    return this.setSpeed(this.speedPxPerSec + delta)
  }

  startWithCountdown(seconds = 3): void {
    this.clearTimers()
    const total = Math.max(0, Math.min(10, Math.floor(seconds)))
    this.callbacks.onWakeLockHint?.(true)
    if (total === 0) {
      this.beginScrolling()
      return
    }
    this.phase = 'countdown'
    this.countdownRemaining = total
    this.emit()
    const tick = () => {
      if (this.phase !== 'countdown') return
      this.countdownRemaining -= 1
      if (this.countdownRemaining <= 0) {
        this.countdownRemaining = 0
        this.beginScrolling()
      } else {
        this.emit()
        this.timerId = this.setTimer(tick, 1000)
      }
    }
    this.timerId = this.setTimer(tick, 1000)
  }

  private beginScrolling(): void {
    this.clearTimers()
    this.phase = 'scrolling'
    this.countdownRemaining = 0
    this.lastTimestamp = this.now()
    this.fractionalCarry = 0
    this.callbacks.onWakeLockHint?.(true)
    this.emit()
    const loop = (ts: number) => {
      if (this.phase !== 'scrolling') return
      const deltaSec = Math.max(0, Math.min(0.25, (ts - this.lastTimestamp) / 1000))
      this.lastTimestamp = ts
      const advance = deltaSec * this.speedPxPerSec + this.fractionalCarry
      const wholePx = Math.floor(advance)
      this.fractionalCarry = advance - wholePx

      if (wholePx > 0) {
        const { scrollTop, maxScrollTop } = this.callbacks.getScrollPosition()
        if (scrollTop >= maxScrollTop - 1) {
          this.phase = 'completed'
          this.clearTimers()
          this.callbacks.onWakeLockHint?.(false)
          this.emit()
          return
        }
        const nextTop = Math.min(maxScrollTop, scrollTop + wholePx)
        this.programmaticStepActive = true
        try {
          this.callbacks.applyScrollTop(nextTop)
        } finally {
          this.programmaticStepActive = false
        }
        if (nextTop >= maxScrollTop - 1) {
          this.phase = 'completed'
          this.clearTimers()
          this.callbacks.onWakeLockHint?.(false)
          this.emit()
          return
        }
      }
      this.rafId = this.requestFrame(loop)
    }
    this.rafId = this.requestFrame(loop)
  }

  pauseManual(): void {
    if (this.phase !== 'scrolling' && this.phase !== 'countdown') return
    this.clearTimers()
    this.phase = 'paused_manual'
    this.countdownRemaining = 0
    this.callbacks.onWakeLockHint?.(false)
    this.emit()
  }

  /**
   * Hard anti-fight constraint: any user scroll gesture immediately yields control.
   */
  notifyUserScroll(): boolean {
    if (this.programmaticStepActive) return false
    if (this.phase !== 'scrolling') return false
    this.clearTimers()
    this.phase = 'paused_user'
    this.manualYieldCount += 1
    this.callbacks.onWakeLockHint?.(false)
    this.emit()
    return true
  }

  /**
   * Pauses safely when app goes to background or call interrupts.
   */
  notifyBackground(): boolean {
    if (this.phase !== 'scrolling' && this.phase !== 'countdown') return false
    this.clearTimers()
    this.phase = 'paused_background'
    this.countdownRemaining = 0
    this.callbacks.onWakeLockHint?.(false)
    this.emit()
    return true
  }

  resume(): void {
    if (
      this.phase === 'paused_user' ||
      this.phase === 'paused_manual' ||
      this.phase === 'paused_background'
    ) {
      this.beginScrolling()
    }
  }

  stop(): void {
    this.clearTimers()
    if (this.phase === 'idle') return
    this.phase = 'idle'
    this.countdownRemaining = 0
    this.callbacks.onWakeLockHint?.(false)
    this.emit()
  }

  private clearTimers(): void {
    if (this.rafId !== null) {
      this.cancelFrame(this.rafId)
      this.rafId = null
    }
    if (this.timerId !== null) {
      this.clearTimer(this.timerId)
      this.timerId = null
    }
  }

  private emit(): void {
    this.callbacks.onStateChange(this.getSnapshot())
  }

  destroy(): void {
    this.clearTimers()
    this.phase = 'idle'
  }
}
