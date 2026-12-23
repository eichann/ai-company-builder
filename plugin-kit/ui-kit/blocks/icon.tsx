const PATHS = {
  pen: 'M4 16l1-4 8.5-8.5 3 3L8 15l-4 1z', right: 'M8 4l6 6-6 6', down: 'M4 8l6 6 6-6', copy: 'M7 7h9v10H7zM4 13V3h9',
  check: 'M4 10.5l4 4 8-9', chat: 'M3 4h14v9.5H9L5 17v-3.5H3z', redo: 'M13 5l4 4-4 4M17 9H8a5 5 0 000 10h1', spark: 'M10 2v4M10 14v4M2 10h4M14 10h4M5 5l2.5 2.5M12.5 12.5L15 15M15 5l-2.5 2.5M7.5 12.5L5 15',
} as const
export type IconName = keyof typeof PATHS
export const Icon = ({ name, className = '' }: { name: IconName; className?: string }) => (
  <svg viewBox="0 0 20 20" className={`size-icon-sm shrink-0 ${className}`} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>
)
