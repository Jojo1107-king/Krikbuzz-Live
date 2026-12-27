import type { Ball } from '../types/match'

export function mergeBallBySequence(current: Ball[], incoming: Ball): Ball[] {
  if (current.some((ball) => ball.seq === incoming.seq)) return current
  return [...current, incoming].sort((left, right) => left.seq - right.seq)
}

export function deliveryLabel(ball: Ball): string {
  if (ball.wicket) return 'W'
  if (ball.deliveryType === 'wide') return 'WD'
  if (ball.deliveryType === 'no_ball') return 'NB'
  if (ball.totalRuns === 0) return '•'
  return String(ball.totalRuns)
}
