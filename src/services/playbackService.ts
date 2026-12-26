export interface AlphaTabTempoAutomation {
  tick: number
  tempo: number
}

export interface AlphaTabMasterBarLike {
  index: number
  timeSignatureNumerator: number
  timeSignatureDenominator: number
  isRepeatStart?: boolean
  isRepeatEnd?: boolean
  repeatCount?: number
  tempoAutomations?: Array<{ value: number }>
}

export interface AlphaTabMasterBarTickLookupLike {
  start: number
  end: number
  tempo?: number
  tempoChanges?: AlphaTabTempoAutomation[]
  masterBar: AlphaTabMasterBarLike
}

export interface AlphaTabTrackLike {
  index: number
  name: string
  playbackInfo?: { isMute?: boolean; isSolo?: boolean; volume?: number }
}

export interface AlphaTabScoreLike {
  title?: string
  tempo: number
  masterBars: AlphaTabMasterBarLike[]
  tracks: AlphaTabTrackLike[]
}

export interface AlphaTabTickCacheLike {
  masterBars?: AlphaTabMasterBarTickLookupLike[]
  getMasterBar?(bar: AlphaTabMasterBarLike): AlphaTabMasterBarTickLookupLike | null
  getMasterBarStart?(bar: AlphaTabMasterBarLike): number
}

export interface AlphaTabPositionEvent {
  currentTick: number
  endTick: number
  currentTime: number
  endTime: number
}

export interface AlphaTabEventEmitter<T = void> {
  on(fn: (arg: T) => void): () => void
}

export interface AlphaTabPlayerApiLike {
  score?: AlphaTabScoreLike | null
  tickCache?: AlphaTabTickCacheLike | null
  isReadyForPlayback?: boolean
  playbackSpeed: number
  tickPosition: number
  isLooping: boolean
  playbackRange: { startTick: number; endTick: number } | null
  countInVolume: number
  metronomeVolume: number
  renderFinished: AlphaTabEventEmitter<void>
  scoreLoaded?: AlphaTabEventEmitter<AlphaTabScoreLike>
  midiLoaded?: AlphaTabEventEmitter<AlphaTabPositionEvent>
  soundFontLoaded?: AlphaTabEventEmitter<void>
  playerReady?: AlphaTabEventEmitter<void>
  error: AlphaTabEventEmitter<unknown>
  playerStateChanged: AlphaTabEventEmitter<{ state: number; stopped?: boolean }>
  playerPositionChanged: AlphaTabEventEmitter<AlphaTabPositionEvent>
  beatMouseDown?: AlphaTabEventEmitter<{ voice?: { bar?: { masterBar?: AlphaTabMasterBarLike } }; absolutePlaybackStart?: number }>
  playPause(): void
  play?(): boolean
  pause?(): void
  stop?(): void
  changeTrackMute?(tracks: AlphaTabTrackLike[], mute: boolean): void
  changeTrackSolo?(tracks: AlphaTabTrackLike[], solo: boolean): void
  renderTracks?(tracks: AlphaTabTrackLike[]): void
  tex(source: string): void
  load(data: Uint8Array): void
  destroy?(): void
}

export interface TimelineBarEntry {
  occurrenceIndex: number
  barIndex: number
  barNumber: number
  startTick: number
  endTick: number
  tempo: number
  tempoChanges: AlphaTabTempoAutomation[]
  timeSigNum: number
  timeSigDen: number
  isRepeatStart: boolean
  isRepeatEnd: boolean
}

export interface LoopTickRange {
  startBarNum: number
  endBarNum: number
  startTick: number
  endTick: number
  durationTicks: number
}

export interface LoopCycleRecord {
  cycleIndex: number
  startTick: number
  endTick: number
  wallDurationMs: number
  observedBarMin: number
  observedBarMax: number
}

export interface TrackStatusItem {
  index: number
  name: string
  muted: boolean
  solo: boolean
  visible: boolean
}

export interface PlaybackSnapshot {
  activePageId: string | null
  activePageName: string
  activePlayerCount: number
  playerReady: boolean
  isPlaying: boolean
  originalBpm: number
  sectionBpm: number
  speedRatio: number
  effectiveBpm: number
  currentBarNumber: number
  totalBars: number
  currentTick: number
  endTick: number
  currentTimeMs: number
  endTimeMs: number
  loopEnabled: boolean
  loopStartBar: number | null
  loopEndBar: number | null
  loopRangeTicks: LoopTickRange | null
  loopCompletedCount: number
  loopHistory: LoopCycleRecord[]
  countInEnabled: boolean
  metronomeEnabled: boolean
  stepUpEnabled: boolean
  stepUpIncrement: number
  tracks: TrackStatusItem[]
  timelineLength: number
  hasRepeats: boolean
  hasMeterChanges: boolean
  hasTempoChanges: boolean
}

export const TICKS_PER_QUARTER = 960

export function clampSpeedRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 1
  return Number(Math.max(0.25, Math.min(2.0, ratio)).toFixed(2))
}

export function computeEffectiveBpm(originalBpm: number, speedRatio: number): number {
  const safeBase = Math.max(20, Math.min(300, Number(originalBpm) || 90))
  return Math.max(15, Math.round(safeBase * clampSpeedRatio(speedRatio)))
}

export function computeSpeedRatioForBpm(originalBpm: number, targetBpm: number): number {
  const safeBase = Math.max(20, Math.min(300, Number(originalBpm) || 90))
  return clampSpeedRatio(targetBpm / safeBase)
}

export function formatTempoSummary(originalBpm: number, speedRatio: number, sectionBpm?: number): string {
  const ratio = clampSpeedRatio(speedRatio)
  const activeBase = sectionBpm && sectionBpm > 0 ? sectionBpm : originalBpm
  const effective = computeEffectiveBpm(activeBase, ratio)
  const ratioStr = `${ratio.toFixed(2).replace(/\.00$/, '.0').replace(/(\.\d)0$/, '$1')}×`
  if (sectionBpm && sectionBpm !== originalBpm) {
    return `原速 ${originalBpm}→当前 ${sectionBpm} BPM · ${ratioStr} · 实际 ${effective} BPM`
  }
  return `原速 ${originalBpm} BPM · ${ratioStr} · 实际 ${effective} BPM`
}

export function extractTimelineFromTickCache(
  tickCache: AlphaTabTickCacheLike | null | undefined,
  score: AlphaTabScoreLike | null | undefined,
): TimelineBarEntry[] {
  const fallbackTempo = Math.max(20, Number(score?.tempo) || 90)

  if (tickCache?.masterBars && tickCache.masterBars.length > 0) {
    let runningTempo = fallbackTempo
    return tickCache.masterBars.map((lookup, occurrenceIndex) => {
      const mb = lookup.masterBar
      const changes = Array.isArray(lookup.tempoChanges) && lookup.tempoChanges.length
        ? lookup.tempoChanges.map((tc) => ({ tick: tc.tick, tempo: Math.max(20, Number(tc.tempo) || runningTempo) }))
        : []
      if (changes.length) {
        runningTempo = changes[0].tempo
      } else if (lookup.tempo && lookup.tempo > 0) {
        runningTempo = lookup.tempo
      }
      const entryTempo = runningTempo
      if (changes.length > 1) {
        runningTempo = changes[changes.length - 1].tempo
      }
      return {
        occurrenceIndex,
        barIndex: mb.index,
        barNumber: mb.index + 1,
        startTick: lookup.start,
        endTick: Math.max(lookup.start + 1, lookup.end),
        tempo: entryTempo,
        tempoChanges: changes.length ? changes : [{ tick: lookup.start, tempo: entryTempo }],
        timeSigNum: mb.timeSignatureNumerator || 4,
        timeSigDen: mb.timeSignatureDenominator || 4,
        isRepeatStart: Boolean(mb.isRepeatStart),
        isRepeatEnd: Boolean(mb.isRepeatEnd || (mb.repeatCount && mb.repeatCount > 1)),
      }
    })
  }

  // Fallback derived strictly from real score masterBars time signatures & tempo automations (never uniform!)
  if (score?.masterBars && score.masterBars.length > 0) {
    let cursorTick = 0
    let runningTempo = fallbackTempo
    return score.masterBars.map((mb, idx) => {
      const num = mb.timeSignatureNumerator || 4
      const den = mb.timeSignatureDenominator || 4
      const barTicks = Math.round(TICKS_PER_QUARTER * 4 * (num / den))
      const autoTempo = mb.tempoAutomations?.[0]?.value
      if (autoTempo && autoTempo > 0) runningTempo = autoTempo
      const startTick = cursorTick
      cursorTick += barTicks
      return {
        occurrenceIndex: idx,
        barIndex: mb.index ?? idx,
        barNumber: (mb.index ?? idx) + 1,
        startTick,
        endTick: cursorTick,
        tempo: runningTempo,
        tempoChanges: [{ tick: startTick, tempo: runningTempo }],
        timeSigNum: num,
        timeSigDen: den,
        isRepeatStart: Boolean(mb.isRepeatStart),
        isRepeatEnd: Boolean(mb.isRepeatEnd || (mb.repeatCount && mb.repeatCount > 1)),
      }
    })
  }

  return []
}

export function findTimelineEntryAtTick(
  timeline: readonly TimelineBarEntry[],
  tick: number,
): TimelineBarEntry | null {
  if (!timeline.length) return null
  const safeTick = Math.max(0, tick)
  for (let i = 0; i < timeline.length; i += 1) {
    const entry = timeline[i]
    if (safeTick >= entry.startTick && safeTick < entry.endTick) {
      return entry
    }
  }
  return safeTick < timeline[0].startTick ? timeline[0] : timeline[timeline.length - 1]
}

export function resolveTempoAtTick(entry: TimelineBarEntry | null, tick: number, fallbackBpm: number): number {
  if (!entry) return fallbackBpm
  let tempo = entry.tempo || fallbackBpm
  for (const tc of entry.tempoChanges) {
    if (tick >= tc.tick && tc.tempo > 0) tempo = tc.tempo
  }
  return tempo
}

export function computeLoopTickRange(
  timeline: readonly TimelineBarEntry[],
  startBarNum: number,
  endBarNum: number,
): LoopTickRange | null {
  if (!timeline.length) return null
  const lo = Math.max(1, Math.min(startBarNum, endBarNum))
  const hi = Math.max(lo, Math.max(startBarNum, endBarNum))

  // Choose the tightest contiguous (startEntry, endEntry) occurrence pair so
  // selecting e.g. Bar 3..4 after a repeat picks Bar 3 (pass 2) -> Bar 4
  // instead of pulling an extra repeat pass into the loop.
  let bestStart: TimelineBarEntry | null = null
  let bestEnd: TimelineBarEntry | null = null
  let bestSpan = Number.POSITIVE_INFINITY

  for (const s of timeline) {
    if (s.barNumber !== lo) continue
    const e = timeline.find((cand) => cand.occurrenceIndex >= s.occurrenceIndex && cand.barNumber === hi)
    if (!e) continue
    const span = Math.max(1, e.endTick - s.startTick)
    if (span < bestSpan) {
      bestSpan = span
      bestStart = s
      bestEnd = e
    }
  }

  if (!bestStart) {
    bestStart = timeline.find((e) => e.barNumber === lo) || null
    if (!bestStart) return null
    bestEnd = [...timeline].reverse().find((e) => e.barNumber <= hi) || bestStart
  }

  const endEntry = bestEnd || bestStart
  const endTick = Math.max(bestStart.startTick + 1, endEntry.endTick)
  return {
    startBarNum: bestStart.barNumber,
    endBarNum: endEntry.barNumber,
    startTick: bestStart.startTick,
    endTick,
    durationTicks: endTick - bestStart.startTick,
  }
}

export function estimateRangeDurationMs(
  timeline: readonly TimelineBarEntry[],
  startTick: number,
  endTick: number,
  speedRatio: number,
  ticksPerQuarter = TICKS_PER_QUARTER,
): number {
  if (endTick <= startTick || !timeline.length) return 0
  const ratio = clampSpeedRatio(speedRatio)
  let totalMs = 0
  for (const entry of timeline) {
    const segStart = Math.max(startTick, entry.startTick)
    const segEnd = Math.min(endTick, entry.endTick)
    if (segEnd <= segStart) continue
    const bpm = Math.max(20, entry.tempo) * ratio
    const msPerTick = 60000 / (bpm * ticksPerQuarter)
    totalMs += (segEnd - segStart) * msPerTick
  }
  return Math.round(totalMs)
}

export interface PlaybackCoordinatorCallbacks {
  onSnapshotChange: (snapshot: PlaybackSnapshot) => void
  onBarChanged?: (barIndex: number, barNumber: number, pageId: string) => void
  onLoopCompleted?: (cycle: LoopCycleRecord, snapshot: PlaybackSnapshot) => void
  onError?: (message: string) => void
  playingStateValue?: number
  now?: () => number
}

/**
 * Exclusive playback coordinator for structured scores (Specs 03, 04, 05):
 * - Enforces at most ONE active live player instance per app (zero audio overlap / leak)
 * - Never auto-plays on cold start or target activation
 * - Uses true score tempo + speedRatio (no hardcoded 90 BPM)
 * - Uses real MidiTickLookup masterBars for bar follow, seek, and A-B loop bounds
 */
export class PlaybackCoordinator {
  private readonly callbacks: PlaybackCoordinatorCallbacks
  private activePageId: string | null = null
  private activePageName = ''
  private activeApi: AlphaTabPlayerApiLike | null = null
  private activeDisposers: Array<() => void> = []
  private timeline: TimelineBarEntry[] = []

  private playerReady = false
  private soundFontReady = false
  private midiReady = false
  private pendingUserPlay = false
  private isPlaying = false
  private originalBpm = 90
  private sectionBpm = 90
  private speedRatio = 1
  private currentBarNumber = 1
  private totalBars = 1
  private currentTick = 0
  private endTick = 0
  private currentTimeMs = 0
  private endTimeMs = 0
  private loopEnabled = false
  private loopStartBar: number | null = null
  private loopEndBar: number | null = null
  private loopRangeTicks: LoopTickRange | null = null
  private loopCompletedCount = 0
  private loopHistory: LoopCycleRecord[] = []
  private countInEnabled = false
  private metronomeEnabled = false
  private stepUpEnabled = false
  private stepUpIncrement = 0.05
  private tracks: TrackStatusItem[] = []

  private lastObservedTick = 0
  private cycleStartWallMs = 0
  private cycleBarMin = Number.POSITIVE_INFINITY
  private cycleBarMax = 0
  private lastEmittedBar = -1

  constructor(callbacks: PlaybackCoordinatorCallbacks) {
    this.callbacks = callbacks
  }

  private now(): number {
    return this.callbacks.now ? this.callbacks.now() : Date.now()
  }

  getActivePageId(): string | null {
    return this.activePageId
  }

  getTimeline(): TimelineBarEntry[] {
    return [...this.timeline]
  }

  getSnapshot(): PlaybackSnapshot {
    const meterSet = new Set(this.timeline.map((e) => `${e.timeSigNum}/${e.timeSigDen}`))
    const tempoSet = new Set(this.timeline.map((e) => Math.round(e.tempo)))
    const hasRepeats =
      this.timeline.some((e) => e.isRepeatStart || e.isRepeatEnd) ||
      this.timeline.length > this.totalBars

    return {
      activePageId: this.activePageId,
      activePageName: this.activePageName,
      activePlayerCount: this.activeApi ? 1 : 0,
      playerReady: this.playerReady,
      isPlaying: this.isPlaying,
      originalBpm: this.originalBpm,
      sectionBpm: this.sectionBpm,
      speedRatio: this.speedRatio,
      effectiveBpm: computeEffectiveBpm(this.sectionBpm || this.originalBpm, this.speedRatio),
      currentBarNumber: this.currentBarNumber,
      totalBars: this.totalBars,
      currentTick: this.currentTick,
      endTick: this.endTick,
      currentTimeMs: this.currentTimeMs,
      endTimeMs: this.endTimeMs,
      loopEnabled: this.loopEnabled,
      loopStartBar: this.loopStartBar,
      loopEndBar: this.loopEndBar,
      loopRangeTicks: this.loopRangeTicks ? { ...this.loopRangeTicks } : null,
      loopCompletedCount: this.loopCompletedCount,
      loopHistory: [...this.loopHistory],
      countInEnabled: this.countInEnabled,
      metronomeEnabled: this.metronomeEnabled,
      stepUpEnabled: this.stepUpEnabled,
      stepUpIncrement: this.stepUpIncrement,
      tracks: this.tracks.map((t) => ({ ...t })),
      timelineLength: this.timeline.length,
      hasRepeats,
      hasMeterChanges: meterSet.size > 1,
      hasTempoChanges: tempoSet.size > 1,
    }
  }

  /**
   * Exclusively binds a single live player instance.
   * Stops and destroys any previous player first so activePlayerCount <= 1 always.
   * NEVER triggers playback automatically (cold-start silence invariant).
   */
  activateTarget(
    pageId: string,
    pageName: string,
    api: AlphaTabPlayerApiLike,
    initialPrefs?: {
      speedRatio?: number
      loopStartBar?: number | null
      loopEndBar?: number | null
      loopEnabled?: boolean
      countInEnabled?: boolean
      metronomeEnabled?: boolean
      stepUpEnabled?: boolean
    },
  ): void {
    this.deactivateAll()

    this.activePageId = pageId
    this.activePageName = pageName
    this.activeApi = api
    this.playerReady = Boolean(api.isReadyForPlayback)
    this.soundFontReady = Boolean(api.isReadyForPlayback)
    this.midiReady = Boolean(api.isReadyForPlayback)
    this.pendingUserPlay = false
    this.isPlaying = false
    this.speedRatio = clampSpeedRatio(initialPrefs?.speedRatio ?? 1)
    this.countInEnabled = Boolean(initialPrefs?.countInEnabled)
    this.metronomeEnabled = Boolean(initialPrefs?.metronomeEnabled)
    this.stepUpEnabled = Boolean(initialPrefs?.stepUpEnabled)
    this.loopStartBar = initialPrefs?.loopStartBar ?? null
    this.loopEndBar = initialPrefs?.loopEndBar ?? null
    this.loopEnabled = Boolean(initialPrefs?.loopEnabled && this.loopStartBar && this.loopEndBar)
    this.loopCompletedCount = 0
    this.loopHistory = []
    this.lastEmittedBar = -1

    const syncScoreMetadata = (score: AlphaTabScoreLike | null | undefined) => {
      if (this.activeApi !== api || !score) return
      this.originalBpm = Math.max(20, Math.round(Number(score.tempo) || 90))
      this.sectionBpm = this.originalBpm
      this.totalBars = Math.max(1, score.masterBars?.length || 1)
      this.tracks = (score.tracks || []).map((t, i) => ({
        index: t.index ?? i,
        name: t.name || `音轨 ${i + 1}`,
        muted: Boolean(t.playbackInfo?.isMute),
        solo: Boolean(t.playbackInfo?.isSolo),
        visible: true,
      }))
      this.timeline = extractTimelineFromTickCache(api.tickCache, score)
      this.applyPlayerSettingsToApi()
      this.emit()
    }

    const checkReadyAndFlushPendingPlay = () => {
      if (this.activeApi !== api) return
      const readyNow = Boolean(api.isReadyForPlayback || (this.soundFontReady && this.midiReady))
      if (readyNow) {
        this.playerReady = true
        this.applyPlayerSettingsToApi()
        if (this.pendingUserPlay && !this.isPlaying) {
          this.pendingUserPlay = false
          try { api.playPause() } catch { /* ignore */ }
        }
      }
      this.emit()
    }

    if (api.scoreLoaded) {
      this.activeDisposers.push(api.scoreLoaded.on((score) => syncScoreMetadata(score)))
    }
    if (api.midiLoaded) {
      this.activeDisposers.push(
        api.midiLoaded.on((ev) => {
          if (this.activeApi !== api) return
          this.midiReady = true
          this.endTick = ev.endTick || this.endTick
          this.endTimeMs = ev.endTime || this.endTimeMs
          this.timeline = extractTimelineFromTickCache(api.tickCache, api.score)
          if (api.score) {
            this.originalBpm = Math.max(20, Math.round(Number(api.score.tempo) || this.originalBpm))
            this.totalBars = Math.max(1, api.score.masterBars?.length || this.totalBars)
          }
          checkReadyAndFlushPendingPlay()
        }),
      )
    }
    if (api.soundFontLoaded) {
      this.activeDisposers.push(
        api.soundFontLoaded.on(() => {
          if (this.activeApi !== api) return
          this.soundFontReady = true
          checkReadyAndFlushPendingPlay()
        }),
      )
    }
    if (api.playerReady) {
      this.activeDisposers.push(
        api.playerReady.on(() => {
          if (this.activeApi !== api) return
          if (api.isReadyForPlayback) {
            this.soundFontReady = true
            this.midiReady = true
          }
          checkReadyAndFlushPendingPlay()
        }),
      )
    }
    this.activeDisposers.push(
      api.renderFinished.on(() => {
        if (this.activeApi !== api) return
        if (api.score && !this.timeline.length) syncScoreMetadata(api.score)
        this.emit()
      }),
    )
    this.activeDisposers.push(
      api.playerStateChanged.on((ev) => {
        if (this.activeApi !== api) return
        const playingVal = this.callbacks.playingStateValue ?? 1
        const nextPlaying = ev.state === playingVal
        if (nextPlaying && !this.isPlaying) {
          this.cycleStartWallMs = this.now()
          this.cycleBarMin = this.currentBarNumber
          this.cycleBarMax = this.currentBarNumber
        }
        this.isPlaying = nextPlaying
        this.emit()
      }),
    )
    this.activeDisposers.push(
      api.playerPositionChanged.on((ev) => {
        if (this.activeApi !== api) return
        this.handlePositionUpdate(ev)
      }),
    )
    if (api.beatMouseDown) {
      this.activeDisposers.push(
        api.beatMouseDown.on((beat) => {
          if (this.activeApi !== api) return
          const mb = beat?.voice?.bar?.masterBar
          if (mb) {
            this.seekToBar(mb.index + 1)
          }
        }),
      )
    }
    this.activeDisposers.push(
      api.error.on((err) => {
        if (this.activeApi !== api) return
        const msg = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : String(err)
        this.callbacks.onError?.(msg)
      }),
    )

    if (api.score) syncScoreMetadata(api.score)
    else this.emit()
  }

  private handlePositionUpdate(ev: AlphaTabPositionEvent): void {
    const prevTick = this.lastObservedTick
    this.currentTick = ev.currentTick
    this.endTick = ev.endTick || this.endTick
    this.currentTimeMs = ev.currentTime
    this.endTimeMs = ev.endTime || this.endTimeMs
    this.lastObservedTick = ev.currentTick

    const entry = findTimelineEntryAtTick(this.timeline, ev.currentTick)
    if (entry) {
      this.currentBarNumber = entry.barNumber
      this.sectionBpm = resolveTempoAtTick(entry, ev.currentTick, this.originalBpm)
      if (this.isPlaying) {
        this.cycleBarMin = Math.min(this.cycleBarMin, entry.barNumber)
        this.cycleBarMax = Math.max(this.cycleBarMax, entry.barNumber)
      }
      if (entry.barIndex !== this.lastEmittedBar && this.activePageId) {
        this.lastEmittedBar = entry.barIndex
        this.callbacks.onBarChanged?.(entry.barIndex, entry.barNumber, this.activePageId)
      }
    }

    // Detect genuine loop wrap-around when looping an A-B range
    if (this.isPlaying && this.loopEnabled && this.loopRangeTicks) {
      const span = Math.max(1, this.loopRangeTicks.durationTicks)
      const wrappedBack =
        prevTick > this.loopRangeTicks.startTick + span * 0.4 &&
        ev.currentTick < prevTick - span * 0.3 &&
        ev.currentTick <= this.loopRangeTicks.startTick + span * 0.55
      if (wrappedBack) {
        const nowMs = this.now()
        const wallDurationMs = this.cycleStartWallMs > 0 ? Math.max(1, nowMs - this.cycleStartWallMs) : 0
        this.loopCompletedCount += 1
        const record: LoopCycleRecord = {
          cycleIndex: this.loopCompletedCount,
          startTick: this.loopRangeTicks.startTick,
          endTick: this.loopRangeTicks.endTick,
          wallDurationMs,
          observedBarMin: Number.isFinite(this.cycleBarMin) ? this.cycleBarMin : this.loopRangeTicks.startBarNum,
          observedBarMax: this.cycleBarMax || this.loopRangeTicks.endBarNum,
        }
        this.loopHistory.push(record)
        this.cycleStartWallMs = nowMs
        this.cycleBarMin = this.currentBarNumber
        this.cycleBarMax = this.currentBarNumber

        if (this.stepUpEnabled && this.speedRatio < 1) {
          this.setSpeedRatio(Math.min(1, Number((this.speedRatio + this.stepUpIncrement).toFixed(2))))
        }
        this.callbacks.onLoopCompleted?.(record, this.getSnapshot())
      }
    }

    this.emit()
  }

  private applyPlayerSettingsToApi(): void {
    const api = this.activeApi
    if (!api) return
    try {
      api.playbackSpeed = this.speedRatio
      api.countInVolume = this.countInEnabled ? 1 : 0
      api.metronomeVolume = this.metronomeEnabled ? 1 : 0
      if (this.loopEnabled && this.loopStartBar && this.loopEndBar && this.timeline.length) {
        const range = computeLoopTickRange(this.timeline, this.loopStartBar, this.loopEndBar)
        this.loopRangeTicks = range
        if (range) {
          api.playbackRange = { startTick: range.startTick, endTick: range.endTick }
          api.isLooping = true
        }
      } else {
        this.loopRangeTicks = null
        api.playbackRange = null
        api.isLooping = false
      }
    } catch {
      // alphaTab may reject writes before synth is fully initialized; retried on playerReady/midiLoaded
    }
  }

  setSpeedRatio(ratio: number): PlaybackSnapshot {
    this.speedRatio = clampSpeedRatio(ratio)
    if (this.activeApi) {
      try { this.activeApi.playbackSpeed = this.speedRatio } catch { /* ignore */ }
    }
    this.emit()
    return this.getSnapshot()
  }

  setTargetBpm(targetBpm: number): PlaybackSnapshot {
    const base = this.sectionBpm || this.originalBpm
    return this.setSpeedRatio(computeSpeedRatioForBpm(base, targetBpm))
  }

  resetToOriginalTempo(): PlaybackSnapshot {
    return this.setSpeedRatio(1.0)
  }

  setLoopRange(startBarNum: number, endBarNum: number, enabled = true): PlaybackSnapshot {
    const lo = Math.max(1, Math.min(this.totalBars, Math.min(startBarNum, endBarNum)))
    const hi = Math.max(lo, Math.min(this.totalBars, Math.max(startBarNum, endBarNum)))
    this.loopStartBar = lo
    this.loopEndBar = hi
    this.loopEnabled = enabled
    this.loopCompletedCount = 0
    this.loopHistory = []
    this.applyPlayerSettingsToApi()
    if (enabled && this.loopRangeTicks && this.activeApi) {
      try {
        this.activeApi.tickPosition = this.loopRangeTicks.startTick
        this.currentTick = this.loopRangeTicks.startTick
        this.lastObservedTick = this.loopRangeTicks.startTick
        this.currentBarNumber = lo
      } catch { /* ignore */ }
    }
    this.emit()
    return this.getSnapshot()
  }

  clearLoop(): PlaybackSnapshot {
    this.loopEnabled = false
    this.loopRangeTicks = null
    this.applyPlayerSettingsToApi()
    this.emit()
    return this.getSnapshot()
  }

  seekToBar(barNumber: number): boolean {
    if (!this.timeline.length) return false
    const clamped = Math.max(1, Math.min(this.totalBars, Math.floor(barNumber)))
    const entry = this.timeline.find((e) => e.barNumber === clamped)
    if (!entry) return false
    this.currentBarNumber = entry.barNumber
    this.currentTick = entry.startTick
    this.lastObservedTick = entry.startTick
    this.sectionBpm = entry.tempo
    if (this.activeApi) {
      try { this.activeApi.tickPosition = entry.startTick } catch { /* ignore */ }
    }
    if (this.activePageId) {
      this.lastEmittedBar = entry.barIndex
      this.callbacks.onBarChanged?.(entry.barIndex, entry.barNumber, this.activePageId)
    }
    this.emit()
    return true
  }

  setCountIn(enabled: boolean): PlaybackSnapshot {
    this.countInEnabled = enabled
    if (this.activeApi) {
      try { this.activeApi.countInVolume = enabled ? 1 : 0 } catch { /* ignore */ }
    }
    this.emit()
    return this.getSnapshot()
  }

  setMetronome(enabled: boolean): PlaybackSnapshot {
    this.metronomeEnabled = enabled
    if (this.activeApi) {
      try { this.activeApi.metronomeVolume = enabled ? 1 : 0 } catch { /* ignore */ }
    }
    this.emit()
    return this.getSnapshot()
  }

  setStepUp(enabled: boolean, increment = 0.05): PlaybackSnapshot {
    this.stepUpEnabled = enabled
    this.stepUpIncrement = Math.max(0.02, Math.min(0.2, increment))
    this.emit()
    return this.getSnapshot()
  }

  toggleTrackMute(trackIndex: number): PlaybackSnapshot {
    const item = this.tracks.find((t) => t.index === trackIndex)
    const rawTrack = this.activeApi?.score?.tracks?.find((t, i) => (t.index ?? i) === trackIndex)
    if (!item || !rawTrack || !this.activeApi?.changeTrackMute) return this.getSnapshot()
    item.muted = !item.muted
    this.activeApi.changeTrackMute([rawTrack], item.muted)
    this.emit()
    return this.getSnapshot()
  }

  toggleTrackSolo(trackIndex: number): PlaybackSnapshot {
    const item = this.tracks.find((t) => t.index === trackIndex)
    const rawTrack = this.activeApi?.score?.tracks?.find((t, i) => (t.index ?? i) === trackIndex)
    if (!item || !rawTrack || !this.activeApi?.changeTrackSolo) return this.getSnapshot()
    item.solo = !item.solo
    this.activeApi.changeTrackSolo([rawTrack], item.solo)
    this.emit()
    return this.getSnapshot()
  }

  selectVisibleTrack(trackIndex: number | 'all'): PlaybackSnapshot {
    const scoreTracks = this.activeApi?.score?.tracks
    if (!scoreTracks?.length || !this.activeApi?.renderTracks) return this.getSnapshot()
    if (trackIndex === 'all') {
      this.tracks.forEach((t) => { t.visible = true })
      this.activeApi.renderTracks(scoreTracks)
    } else {
      const target = scoreTracks.find((t, i) => (t.index ?? i) === trackIndex)
      if (!target) return this.getSnapshot()
      this.tracks.forEach((t) => { t.visible = t.index === trackIndex })
      this.activeApi.renderTracks([target])
    }
    this.emit()
    return this.getSnapshot()
  }

  playPause(): void {
    if (!this.activeApi) return
    this.applyPlayerSettingsToApi()
    if (!this.isPlaying && this.activeApi.isReadyForPlayback === false && !this.playerReady) {
      this.pendingUserPlay = true
      return
    }
    this.pendingUserPlay = false
    if (!this.isPlaying && this.loopEnabled && this.loopRangeTicks) {
      if (this.currentTick < this.loopRangeTicks.startTick || this.currentTick >= this.loopRangeTicks.endTick) {
        try { this.activeApi.tickPosition = this.loopRangeTicks.startTick } catch { /* ignore */ }
      }
      this.cycleStartWallMs = this.now()
    }
    this.activeApi.playPause()
  }

  stop(): void {
    this.pendingUserPlay = false
    if (!this.activeApi) return
    try {
      if (this.activeApi.stop) this.activeApi.stop()
      else if (this.isPlaying) this.activeApi.playPause()
    } catch { /* ignore */ }
    this.isPlaying = false
    this.emit()
  }

  deactivateAll(): void {
    const prevApi = this.activeApi
    this.activeApi = null
    this.activePageId = null
    this.activePageName = ''
    this.playerReady = false
    this.soundFontReady = false
    this.midiReady = false
    this.pendingUserPlay = false
    this.isPlaying = false
    this.timeline = []
    this.tracks = []
    this.loopRangeTicks = null

    const disposers = this.activeDisposers.splice(0, this.activeDisposers.length)
    for (const off of disposers) {
      try { off() } catch { /* ignore */ }
    }

    if (prevApi) {
      try { prevApi.stop?.() } catch { /* ignore */ }
      try { prevApi.destroy?.() } catch { /* ignore */ }
    }
    this.emit()
  }

  private emit(): void {
    this.callbacks.onSnapshotChange(this.getSnapshot())
  }
}
