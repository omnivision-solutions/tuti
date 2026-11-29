"use client";

import { cn } from "cn";
import { type ReactNode, useEffect, useRef } from "react";

/**
 * A choice of two to five short options, side by side (docs/design.md → Settings rows): radios, so it's a form
 * field (`name`) and the arrow keys move between its options. `defaultValue` in a form, or `value` and
 * `onValueChange`. Name the group with `aria-label` or `aria-labelledby`. More options, or long ones: a `Select`.
 */
export function Segmented<T extends string>({
  name,
  options,
  defaultValue,
  value,
  onValueChange,
  disabled,
  className,
  ...props
}: {
  name: string;
  options: readonly { value: T; label: ReactNode; /** An icon element (`<SunIcon aria-hidden />`), sized here. */ icon?: ReactNode }[];
  defaultValue?: T;
  value?: T;
  onValueChange?: (value: T) => void;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}) {
  const group = useRef<HTMLDivElement>(null);
  // The replayed click's value, until it renders: then the form around it (useCustomizeForm) hears of it, as it would
  // have of the click. Turned down (the value stays), it never renders, and the form keeps seeing the old value.
  const replayed = useRef<string | null>(null);
  useEffect(() => {
    if (value !== replayed.current) return;
    replayed.current = null;
    group.current?.dispatchEvent(new Event("change", { bubbles: true }));
  }, [value]);
  // Controlled, a radio clicked before the page hydrated is checked in the page but not in `value`, and clicking it again
  // changes nothing. Hydrated, the radios show `value` again and that click is passed on, as a click now would be.
  useEffect(() => {
    const radios = [...(group.current?.querySelectorAll("input") ?? [])];
    const clicked = radios.find((radio) => radio.checked);
    if (value === undefined || !clicked || clicked.value === value) return;
    for (const radio of radios) radio.checked = radio.value === value;
    replayed.current = clicked.value;
    onValueChange?.(clicked.value as T);
    // Once, as the page hydrates: after that, React keeps the radios as `value` says.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div ref={group} role="radiogroup" {...props} className={cn("flex w-fit max-w-full gap-1 rounded-lg bg-muted p-1 has-disabled:pointer-events-none has-disabled:opacity-50", className)}>
      {options.map(({ value: option, label, icon }) => (
        <label
          key={option}
          className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-3 py-1 text-sm font-medium whitespace-nowrap [&>svg]:size-3.5 text-muted-foreground transition-colors hover:text-foreground has-checked:bg-background has-checked:text-foreground has-checked:shadow-sm has-focus-visible:ring-2 has-focus-visible:ring-ring"
        >
          <input
            type="radio"
            name={name}
            value={option}
            disabled={disabled}
            // Controlled, the browser doesn't put back a radio from before a reload or Back: it would read as a click.
            {...(value === undefined ? { defaultChecked: defaultValue === option } : { checked: value === option, autoComplete: "off" })}
            onChange={() => onValueChange?.(option)}
            className="sr-only"
          />
          {icon}
          {label}
        </label>
      ))}
    </div>
  );
}
