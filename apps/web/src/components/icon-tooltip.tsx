"use client";

import type { ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** The shared tooltip keeps an icon's name available on hover and keyboard focus. Off (`disabled`), it stays wrapped, so a
 * control that gains or loses its tooltip while focused isn't made again (which would drop the focus). */
export function IconTooltip({ label, disabled, children }: { label: string; disabled?: boolean; children: ReactElement }) {
  return <Tooltip disabled={disabled}><TooltipTrigger render={children} /><TooltipContent>{label}</TooltipContent></Tooltip>;
}
