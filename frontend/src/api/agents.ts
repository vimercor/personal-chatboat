/** Typed wrappers for the agents CRUD API. */
import type { Agent } from '../types'
import { getJSON, postJSON, putJSON, del } from './client'

export function listAgents(): Promise<Agent[]> {
  return getJSON<Agent[]>('/api/agents')
}

export function getAgent(id: number): Promise<Agent> {
  return getJSON<Agent>(`/api/agents/${id}`)
}

export function createAgent(input: {
  name: string
  system_prompt: string
  model: string
  temperature: number
}): Promise<Agent> {
  return postJSON<Agent>('/api/agents', input)
}

export function updateAgent(
  id: number,
  input: {
    name: string
    system_prompt: string
    model: string
    temperature: number
  },
): Promise<Agent> {
  return putJSON<Agent>(`/api/agents/${id}`, input)
}

export function deleteAgent(id: number): Promise<void> {
  return del(`/api/agents/${id}`)
}
