/** Verifies @assistant-ui/react renders an external-store runtime in jsdom. */
import React from 'react'
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
} from '@assistant-ui/react'

function EmptyRuntime({ children }: { children: React.ReactNode }) {
  const runtime = useExternalStoreRuntime({
    messages: [],
    onNew: async () => {},
  })
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {children}
    </AssistantRuntimeProvider>
  )
}

describe('assistant-ui smoke', () => {
  it('renders AssistantRuntimeProvider around children without crashing', () => {
    const { container } = render(
      <EmptyRuntime>
        <div>hello</div>
      </EmptyRuntime>,
    )
    expect(container.textContent).toBe('hello')
  })
})
