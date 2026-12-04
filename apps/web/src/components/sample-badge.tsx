"use client";

import { Clock3Icon } from "lucide-react";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";

/** Sample content's label (server/sample-content.ts), wherever it's shown. */
export function SampleBadge() {
  return (
    <Badge variant="outline" className="border-dashed text-muted-foreground">
      {useTranslations("feedback")("sample")}
    </Badge>
  );
}

/** A post held for the team's approval (heldAt), as its author sees it: nobody else does yet. */
export function HeldBadge() {
  return (
    <Badge variant="outline" className="shrink-0 text-muted-foreground">
      <Clock3Icon aria-hidden />
      {useTranslations("feedback")("waitingForApproval")}
    </Badge>
  );
}
