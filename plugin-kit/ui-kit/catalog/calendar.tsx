// acb-kit ui add calendar — Calendar (adapted from shadcn/ui, MIT License, Copyright (c) 2023 shadcn, on react-day-picker) on ACB's tokens. Copied into your ui-src: yours to change.
import * as React from 'react'
import { DayPicker } from 'react-day-picker'
import { ja } from 'react-day-picker/locale'
import { buttonVariants, cn } from '@acb/ui'

export type CalendarProps = React.ComponentProps<typeof DayPicker>

export function Calendar({ className, classNames, showOutsideDays = true, ...props }: CalendarProps) {
  return (
    <DayPicker
      locale={ja}
      showOutsideDays={showOutsideDays}
      className={cn('p-2 text-foreground font-body', className)}
      classNames={{
        months: 'relative flex flex-col gap-4',
        month: 'grid gap-2',
        month_caption: 'flex min-h-control-sm items-center justify-center text-small font-strong',
        nav: 'absolute inset-x-0 top-0 flex items-center justify-between',
        button_previous: cn(buttonVariants({ variant: 'ghost', size: 'sm' })),
        button_next: cn(buttonVariants({ variant: 'ghost', size: 'sm' })),
        month_grid: 'w-full border-collapse',
        weekdays: 'flex',
        weekday: 'size-8 text-caption text-muted-foreground font-body',
        week: 'mt-1 flex w-full',
        day: 'size-8 p-0 text-center text-small',
        day_button: 'size-8 rounded-sm border-0 bg-transparent p-0 text-small text-inherit font-body cursor-pointer hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        selected: 'rounded-sm bg-primary text-primary-foreground',
        today: 'font-strong text-link',
        outside: 'text-muted-foreground',
        disabled: 'opacity-disabled',
        hidden: 'invisible',
        ...classNames,
      }}
      {...props}
    />
  )
}
