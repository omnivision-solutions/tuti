import { REPO_URL } from "../links";
import { SITE_URL } from "../metadata";
import { FAQ } from "./faq";
import { HOME_PLANS, HOME_TRIAL_DAYS } from "./plan-facts";

const offer = (name: string, price: number, unitText: string) => ({
  "@type": "Offer",
  name,
  price: String(price),
  priceCurrency: "USD",
  priceSpecification: { "@type": "UnitPriceSpecification", price: String(price), priceCurrency: "USD", unitCode: "MON", unitText },
  description: `Each price is for one project. ${HOME_TRIAL_DAYS} days free, no card.`,
});

/** The home page for search engines and AI assistants (schema.org, JSON-LD): who makes Tuti, what it is with its prices, and the FAQ word for word. */
export const STRUCTURED_DATA = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "Organization", "@id": `${SITE_URL}/#organization`, name: "Tuti", url: `${SITE_URL}/`, sameAs: [REPO_URL] },
    {
      "@type": "SoftwareApplication",
      "@id": `${SITE_URL}/#software`,
      name: "Tuti",
      url: `${SITE_URL}/`,
      description: FAQ[0].answer,
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web",
      publisher: { "@id": `${SITE_URL}/#organization` },
      offers: HOME_PLANS.flatMap(({ name, month, year }) => [offer(`${name}, billed monthly`, month, "a month"), offer(`${name}, billed annually`, year, "a month, billed annually")]),
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_URL}/#faq`,
      mainEntity: FAQ.map(({ question, answer }) => ({ "@type": "Question", name: question, acceptedAnswer: { "@type": "Answer", text: answer } })),
    },
  ],
};
