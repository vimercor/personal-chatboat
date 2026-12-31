/** Shared inline-SVG shell icons; decorative, currentColor, 16px. */
import type { ReactElement, ReactNode } from 'react'

export type IconProps = { className?: string }

const base = {
  viewBox: '0 0 24 24',
  'aria-hidden': 'true',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  className: 'h-4 w-4 shrink-0',
} as const

function Icon({
  name,
  className,
  children,
}: IconProps & { name: string; children: ReactNode }): ReactElement {
  return (
    <svg {...base} data-icon={name} className={`${base.className}${className ? ` ${className}` : ''}`}>
      {children}
    </svg>
  )
}

export function PlusIcon(props: IconProps): ReactElement {
  return (
    <Icon name="plus" {...props}>
      <path d="M12 5v14M5 12h14" />
    </Icon>
  )
}

export function TerminalIcon(props: IconProps): ReactElement {
  return (
    <Icon name="terminal" {...props}>
      <path d="m4 17 6-5-6-5" />
      <path d="M12 19h8" />
    </Icon>
  )
}

export function HomeIcon(props: IconProps): ReactElement {
  return (
    <Icon name="home" {...props}>
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V21h14V9.5" />
      <path d="M10 21v-6h4v6" />
    </Icon>
  )
}

export function ChevronRightIcon(props: IconProps): ReactElement {
  return (
    <Icon name="chevron-right" {...props}>
      <path d="m9 6 6 6-6 6" />
    </Icon>
  )
}

export function ChevronDownIcon(props: IconProps): ReactElement {
  return (
    <Icon name="chevron-down" {...props}>
      <path d="m6 9 6 6 6-6" />
    </Icon>
  )
}

export function FolderIcon(props: IconProps): ReactElement {
  return (
    <Icon name="folder" {...props}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    </Icon>
  )
}

export function SettingsIcon(props: IconProps): ReactElement {
  return (
    <Icon name="settings" {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </Icon>
  )
}

export function HelpIcon(props: IconProps): ReactElement {
  return (
    <Icon name="help" {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8" />
      <path d="M12 17h.01" />
    </Icon>
  )
}

export function PanelLeftIcon(props: IconProps): ReactElement {
  return (
    <Icon name="panel-left" {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </Icon>
  )
}

export function CloseIcon(props: IconProps): ReactElement {
  return (
    <Icon name="close" {...props}>
      <path d="M6 6l12 12M18 6 6 18" />
    </Icon>
  )
}

export function DotsIcon(props: IconProps): ReactElement {
  return (
    <Icon name="dots" {...props}>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </Icon>
  )
}

export function SearchIcon(props: IconProps): ReactElement {
  return (
    <Icon name="search" {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </Icon>
  )
}

export function ArrowUpIcon(props: IconProps): ReactElement {
  return (
    <Icon name="arrow-up" {...props}>
      <path d="M12 19V5" />
      <path d="m5 12 7-7 7 7" />
    </Icon>
  )
}

export function SquareIcon(props: IconProps): ReactElement {
  return (
    <Icon name="square" {...props}>
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </Icon>
  )
}
