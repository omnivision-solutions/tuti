"use client";

import { usePathname } from "next/navigation";
import { createContext, type ReactNode, useContext } from "react";

import { usePreviewPage } from "@/components/customize-shell";
import { Pane, PaneBody, PaperPaneHeader } from "@/components/pane";
import { InOrderProvider } from "@/components/trpc";
import { Button } from "@/components/ui/button";

/** Settings' menu groups, each with its pages' addresses (the Settings layout's), for the group over a page's title. */
const SettingsGroupsContext = createContext<{ title: string; hrefs: string[] }[]>([]);

export function SettingsGroups({ groups, children }: { groups: { title: string; hrefs: string[] }[]; children: ReactNode }) {
  return <SettingsGroupsContext value={groups}>{children}</SettingsGroupsContext>;
}

/** The menu group of the Settings page on the URL (a page inside one, such as a workflow, is in its group); none outside Settings (Account). */
export function useSettingsGroup(): string | undefined {
  const pathname = usePathname();
  return useContext(SettingsGroupsContext).find((group) => group.hrefs.some((href) => pathname === href || pathname.startsWith(`${href}/`)))?.title;
}

/** The redesign's sheet: a little rounder than other panes, lifted off the canvas by a soft shadow. */
export const SETTINGS_SHEET = "rounded-[1.125rem] shadow-[0_20px_50px_rgb(8_8_8/0.05),0_2px_8px_rgb(8_8_8/0.03)]";

/**
 * A settings page (Settings', beside its section pane): a pane titled by the page under its menu group, with one line
 * under the title on what the page decides (`description`), then its cards in one column lined up under the title,
 * a line between each.
 * `back`: the page it's a part of (Advanced tuning's Code changes), in place of the group.
 * A page with forms (useCustomizeForm) gets "Save changes" in its header, the one Save on the page: enabled once
 * something differs from what's saved, and leaving with changes not saved asks first, as on the pages with a preview. Its saves
 * share one queue (InOrderProvider), the page's: they land in the order made, and a new page starts a fresh one.
 */
export function SettingsPane({
  title,
  description,
  back,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  back?: { href: string; label: ReactNode };
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { provider, leaveDialog, hasForms, dirty, pending, save } = usePreviewPage(title);
  const group = useSettingsGroup();
  return provider(
    <InOrderProvider>
    <Pane aria-label={title} className={SETTINGS_SHEET}>
      <PaperPaneHeader
        title={title}
        eyebrow={group}
        description={description}
        back={back}
        actions={
          (actions || hasForms) && (
            <>
              {actions}
              {hasForms && (
                <Button type="button" disabled={!dirty || pending} focusableWhenDisabled onClick={save}>
                  {pending ? "Saving…" : "Save changes"}
                </Button>
              )}
            </>
          )
        }
      />
      <PaneBody className="px-4 pt-5 pb-8 @min-[48rem]/app:px-8 @min-[48rem]/app:pt-7 @min-[48rem]/app:pb-11">
        {/* A line across the column between its cards (and what holds one: a page's own component). */}
        <div className="flex max-w-160 flex-col gap-8 [&>*+*]:border-t [&>*+*]:pt-8">
          {children}
        </div>
      </PaneBody>
      {leaveDialog}
    </Pane>
    </InOrderProvider>,
  );
}
