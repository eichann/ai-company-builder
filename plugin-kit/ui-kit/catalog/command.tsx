// acb-kit ui add command — Command (adapted from shadcn/ui, MIT License, Copyright (c) 2023 shadcn, on cmdk) on ACB's tokens. Copied into your ui-src: yours to change.
import * as React from 'react'
import { Command as CommandPrimitive } from 'cmdk'
import { cn } from '@acb/ui'

export const Command = React.forwardRef<React.ElementRef<typeof CommandPrimitive>, React.ComponentPropsWithoutRef<typeof CommandPrimitive>>(
  ({ className, ...props }, ref) => (
    <CommandPrimitive ref={ref} className={cn('flex w-full flex-col overflow-hidden rounded-md bg-card text-foreground', className)} {...props} />
  ),
)
Command.displayName = 'Command'

export const CommandInput = React.forwardRef<React.ElementRef<typeof CommandPrimitive.Input>, React.ComponentPropsWithoutRef<typeof CommandPrimitive.Input>>(
  ({ className, ...props }, ref) => (
    <CommandPrimitive.Input ref={ref}
      className={cn('h-control w-full rounded-md border border-solid border-input bg-card px-3 text-body text-foreground font-body placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}
      {...props} />
  ),
)
CommandInput.displayName = 'CommandInput'

export const CommandList = React.forwardRef<React.ElementRef<typeof CommandPrimitive.List>, React.ComponentPropsWithoutRef<typeof CommandPrimitive.List>>(
  ({ className, ...props }, ref) => <CommandPrimitive.List ref={ref} className={cn('max-h-post overflow-y-auto py-1', className)} {...props} />,
)
CommandList.displayName = 'CommandList'

export const CommandEmpty = React.forwardRef<React.ElementRef<typeof CommandPrimitive.Empty>, React.ComponentPropsWithoutRef<typeof CommandPrimitive.Empty>>(
  ({ className, ...props }, ref) => <CommandPrimitive.Empty ref={ref} className={cn('py-3 text-center text-small text-muted-foreground', className)} {...props} />,
)
CommandEmpty.displayName = 'CommandEmpty'

export const CommandGroup = React.forwardRef<React.ElementRef<typeof CommandPrimitive.Group>, React.ComponentPropsWithoutRef<typeof CommandPrimitive.Group>>(
  ({ className, ...props }, ref) => <CommandPrimitive.Group ref={ref} className={cn('grid gap-1 text-foreground', className)} {...props} />,
)
CommandGroup.displayName = 'CommandGroup'

export const CommandItem = React.forwardRef<React.ElementRef<typeof CommandPrimitive.Item>, React.ComponentPropsWithoutRef<typeof CommandPrimitive.Item>>(
  ({ className, ...props }, ref) => (
    <CommandPrimitive.Item ref={ref}
      className={cn('flex min-h-control-sm cursor-pointer items-center gap-2 rounded-sm px-2 text-small data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-disabled', className)}
      {...props} />
  ),
)
CommandItem.displayName = 'CommandItem'
