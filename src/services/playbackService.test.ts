import { describe, expect, it, vi } from 'vitest'
import {
  PlaybackCoordinator,
  computeEffectiveBpm,
  computeLoopTickRange,
  computeSpeedRatioForBpm,
  estimateRangeDurationMs,
  extractTimelineFromTickCache,
  findTimelineEntryAtTick,
  formatTempoSummary,
  type AlphaTabPlayerApiLike,
  type AlphaTabPositionEvent,
  type AlphaTabScoreLike,
  type AlphaTabTickCacheLike,
} from './playbackService'

function makeEmitter<T>() {
  const listeners = new Set<(v: T) => void>()
  return {
    on(fn: (v: T) => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    emit(v: T) {
      for (const fn of listeners) fn(v)
    },
  }
}

function createFakeAlphaTabApi(tempo: number, tickCache?: AlphaTabTickCacheLike): {
  api: AlphaTabPlayerApiLike
  emitPos: (ev: AlphaTabPositionEvent) => void
  emitState: (state: number) => void
  emitReady: () => void
  emitMidiLoaded: (endTick: number) => void
  destroySpy: ReturnType<typeof vi.fn>
  stopSpy: ReturnType<typeof vi.fn>
  playPauseSpy: ReturnType<typeof vi.fn>
} {
  const renderFinished = makeEmitter<void>()
  const scoreLoaded = makeEmitter<AlphaTabScoreLike>()
  const midiLoaded = makeEmitter<AlphaTabPositionEvent>()
  const playerReady = makeEmitter<void>()
  const error = makeEmitter<unknown>()
  const playerStateChanged = makeEmitter<{ state: number }>()
  const playerPositionChanged = makeEmitter<AlphaTabPositionEvent>()
  const destroySpy = vi.fn()
  const stopSpy = vi.fn()
  const playPauseSpy = vi.fn()

  const score: AlphaTabScoreLike = {
    title: `Test ${tempo}`,
    tempo,
    masterBars: [
      { index: 0, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
      { index: 1, timeSignatureNumerator: 4, timeSignatureDenominator: 4, isRepeatStart: true },
      { index: 2, timeSignatureNumerator: 3, timeSignatureDenominator: 4, isRepeatEnd: true, repeatCount: 2 },
      { index: 3, timeSignatureNumerator: 4, timeSignatureDenominator: 4, tempoAutomations: [{ value: 120 }] },
    ],
    tracks: [
      { index: 0, name: 'Lead Guitar', playbackInfo: { isMute: false, isSolo: false } },
      { index: 1, name: 'Rhythm Guitar', playbackInfo: { isMute: false, isSolo: false } },
    ],
  }

  const api: AlphaTabPlayerApiLike = {
    score,
    tickCache: tickCache ?? null,
    playbackSpeed: 1,
    tickPosition: 0,
    isLooping: false,
    playbackRange: null,
    countInVolume: 0,
    metronomeVolume: 0,
    renderFinished,
    scoreLoaded,
    midiLoaded,
    playerReady,
    error,
    playerStateChanged,
    playerPositionChanged,
    playPause: playPauseSpy,
    stop: stopSpy,
    destroy: destroySpy,
    changeTrackMute: vi.fn(),
    changeTrackSolo: vi.fn(),
    renderTracks: vi.fn(),
    tex: vi.fn(),
    load: vi.fn(),
  }

  return {
    api,
    emitPos: (ev) => playerPositionChanged.emit(ev),
    emitState: (s) => playerStateChanged.emit({ state: s }),
    emitReady: () => playerReady.emit(undefined),
    emitMidiLoaded: (endTick) => midiLoaded.emit({ currentTick: 0, endTick, currentTime: 0, endTime: 0 }),
    destroySpy,
    stopSpy,
    playPauseSpy,
  }
}

describe('playbackService (Specs 03, 04, 05 + cold-start silence)', () => {
  it('Spec 03: preserves true 60/90/120 BPM native tempos and speed ratios without hardcoded 90 BPM', () => {
    for (const nativeBpm of [60, 90, 120]) {
      expect(computeEffectiveBpm(nativeBpm, 1.0)).toBe(nativeBpm)
      expect(computeEffectiveBpm(nativeBpm, 0.75)).toBe(Math.round(nativeBpm * 0.75))
      expect(computeSpeedRatioForBpm(nativeBpm, nativeBpm)).toBe(1)
      expect(computeSpeedRatioForBpm(nativeBpm, nativeBpm * 0.5)).toBe(0.5)
    }
    expect(formatTempoSummary(120, 0.75)).toBe('原速 120 BPM · 0.75× · 实际 90 BPM')
    expect(formatTempoSummary(60, 1.0)).toBe('原速 60 BPM · 1.0× · 实际 60 BPM')
  })

  it('Spec 04: maps variable time signatures (4/4 -> 3/4), tempo changes (80 -> 120), and repeats from real tickCache', () => {
    const tickCache: AlphaTabTickCacheLike = {
      masterBars: [
        // Bar 1: 4/4 @ 80 BPM (3840 ticks)
        { start: 0, end: 3840, tempo: 80, tempoChanges: [{ tick: 0, tempo: 80 }], masterBar: { index: 0, timeSignatureNumerator: 4, timeSignatureDenominator: 4 } },
        // Bar 2 (1st pass): 4/4 @ 80 BPM (3840 ticks)
        { start: 3840, end: 7680, tempo: 80, tempoChanges: [{ tick: 3840, tempo: 80 }], masterBar: { index: 1, timeSignatureNumerator: 4, timeSignatureDenominator: 4, isRepeatStart: true } },
        // Bar 3 (1st pass): 3/4 @ 80 BPM (2880 ticks)
        { start: 7680, end: 10560, tempo: 80, tempoChanges: [{ tick: 7680, tempo: 80 }], masterBar: { index: 2, timeSignatureNumerator: 3, timeSignatureDenominator: 4, isRepeatEnd: true, repeatCount: 2 } },
        // Bar 2 (2nd repeat pass): 4/4 @ 80 BPM
        { start: 10560, end: 14400, tempo: 80, tempoChanges: [{ tick: 10560, tempo: 80 }], masterBar: { index: 1, timeSignatureNumerator: 4, timeSignatureDenominator: 4, isRepeatStart: true } },
        // Bar 3 (2nd repeat pass): 3/4 @ 80 BPM
        { start: 14400, end: 17280, tempo: 80, tempoChanges: [{ tick: 14400, tempo: 80 }], masterBar: { index: 2, timeSignatureNumerator: 3, timeSignatureDenominator: 4, isRepeatEnd: true, repeatCount: 2 } },
        // Bar 4: 4/4 @ 120 BPM (3840 ticks)
        { start: 17280, end: 21120, tempo: 120, tempoChanges: [{ tick: 17280, tempo: 120 }], masterBar: { index: 3, timeSignatureNumerator: 4, timeSignatureDenominator: 4 } },
      ],
    }

    const timeline = extractTimelineFromTickCache(tickCache, null)
    expect(timeline).toHaveLength(6)
    // Tick 12000 is inside Bar 2's 2nd repeat pass — NOT naive bar 3!
    expect(findTimelineEntryAtTick(timeline, 12000)?.barNumber).toBe(2)
    expect(findTimelineEntryAtTick(timeline, 18000)).toMatchObject({ barNumber: 4, tempo: 120 })

    // Loop bars 2..3 uses exact 4/4 + 3/4 ticks = 6720 ticks
    const range = computeLoopTickRange(timeline, 2, 3)!
    expect(range).toMatchObject({ startBarNum: 2, endBarNum: 3, startTick: 3840, endTick: 10560, durationTicks: 6720 })

    // Loop bars 3..4 picks contiguous Bar 3 (pass 2: 14400) -> Bar 4 (21120) without dragging an extra Bar 2 repeat
    const range34 = computeLoopTickRange(timeline, 3, 4)!
    expect(range34).toMatchObject({ startBarNum: 3, endBarNum: 4, startTick: 14400, endTick: 21120, durationTicks: 6720 })

    // At 80 BPM (750ms/quarter), 7 quarters = 5250ms at 1.0x; at 0.5x = 10500ms!
    expect(estimateRangeDurationMs(timeline, range.startTick, range.endTick, 1.0)).toBe(5250)
    expect(estimateRangeDurationMs(timeline, range.startTick, range.endTick, 0.5)).toBe(10500)
  })

  it('Spec 05 & Scenario B: enforces exclusive single player (zero leak), never auto-plays on init, and counts 3 loop cycles', () => {
    let fakeNow = 1000
    const loops: number[] = []
    const coordinator = new PlaybackCoordinator({
      onSnapshotChange: () => {},
      onLoopCompleted: (c) => loops.push(c.cycleIndex),
      now: () => fakeNow,
    })

    const fake1 = createFakeAlphaTabApi(120)
    coordinator.activateTarget('page-1', 'Track A', fake1.api, { speedRatio: 0.75, countInEnabled: true })

    // Cold start MUST NOT auto-play
    expect(fake1.playPauseSpy).not.toHaveBeenCalled()
    expect(coordinator.getSnapshot()).toMatchObject({
      activePageId: 'page-1',
      activePlayerCount: 1,
      isPlaying: false,
      originalBpm: 120,
      speedRatio: 0.75,
      effectiveBpm: 90,
      countInEnabled: true,
    })

    // Configure A-B loop on bars 2..3 and simulate 3 genuine loop wrap-arounds
    coordinator.setLoopRange(2, 3, true)
    const range = coordinator.getSnapshot().loopRangeTicks!
    fake1.emitState(1) // Playing
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      fakeNow += 1200
      fake1.emitPos({ currentTick: range.startTick + 100, endTick: 15000, currentTime: 0, endTime: 0 })
      fakeNow += 1200
      fake1.emitPos({ currentTick: range.endTick - 100, endTick: 15000, currentTime: 0, endTime: 0 })
      fakeNow += 50
      fake1.emitPos({ currentTick: range.startTick + 20, endTick: 15000, currentTime: 0, endTime: 0 })
    }
    expect(loops).toEqual([1, 2, 3])
    expect(coordinator.getSnapshot().loopCompletedCount).toBe(3)

    // Switch to playable page 2 -> page 1 MUST be stopped & destroyed immediately
    const fake2 = createFakeAlphaTabApi(60)
    coordinator.activateTarget('page-2', 'Track B', fake2.api)
    expect(fake1.stopSpy).toHaveBeenCalledTimes(1)
    expect(fake1.destroySpy).toHaveBeenCalledTimes(1)
    expect(coordinator.getSnapshot()).toMatchObject({
      activePageId: 'page-2',
      activePlayerCount: 1,
      originalBpm: 60,
      effectiveBpm: 60,
      isPlaying: false,
    })

    // Deactivate (e.g. switch to static PDF/image or exit) -> activePlayerCount === 0
    coordinator.deactivateAll()
    expect(fake2.destroySpy).toHaveBeenCalledTimes(1)
    expect(coordinator.getSnapshot().activePlayerCount).toBe(0)
  })
})
