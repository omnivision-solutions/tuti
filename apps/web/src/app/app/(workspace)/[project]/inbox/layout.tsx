import { InboxPicks } from "@/components/inbox/inbox-selection";
import { productSection } from "@/lib/product-sections";

/** Inbox's pages: not found while it's off (docs/plan.md, ST39). */
const InboxSection = productSection("INBOX");

/** Inbox's pages, with the list's picks kept from one to the next (the list, a conversation's page). */
export default function InboxLayout(props: LayoutProps<"/app/[project]/inbox">) {
  return (
    <InboxSection {...props}>
      <InboxPicks>{props.children}</InboxPicks>
    </InboxSection>
  );
}
