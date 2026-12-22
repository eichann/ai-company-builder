import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../lib/utils'

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-small font-strong transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-icon-sm [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground border border-solid border-primary shadow-card hover:bg-primary-hover',
        outline: 'border border-solid border-input bg-card text-foreground hover:bg-muted',
        ghost: 'border border-solid border-transparent bg-transparent text-link hover:bg-accent hover:text-accent-foreground',
        destructive: 'bg-destructive text-destructive-foreground border border-solid border-destructive hover:bg-danger-hover',
      },
      size: { default: 'min-h-control-sm px-3', sm: 'min-h-control-sm px-2.5', lg: 'h-control px-4' },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> { asChild?: boolean }
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, asChild = false, type = 'button', ...props }, ref) => {
  const Comp = asChild ? Slot : 'button'
  return <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} type={type} {...props} />
})
Button.displayName = 'Button'
