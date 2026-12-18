/** Recipes for the empty home. Local chats have no workspace or tools, so
 *  every prompt works from what the owner pastes. */

export interface Starter {
  id: string
  /** Button label. */
  label: string
  /** Full prompt dropped into the composer. */
  prompt: string
}

export const STARTERS: Starter[] = [
  {
    id: 'explain',
    label: 'Explain a snippet',
    prompt:
      'Explain this code to me step by step. What does it do, and what would break if I changed it?\n\n```\n\n```',
  },
  {
    id: 'review-diff',
    label: 'Review a diff',
    prompt:
      'Review this diff. Point out bugs, risky changes and anything I should test before merging.\n\n```diff\n\n```',
  },
  {
    id: 'commit-message',
    label: 'Draft a commit message',
    prompt:
      'Write a commit message for this change. Give me a one-line subject and a short body explaining why.',
  },
]
