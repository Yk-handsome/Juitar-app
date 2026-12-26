export interface EpochToken {
  songSwitchEpoch: number
  renderEpoch: number
}

export class EpochGuard {
  private songSwitchEpoch = 0
  private renderEpoch = 0
  private cleanups: Array<() => void> = []

  current(): EpochToken {
    return {
      songSwitchEpoch: this.songSwitchEpoch,
      renderEpoch: this.renderEpoch,
    }
  }

  nextRender(): EpochToken {
    this.flushCleanups()
    this.renderEpoch += 1
    return this.current()
  }

  nextSong(): EpochToken {
    this.flushCleanups()
    this.songSwitchEpoch += 1
    this.renderEpoch += 1
    return this.current()
  }

  isCurrent(token: EpochToken): boolean {
    return (
      token.songSwitchEpoch === this.songSwitchEpoch &&
      token.renderEpoch === this.renderEpoch
    )
  }

  isSameSong(token: EpochToken): boolean {
    return token.songSwitchEpoch === this.songSwitchEpoch
  }

  registerCleanup(fn: () => void): void {
    this.cleanups.push(fn)
  }

  flushCleanups(): void {
    const items = this.cleanups.splice(0, this.cleanups.length)
    for (const fn of items) {
      try {
        fn()
      } catch {
        // Cleanup callbacks must never block song switching or re-render
      }
    }
  }
}
