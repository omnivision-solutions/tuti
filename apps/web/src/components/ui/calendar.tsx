"use client"

import * as React from "react"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { type DayButton, DayPicker } from "react-day-picker"
import { cn } from "cn"
import { buttonVariants } from "@/components/ui/button"

/**
 * shadcn/ui's Calendar (react-day-picker), one month with its name centred between small chevrons, in the app's tokens:
 * no borders of its own (the popover it opens in has them), muted weekday initials and days outside the month, the
 * picked day filled with the primary colour.
 */
function Calendar({ className, classNames, showOutsideDays = true, components, ...props }: React.ComponentProps<typeof DayPicker>) {
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn("group/calendar [--cell-size:--spacing(8)]", className)}
      classNames={{
        months: "relative flex flex-col",
        month: "flex w-full flex-col gap-3",
        nav: "absolute inset-x-0 top-0 flex w-full items-center justify-between",
        button_previous: cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "size-(--cell-size) text-muted-foreground aria-disabled:opacity-50"),
        button_next: cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "size-(--cell-size) text-muted-foreground aria-disabled:opacity-50"),
        month_caption: "flex h-(--cell-size) w-full items-center justify-center px-(--cell-size)",
        caption_label: "text-sm font-semibold select-none",
        month_grid: "w-full border-collapse",
        weekdays: "flex",
        weekday: "flex-1 text-xs font-normal text-muted-foreground select-none",
        week: "mt-1 flex w-full",
        day: "group/day relative aspect-square size-(--cell-size) p-0 text-center select-none",
        today: "font-semibold",
        outside: "text-muted-foreground/70",
        disabled: "text-muted-foreground/50",
        hidden: "invisible",
        ...classNames,
      }}
      components={{
        Chevron: ({ className, orientation, ...props }) =>
          orientation === "left" ? <ChevronLeftIcon className={cn("size-4", className)} {...props} /> : <ChevronRightIcon className={cn("size-4", className)} {...props} />,
        DayButton: CalendarDayButton,
        ...components,
      }}
      {...props}
    />
  )
}

function CalendarDayButton({ className, day, modifiers, ...props }: React.ComponentProps<typeof DayButton>) {
  const ref = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => {
    if (modifiers.focused) ref.current?.focus()
  }, [modifiers.focused])
  return (
    <button
      ref={ref}
      type="button"
      data-day={day.isoDate}
      className={cn(
        "inline-flex size-(--cell-size) items-center justify-center rounded-lg text-sm tabular-nums outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none",
        modifiers.selected ? "bg-primary font-semibold text-primary-foreground hover:bg-primary-hover" : modifiers.today && "bg-muted",
        className
      )}
      {...props}
    />
  )
}

export { Calendar }
