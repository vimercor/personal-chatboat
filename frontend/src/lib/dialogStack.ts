/** Which dialog is on top: only that one traps focus and handles Escape. */

const stack: string[] = []

export function pushDialog(id: string): void {
  const existing = stack.indexOf(id)
  if (existing !== -1) stack.splice(existing, 1)
  stack.push(id)
}

export function popDialog(id: string): void {
  const existing = stack.lastIndexOf(id)
  if (existing !== -1) stack.splice(existing, 1)
}

export function isTopDialog(id: string): boolean {
  return stack[stack.length - 1] === id
}

export function resetDialogStack(): void {
  stack.length = 0
}
