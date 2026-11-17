import { describe, expect, it } from 'vitest'
import { mapConcurrent } from './async-pool'

describe('mapConcurrent', () => {
  it('respects the concurrency limit and keeps results in input order', async () => {
    let active = 0
    let peak = 0
    const results = await mapConcurrent([30, 5, 15, 1], 2, async (delay, index) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, delay))
      active -= 1
      return `${index}:${delay}`
    })

    expect(peak).toBe(2)
    expect(results).toEqual(['0:30', '1:5', '2:15', '3:1'])
  })

  it('returns an empty result for an empty input list', async () => {
    await expect(mapConcurrent<number, number>([], 2, async (value) => value)).resolves.toEqual([])
  })

  it('rejects invalid concurrency limits', async () => {
    await expect(mapConcurrent([1], 0, async (value) => value)).rejects.toThrow(RangeError)
  })
})
