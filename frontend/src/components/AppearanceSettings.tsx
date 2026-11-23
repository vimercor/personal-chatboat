/** Appearance: built-in theme picker. */
import { THEMES, type ThemeId } from '../lib/themes'

export interface AppearanceSettingsProps {
  theme: ThemeId
  onChange: (id: ThemeId) => void
  error?: string | null
}

export function AppearanceSettings({ theme, onChange, error }: AppearanceSettingsProps) {
  return (
    <div className="flex flex-col gap-[var(--space-2)]">
      <div
        role="radiogroup"
        aria-label="Theme"
        className="grid grid-cols-1 gap-[var(--space-2)] sm:grid-cols-3"
      >
        {THEMES.map((option) => {
          const selected = option.id === theme
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={selected}
              className="flex flex-col gap-[var(--space-1)] rounded-[var(--radius-md)] border p-[var(--space-2)] text-left"
              style={{
                borderColor: selected ? 'var(--accent)' : 'var(--edge)',
                backgroundColor: 'var(--surface)',
                color: 'var(--ink)',
              }}
              onClick={() => onChange(option.id)}
            >
              <span className="flex items-center justify-between gap-[var(--space-1)] text-sm">
                {option.label}
                <span aria-hidden="true" style={{ color: 'var(--accent)' }}>
                  {selected ? '✓' : ''}
                </span>
              </span>
              <span aria-hidden="true" className="flex gap-[2px]">
                {option.swatches.map((swatch) => (
                  <span
                    key={swatch}
                    className="h-[10px] flex-1 rounded-[2px]"
                    style={{ backgroundColor: swatch }}
                  />
                ))}
              </span>
              <span
                aria-hidden="true"
                className="flex h-[44px] flex-col justify-center gap-[3px] rounded-[var(--radius-sm)] p-[var(--space-1)]"
                style={{ backgroundColor: 'var(--bg)' }}
              >
                <span
                  className="h-[6px] w-3/4 rounded-full"
                  style={{ backgroundColor: 'var(--surface)' }}
                />
                <span
                  className="h-[6px] w-1/2 rounded-full"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
                <span
                  className="h-[6px] w-2/3 rounded-full"
                  style={{ backgroundColor: 'var(--ink)' }}
                />
              </span>
            </button>
          )
        })}
      </div>
      <p className="text-xs" style={{ color: 'var(--ink-faint)' }}>
        Built-in themes. More can be added later.
      </p>
      {error ? (
        <p role="alert" className="text-xs" style={{ color: 'var(--danger)' }}>
          {error}
        </p>
      ) : null}
    </div>
  )
}