import { describe, expect, it } from 'vitest'
import { parsePatch } from './diff'

describe('parsePatch', () => {
  it('returns no rows for an empty patch', () => {
    expect(parsePatch('')).toEqual([])
  })

  it('drops the diff header lines', () => {
    expect(
      parsePatch(
        'diff --git a/a.txt b/a.txt\nindex 1..2 100644\n--- a/a.txt\n+++ b/a.txt\n',
      ),
    ).toEqual([])
  })

  it('classifies file mode lines as metadata', () => {
    expect(
      parsePatch(
        'new file mode 100644\ndeleted file mode 100644\nold mode 100644\nnew mode 100755\n',
      ),
    ).toEqual([
      { kind: 'meta', text: 'new file mode 100644' },
      { kind: 'meta', text: 'deleted file mode 100644' },
      { kind: 'meta', text: 'old mode 100644' },
      { kind: 'meta', text: 'new mode 100755' },
    ])
  })

  it('classifies hunk headers before add and del lines', () => {
    expect(parsePatch('@@ -1 +1 @@\n@@ -2,3 +2,4 @@ fn()\n')).toEqual([
      { kind: 'hunk', text: '@@ -1 +1 @@' },
      { kind: 'hunk', text: '@@ -2,3 +2,4 @@ fn()' },
    ])
  })

  it('classifies added and removed lines', () => {
    expect(parsePatch('+two\n-one\n')).toEqual([
      { kind: 'add', text: '+two' },
      { kind: 'del', text: '-one' },
    ])
  })

  it('keeps context lines, including blank ones', () => {
    expect(parsePatch(' same\n\n')).toEqual([
      { kind: 'context', text: ' same' },
      { kind: 'context', text: '' },
    ])
  })

  it('classifies no-newline notes', () => {
    expect(parsePatch('\\ No newline at end of file\n')).toEqual([
      { kind: 'note', text: '\\ No newline at end of file' },
    ])
    expect(parsePatch('\\No newline at end of file')).toEqual([
      { kind: 'note', text: '\\No newline at end of file' },
    ])
  })

  it('treats anything else as metadata', () => {
    expect(parsePatch('Binary files a/x.png and b/x.png differ\n')).toEqual([
      { kind: 'meta', text: 'Binary files a/x.png and b/x.png differ' },
    ])
  })

  it('keeps body lines that look like file headers', () => {
    expect(parsePatch('@@ -2 +1 @@\n--- sql comment\n+++ x\n')).toEqual([
      { kind: 'hunk', text: '@@ -2 +1 @@' },
      { kind: 'del', text: '--- sql comment' },
      { kind: 'add', text: '+++ x' },
    ])
  })

  it('drops file headers again in a new diff section', () => {
    expect(
      parsePatch(
        'diff --git a/a.sql b/a.sql\n--- a/a.sql\n+++ b/a.sql\n@@ -1 +1 @@\n--- old\n+++ new\ndiff --git a/b.sql b/b.sql\n--- a/b.sql\n+++ b/b.sql\n@@ -1 +1 @@\n',
      ),
    ).toEqual([
      { kind: 'hunk', text: '@@ -1 +1 @@' },
      { kind: 'del', text: '--- old' },
      { kind: 'add', text: '+++ new' },
      { kind: 'hunk', text: '@@ -1 +1 @@' },
    ])
  })

  it('parses a real patch', () => {
    const patch =
      'diff --git a/a.txt b/a.txt\nindex 1..2 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n\\ No newline at end of file\n'
    expect(parsePatch(patch)).toEqual([
      { kind: 'hunk', text: '@@ -1 +1 @@' },
      { kind: 'del', text: '-one' },
      { kind: 'add', text: '+two' },
      { kind: 'note', text: '\\ No newline at end of file' },
    ])
  })
})
