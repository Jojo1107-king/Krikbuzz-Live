import { describe, expect, it } from 'vitest'
import type { Ball } from '../types/match'
import { deliveryLabel, mergeBallBySequence } from './match'

const makeBall = (seq: number, overrides: Partial<Ball> = {}): Ball => ({
  id: `ball-${seq}`,
  matchId: 'demo',
  inningsNumber: 1,
  seq,
  overNumber: 1,
  ballNumber: seq,
  batter: 'A',
  bowler: 'B',
  batterRuns: 0,
  extras: 0,
  totalRuns: 0,
  wicket: false,
  wicketType: null,
  playerOut: null,
  deliveryType: 'dot',
  legalDelivery: true,
  extrasBreakdown: { wides: 0, noBalls: 0, byes: 0, legByes: 0, penalty: 0 },
  createdAt: '2026-12-27T00:00:00.000Z',
  ...overrides,
})

describe('match frontend utilities', () => {
  it('orders balls and ignores duplicate sequences', () => {
    const second = makeBall(2)
    const first = makeBall(1)
    const merged = mergeBallBySequence([second], first)
    expect(merged.map((ball) => ball.seq)).toEqual([1, 2])
    expect(mergeBallBySequence(merged, first)).toBe(merged)
  })

  it('formats wickets, wides, no-balls and dot deliveries', () => {
    expect(deliveryLabel(makeBall(1, { wicket: true }))).toBe('W')
    expect(deliveryLabel(makeBall(2, { deliveryType: 'wide', legalDelivery: false }))).toBe('WD')
    expect(deliveryLabel(makeBall(3, { deliveryType: 'no_ball', legalDelivery: false }))).toBe('NB')
    expect(deliveryLabel(makeBall(4))).toBe('•')
  })
})
