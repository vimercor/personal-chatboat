import { beforeEach, describe, expect, it } from 'vitest'
import {
  isTopDialog,
  popDialog,
  pushDialog,
  resetDialogStack,
} from './dialogStack'

describe('dialogStack', () => {
  beforeEach(resetDialogStack)

  it('tracks the top of the stack LIFO', () => {
    pushDialog('a')
    expect(isTopDialog('a')).toBe(true)

    pushDialog('b')
    expect(isTopDialog('a')).toBe(false)
    expect(isTopDialog('b')).toBe(true)

    popDialog('b')
    expect(isTopDialog('a')).toBe(true)
  })

  it('ignores unknown pops', () => {
    pushDialog('a')
    popDialog('nope')
    expect(isTopDialog('a')).toBe(true)
  })
})
