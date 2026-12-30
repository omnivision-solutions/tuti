"use client"

import * as React from "react"
import { Avatar as AvatarPrimitive } from "@base-ui/react/avatar"
import { cn } from "cn"

function Avatar({
  className,
  size = "default",
  ...props
}: AvatarPrimitive.Root.Props & {
  size?: "default" | "sm" | "lg"
}) {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      data-size={size}
      className={cn(
        "group/avatar relative flex size-8 shrink-0 rounded-full select-none after:absolute after:inset-0 after:rounded-full after:border after:border-border after:mix-blend-darken data-[size=lg]:size-10 data-[size=sm]:size-6 dark:after:mix-blend-lighten",
        className
      )}
      {...props}
    />
  )
}

const noStore = () => () => {}

/**
 * Loads only once it's near the screen. Without `keepMounted`, Base UI loads the picture in script before it draws the `<img>`, so `loading="lazy"` does nothing.
 * Drawn over the initials, and see-through until it has loaded: Base UI marks it `aria-hidden` until then (and when it fails).
 * Not in the server's HTML: on a slow connection pictures would load before the page's scripts, which would then work seconds later.
 */
function AvatarImage({ className, ...props }: AvatarPrimitive.Image.Props) {
  const hydrated = React.useSyncExternalStore(noStore, () => true, () => false)
  if (!hydrated) {
    return null
  }
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      keepMounted
      loading="lazy"
      className={cn(
        "absolute inset-0 aspect-square size-full rounded-full object-cover aria-hidden:opacity-0",
        className
      )}
      {...props}
    />
  )
}

const AVATAR_COLORS = [
  "bg-avatar-1",
  "bg-avatar-2",
  "bg-avatar-3",
  "bg-avatar-4",
  "bg-avatar-5",
  "bg-avatar-6",
]

/**
 * Initials in one of the avatar colours, picked by their first letter so a person has the same one everywhere:
 * by its first UTF-16 unit, decomposed (so a letter with an accent counts as its base letter) and uppercased, so "ada", "A", "Ada R." and an emoji cut in half agree.
 */
function AvatarFallback({
  className,
  ...props
}: AvatarPrimitive.Fallback.Props) {
  const initial = typeof props.children === "string" ? props.children.normalize("NFD").trim().toUpperCase() : ""
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        "flex size-full items-center justify-center rounded-full text-sm font-medium text-avatar-foreground group-data-[size=sm]/avatar:text-xs",
        AVATAR_COLORS[(initial.charCodeAt(0) || 0) % AVATAR_COLORS.length],
        className
      )}
      {...props}
    />
  )
}

function AvatarBadge({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="avatar-badge"
      className={cn(
        "absolute right-0 bottom-0 z-10 inline-flex items-center justify-center rounded-full bg-primary text-primary-foreground bg-blend-color ring-2 ring-background select-none",
        "group-data-[size=sm]/avatar:size-2 group-data-[size=sm]/avatar:[&>svg]:hidden",
        "group-data-[size=default]/avatar:size-2.5 group-data-[size=default]/avatar:[&>svg]:size-2",
        "group-data-[size=lg]/avatar:size-3 group-data-[size=lg]/avatar:[&>svg]:size-2",
        className
      )}
      {...props}
    />
  )
}

function AvatarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="avatar-group"
      className={cn(
        "group/avatar-group flex -space-x-2 *:data-[slot=avatar]:ring-2 *:data-[slot=avatar]:ring-background",
        className
      )}
      {...props}
    />
  )
}

function AvatarGroupCount({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="avatar-group-count"
      className={cn(
        "relative flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm text-muted-foreground ring-2 ring-background group-has-data-[size=lg]/avatar-group:size-10 group-has-data-[size=sm]/avatar-group:size-6 [&>svg]:size-4 group-has-data-[size=lg]/avatar-group:[&>svg]:size-5 group-has-data-[size=sm]/avatar-group:[&>svg]:size-3",
        className
      )}
      {...props}
    />
  )
}

export {
  Avatar,
  AvatarImage,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarBadge,
}
