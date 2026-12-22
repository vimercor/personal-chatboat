/** Guards the two documents the merge view compares, rebuilt from a patch. */
import { expect, it } from 'vitest'
import { buildSides } from './diff'

const SIMPLE =
  'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n'

it('rebuilds both sides of a simple hunk', () => {
  expect(buildSides(SIMPLE)).toEqual({ original: 'one\ntwo', current: 'one\nTWO' })
})

it('returns null when the patch has no hunk', () => {
  expect(
    buildSides('diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ\n'),
  ).toBeNull()
})

it('returns null when a hunk is short of its declared counts', () => {
  expect(buildSides('@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n')).toBeNull()
})

it('ignores no-newline notes and keeps carriage returns', () => {
  const patch = '@@ -1 +1 @@\r\n-a\r\n+b\r\n\\ No newline at end of file\r\n'
  expect(buildSides(patch)).toEqual({ original: 'a', current: 'b' })
})
