/** The address for anything about tuti.so's terms and privacy. */
export const CONTACT_EMAIL = "hello@tuti.so";

export const contact = (
  // Its own link look for the pricing page's line; on the text pages site.css's wins.
  <a href={`mailto:${CONTACT_EMAIL}`} className="font-medium text-primary underline-offset-4 hover:underline">
    {CONTACT_EMAIL}
  </a>
);

/** tuti.so's terms and privacy policy (a self-hosted server's operator writes their own): one column of text on the page's left edge (site.css). */
export function LegalPage({ title, updated, children }: { title: string; updated: string; children: React.ReactNode }) {
  return (
    <div data-full className="site-wrap">
      <article className="site-legal">
        <h1>{title}</h1>
        <p>Last updated {updated}</p>
        {children}
      </article>
    </div>
  );
}
