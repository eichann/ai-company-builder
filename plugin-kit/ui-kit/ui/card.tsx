import * as React from 'react'
import { cn } from '../lib/utils'
export const Card = ({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) =>
  <div className={cn('rounded-lg border border-solid border-border bg-card text-card-foreground shadow-card', className)} {...p} />
export const Badge = ({ className, tone = 'muted', ...p }: React.HTMLAttributes<HTMLSpanElement> & { tone?: 'muted' | 'ai' | 'success' | 'selected' }) =>
  <span className={cn('inline-flex items-center gap-1 rounded-pill border border-solid px-2 py-0 text-caption font-strong whitespace-nowrap',
    tone === 'ai' && 'border-ai-border bg-ai-bg text-ai-text', tone === 'success' && 'border-success-border bg-success-bg text-success-text',
    tone === 'selected' && 'border-selected-border bg-selected-bg text-selected-text', tone === 'muted' && 'border-border bg-muted text-muted-foreground', className)} {...p} />
