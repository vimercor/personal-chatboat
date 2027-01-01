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
      className="flex max-h-[40dvh] flex-col gap-[var(--space-2)] overflow-y-auto rounded-t-[var(--radius-md)] border border-b-0 bg-[var(--surface)] px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{
        borderColor: 'var(--edge)',
        boxShadow: '0 -4px 16px var(--shadow)',
      }}
    >
      <header className="flex items-start gap-[var(--space-2)]">
        <span
          aria-hidden="true"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold"
          style={{
            backgroundColor: 'var(--accent-soft)',
            color: 'var(--accent)',
          }}
        >
          ?
        </span>
        <div className="min-w-0 flex-1">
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
            The assistant is paused until you answer.
          </p>
        </div>
      </header>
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

function FieldLabel({
  label,
  required,
}: {
  label: string
  required?: boolean
}) {
  return (
    <span className="flex items-baseline gap-[var(--space-1)] text-sm font-medium">
      <span>{label}</span>
      {required && (
        <>
          <span
            aria-hidden="true"
            className="text-xs font-semibold"
            style={{ color: 'var(--danger)' }}
          >
            *
          </span>
          <span className="sr-only">Required</span>
        </>
      )}
    </span>
  )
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
    <article
      className="flex flex-col gap-[var(--space-2)] rounded-[var(--radius-md)] border bg-[var(--bg)] px-[var(--space-2)] py-[var(--space-2)]"
      style={{ borderColor: 'var(--edge)' }}
    >
      <h3 className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
        {form.title}
      </h3>
      <div
        data-testid="form-body"
        className="flex max-h-[24dvh] flex-col gap-[var(--space-2)] overflow-y-auto pe-[var(--space-1)]"
      >
        {shown.map((field) => (
          <FormFieldControl
            key={field.key}
            formId={form.id}
            field={field}
            answer={answer}
            setValue={setValue}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-[var(--space-2)]">
        <button
          type="button"
          className="rounded-[var(--radius-sm)] border px-[var(--space-3)] py-[var(--space-1)] text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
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
          className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          style={{ color: 'var(--ink-muted)' }}
          onClick={() => onCancel(form.id)}
        >
          Skip
        </button>
      </div>
    </article>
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
      <div className="flex flex-col gap-[var(--space-1)]">
        <FieldLabel label={label} required={field.required} />
        {description}
        {field.url && (
          <a
            href={field.url}
            target="_blank"
            rel="noreferrer"
            className="text-xs underline underline-offset-2 break-all"
            style={{ color: 'var(--accent)' }}
          >
            {field.url}
          </a>
        )}
      </div>
    )
  }

  if (field.type === 'boolean') {
    return (
      <label
        className="flex cursor-pointer items-start gap-[var(--space-2)] rounded-[var(--radius-sm)] border bg-[var(--surface)] px-[var(--space-2)] py-[var(--space-1)]"
        style={{ borderColor: 'var(--edge)' }}
      >
        <input
          type="checkbox"
          aria-label={label}
          className="mt-[0.15rem]"
          checked={answer[field.key] === true}
          onChange={(event) => setValue(field.key, event.target.checked)}
        />
        <span className="flex flex-col gap-[var(--space-1)]">
          <FieldLabel label={label} required={field.required} />
          {description}
        </span>
      </label>
    )
  }

  if (field.type === 'multiselect') {
    const selected = Array.isArray(answer[field.key])
      ? (answer[field.key] as string[])
      : []
    return (
      <fieldset
        className="flex flex-col gap-[var(--space-1)]"
        aria-required={field.required || undefined}
      >
        <legend className="mb-[var(--space-1)]">
          <FieldLabel label={label} required={field.required} />
        </legend>
        {description}
        <div className="flex max-h-[10rem] flex-col gap-[var(--space-1)] overflow-y-auto">
          {(field.options ?? []).map((option) => {
            const checked = selected.includes(option.value)
            return (
              <label
                key={option.value}
                className="flex cursor-pointer items-start gap-[var(--space-2)] rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)]"
                style={{
                  borderColor: checked ? 'var(--accent)' : 'var(--edge)',
                  backgroundColor: checked
                    ? 'var(--accent-soft)'
                    : 'var(--surface)',
                }}
              >
                <input
                  type="checkbox"
                  aria-label={option.label}
                  className="mt-[0.15rem]"
                  checked={checked}
                  onChange={(event) =>
                    setValue(
                      field.key,
                      event.target.checked
                        ? [...selected, option.value]
                        : selected.filter((value) => value !== option.value),
                    )
                  }
                />
                <span className="flex flex-col gap-[var(--space-1)]">
                  <span>{option.label}</span>
                  {option.description && (
                    <span
                      className="text-xs"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {option.description}
                    </span>
                  )}
                </span>
              </label>
            )
          })}
        </div>
      </fieldset>
    )
  }

  if (field.type === 'string' && field.options && field.options.length > 0) {
    return (
      <fieldset
        className="flex flex-col gap-[var(--space-1)]"
        aria-required={field.required || undefined}
      >
        <legend className="mb-[var(--space-1)]">
          <FieldLabel label={label} required={field.required} />
        </legend>
        {description}
        <div className="flex max-h-[10rem] flex-col gap-[var(--space-1)] overflow-y-auto">
          {field.options.map((option) => {
            const checked = answer[field.key] === option.value
            return (
              <label
                key={option.value}
                className="flex cursor-pointer items-start gap-[var(--space-2)] rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)]"
                style={{
                  borderColor: checked ? 'var(--accent)' : 'var(--edge)',
                  backgroundColor: checked
                    ? 'var(--accent-soft)'
                    : 'var(--surface)',
                }}
              >
                <input
                  type="radio"
                  name={`${formId}-${field.key}`}
                  aria-label={option.label}
                  className="mt-[0.15rem]"
                  checked={checked}
                  onChange={() => setValue(field.key, option.value)}
                />
                <span className="flex flex-col gap-[var(--space-1)]">
                  <span>{option.label}</span>
                  {option.description && (
                    <span
                      className="text-xs"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {option.description}
                    </span>
                  )}
                </span>
              </label>
            )
          })}
        </div>
        {field.custom && (
          <input
            type="text"
            aria-label={`${label} (custom)`}
            className="rounded-[var(--radius-sm)] border bg-[var(--surface)] px-[var(--space-2)] py-[var(--space-1)] text-xs"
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
        <FieldLabel label={label} required={field.required} />
        {description}
        <input
          type="number"
          aria-label={label}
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
          className="rounded-[var(--radius-sm)] border bg-[var(--surface)] px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
        />
      </label>
    )
  }

  return (
    <label className="flex flex-col gap-[var(--space-1)]">
      <FieldLabel label={label} required={field.required} />
      {description}
      <input
        type="text"
        aria-label={label}
        value={
          typeof answer[field.key] === 'string'
            ? (answer[field.key] as string)
            : ''
        }
        placeholder={field.placeholder}
        minLength={field.minLength}
        maxLength={field.maxLength}
        onChange={(event) => setValue(field.key, event.target.value)}
        className="rounded-[var(--radius-sm)] border bg-[var(--surface)] px-[var(--space-2)] py-[var(--space-1)] text-xs"
        style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
      />
    </label>
  )
}
