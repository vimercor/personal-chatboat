import { useState } from 'react'
import type { FormAnswer, FormField, FormRequest, FormValue } from '../types'

/**
 * Fixed question prompt shown above the composer. OpenCode pauses the run
 * until the form is answered or skipped, so this lives outside the scrolling
 * transcript like the permission bar.
 */
export function FormBar({
  forms,
  onSubmit,
  onCancel,
}: {
  forms: FormRequest[]
  onSubmit: (formId: string, answer: FormAnswer) => void
  onCancel: (formId: string) => void
}) {
  const pending = forms.filter((form) => form.status === 'pending')
  if (pending.length === 0) return null

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="flex flex-col gap-[var(--space-2)] rounded-t-[var(--radius-md)] border border-b-0 px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{
        borderColor: 'var(--accent)',
        backgroundColor: 'var(--accent-soft)',
      }}
    >
      <div>
        <p className="font-semibold" style={{ color: 'var(--ink)' }}>
          The assistant has a question
          {pending.length > 1 && (
            <span
              className="ml-[var(--space-1)] font-normal"
              style={{ color: 'var(--ink-muted)' }}
            >
              ({pending.length} waiting)
            </span>
          )}
        </p>
        <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          The run is paused until you answer.
        </p>
      </div>
      {pending.map((form) => (
        <FormCard
          key={form.id}
          form={form}
          onSubmit={onSubmit}
          onCancel={onCancel}
        />
      ))}
    </div>
  )
}

function initialAnswer(fields: FormField[]): FormAnswer {
  const answer: FormAnswer = {}
  for (const field of fields) {
    if (field.default !== undefined) answer[field.key] = field.default
    else if (field.type === 'multiselect') answer[field.key] = []
  }
  return answer
}

function visible(field: FormField, answer: FormAnswer): boolean {
  if (field.hidden) return false
  if (!field.when || field.when.length === 0) return true
  return field.when.every((condition) => {
    const actual = answer[condition.key]
    return condition.op === 'eq'
      ? actual === condition.value
      : actual !== condition.value
  })
}

function isBlank(field: FormField, answer: FormAnswer): boolean {
  const value = answer[field.key]
  if (field.type === 'boolean') return false
  if (Array.isArray(value)) return value.length === 0
  return value === undefined || value === ''
}

function FormCard({
  form,
  onSubmit,
  onCancel,
}: {
  form: FormRequest
  onSubmit: (formId: string, answer: FormAnswer) => void
  onCancel: (formId: string) => void
}) {
  const [answer, setAnswer] = useState<FormAnswer>(() =>
    initialAnswer(form.fields),
  )

  const setValue = (key: string, value: FormValue) => {
    setAnswer((prev) => ({ ...prev, [key]: value }))
  }

  const shown = form.fields.filter((field) => visible(field, answer))
  const canSubmit = shown.every(
    (field) => !field.required || !isBlank(field, answer),
  )

  return (
    <div
      className="flex flex-col gap-[var(--space-2)] rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-2)]"
      style={{
        borderColor: 'var(--accent)',
        backgroundColor: 'var(--surface)',
      }}
    >
      <p className="font-medium" style={{ color: 'var(--ink)' }}>
        {form.title}
      </p>
      {shown.map((field) => (
        <FormFieldControl
          key={field.key}
          formId={form.id}
          field={field}
          answer={answer}
          setValue={setValue}
        />
      ))}
      <div className="flex flex-wrap gap-[var(--space-2)]">
        <button
          type="button"
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{
            borderColor: 'var(--accent)',
            backgroundColor: 'var(--accent)',
            color: 'var(--on-accent)',
            opacity: canSubmit ? 1 : 0.5,
          }}
          disabled={!canSubmit}
          onClick={() => onSubmit(form.id, answer)}
        >
          Submit
        </button>
        <button
          type="button"
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
          onClick={() => onCancel(form.id)}
        >
          Skip
        </button>
      </div>
    </div>
  )
}

function FormFieldControl({
  formId,
  field,
  answer,
  setValue,
}: {
  formId: string
  field: FormField
  answer: FormAnswer
  setValue: (key: string, value: FormValue) => void
}) {
  const label = field.title || field.key
  const description = field.description && (
    <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
      {field.description}
    </span>
  )

  if (field.type === 'external') {
    return (
      <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
        <a href={field.url} target="_blank" rel="noreferrer">
          {label}
        </a>
      </p>
    )
  }

  if (field.type === 'boolean') {
    return (
      <label className="flex items-center gap-[var(--space-1)]">
        <input
          type="checkbox"
          checked={answer[field.key] === true}
          onChange={(event) => setValue(field.key, event.target.checked)}
        />
        <span>{label}</span>
        {description}
      </label>
    )
  }

  if (field.type === 'multiselect') {
    const selected = Array.isArray(answer[field.key])
      ? (answer[field.key] as string[])
      : []
    return (
      <fieldset className="flex flex-col gap-[var(--space-1)]">
        <legend className="mb-[var(--space-1)]">{label}</legend>
        {description}
        {(field.options ?? []).map((option) => (
          <label
            key={option.value}
            className="flex items-center gap-[var(--space-1)]"
          >
            <input
              type="checkbox"
              checked={selected.includes(option.value)}
              onChange={(event) =>
                setValue(
                  field.key,
                  event.target.checked
                    ? [...selected, option.value]
                    : selected.filter((value) => value !== option.value),
                )
              }
            />
            <span>{option.label}</span>
          </label>
        ))}
      </fieldset>
    )
  }

  if (field.type === 'string' && field.options && field.options.length > 0) {
    return (
      <fieldset className="flex flex-col gap-[var(--space-1)]">
        <legend className="mb-[var(--space-1)]">{label}</legend>
        {description}
        {field.options.map((option) => (
          <label
            key={option.value}
            className="flex items-center gap-[var(--space-1)]"
          >
            <input
              type="radio"
              name={`${formId}-${field.key}`}
              checked={answer[field.key] === option.value}
              onChange={() => setValue(field.key, option.value)}
            />
            <span>{option.label}</span>
            {option.description && (
              <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                {option.description}
              </span>
            )}
          </label>
        ))}
        {field.custom && (
          <input
            type="text"
            aria-label={`${label} (custom)`}
            className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
            style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
            placeholder="Type another answer"
            onChange={(event) => setValue(field.key, event.target.value)}
          />
        )}
      </fieldset>
    )
  }

  if (field.type === 'number' || field.type === 'integer') {
    return (
      <label className="flex flex-col gap-[var(--space-1)]">
        <span>{label}</span>
        {description}
        <input
          type="number"
          step={field.type === 'integer' ? 1 : 'any'}
          min={field.minimum}
          max={field.maximum}
          value={
            typeof answer[field.key] === 'number'
              ? (answer[field.key] as number)
              : ''
          }
          onChange={(event) =>
            setValue(
              field.key,
              event.target.value === '' ? '' : Number(event.target.value),
            )
          }
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
        />
      </label>
    )
  }

  return (
    <label className="flex flex-col gap-[var(--space-1)]">
      <span>{label}</span>
      {description}
      <input
        type="text"
        value={
          typeof answer[field.key] === 'string'
            ? (answer[field.key] as string)
            : ''
        }
        placeholder={field.placeholder}
        minLength={field.minLength}
        maxLength={field.maxLength}
        onChange={(event) => setValue(field.key, event.target.value)}
        className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
        style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
      />
    </label>
  )
}
