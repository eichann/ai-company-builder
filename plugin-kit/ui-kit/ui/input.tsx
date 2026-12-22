import * as React from 'react'
import { cn } from '../lib/utils'

const field = 'w-full min-w-0 rounded-sm border border-solid border-primary bg-card px-2 py-1 text-body text-foreground font-body shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, type = 'text', ...props }, ref) =>
  <input type={type} className={cn(field, className)} ref={ref} {...props} />)
Input.displayName = 'Input'
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...props }, ref) =>
  <textarea className={cn(field, 'resize-y box-border', className)} ref={ref} {...props} />)
Textarea.displayName = 'Textarea'
