// acb-kit ui add popover — Popover (adapted from shadcn/ui, MIT License, Copyright (c) 2023 shadcn) on ACB's tokens. Copied into your ui-src: yours to change.
import * as React from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import { cn } from '@acb/ui'

export const Popover = PopoverPrimitive.Root
export const PopoverTrigger = PopoverPrimitive.Trigger

export const PopoverContent = React.forwardRef<React.ElementRef<typeof PopoverPrimitive.Content>, React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>>(
  ({ className, align = 'start', sideOffset = 4, ...props }, ref) => (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content ref={ref} align={align} sideOffset={sideOffset}
        className={cn('z-menu rounded-md border border-solid border-border bg-card p-3 text-foreground shadow-pop focus-visible:outline-none', className)}
        {...props} />
    </PopoverPrimitive.Portal>
  ),
)
PopoverContent.displayName = 'PopoverContent'
