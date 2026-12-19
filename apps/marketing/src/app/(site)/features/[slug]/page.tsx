import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { FEATURES, feature } from "../../../features";
import { Ctas, Eyebrow, Final } from "../../../landing";
import { pageMetadata } from "../../../metadata";
import { CONTENT } from "./content";

/**
 * A feature's page (features.ts, its words and pictures in content.tsx): the home page's look (landing.css) for one part
 * of Tuti. Its hero and product window, what it does as cards of pictures, the features it works with, and the closing
 * call to action.
 */

export const dynamicParams = false;
export const generateStaticParams = () => FEATURES.map(({ slug }) => ({ slug }));

export async function generateMetadata({ params }: PageProps<"/features/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const f = feature(slug);
  if (!f) return {};
  // "Inbox: widget messages and email, one place"
  const metadata = pageMetadata(`/features/${slug}`, `${f.name}: ${f.line[0].toLowerCase()}${f.line.slice(1)}`, CONTENT[slug].sub);
  // Its share image (card.png/route.tsx), with its own alt text.
  const image = { url: `/features/${slug}/card.png`, width: 1200, height: 630, type: "image/png", alt: `${f.name.startsWith("Tuti") ? f.name : `Tuti ${f.name}`}: ${CONTENT[slug].headline}` };
  return { ...metadata, openGraph: { ...metadata.openGraph, images: [image] }, twitter: { ...metadata.twitter, images: [image] } };
}

const icon = { "aria-hidden": true, size: 16 } as const;

const seePricing = (
  <Link className="btn btn-s" href="/pricing">
    See pricing
  </Link>
);

export default async function FeaturePage({ params }: PageProps<"/features/[slug]">) {
  const { slug } = await params;
  const f = feature(slug);
  if (!f) notFound();
  const { headline, sub, url, hero, parts, related } = CONTENT[slug];
  return (
    <div data-full className="lp">
      <header className="hero">
        <div className="wrap">
          <Eyebrow icon={<f.icon {...icon} />}>{f.name}</Eyebrow>
          <h1>{headline}</h1>
          <p className="lead">{sub}</p>
          <Ctas secondary={seePricing} />
        </div>
        <div className="frame">
          <div className="win">
            <div className="bar" aria-hidden>
              <div className="dots">
                <i />
                <i />
                <i />
              </div>
              <div className="url">{url}</div>
            </div>
            {hero}
          </div>
        </div>
      </header>
      {parts.map(({ eyebrow, title: partTitle, sub: partSub, sections }, n) => (
        <section key={n} className="bento-s fp">
          <div className="wrap">
            {/* The cards' titles are h3s: a heading over them, the part's own or (for screen readers) "What it does". */}
            {partTitle ? (
              <div className="center">
                {eyebrow && <Eyebrow icon={eyebrow[1]}>{eyebrow[0]}</Eyebrow>}
                <h2>{partTitle}</h2>
                {partSub && <p className="sub">{partSub}</p>}
              </div>
            ) : (
              <h2 className="sr-only">What it does</h2>
            )}
            <div className="bento">
              {sections.map(({ title, line, picture, wide, dark }) => (
                <div key={title} className={`cell${wide ? " wide" : ""}${dark ? " c-dark" : ""}`}>
                  <h3>{title}</h3>
                  <p>{line}</p>
                  {picture}
                </div>
              ))}
            </div>
          </div>
        </section>
      ))}
      <section className="fp-rel">
        <div className="wrap center">
          <h2>Works with the rest of Tuti.</h2>
          <ul className="land">
            {related.map((slug) => {
              const r = feature(slug)!;
              return (
                <li key={slug}>
                  <Link href={`/features/${slug}`} className="chip">
                    <span className="pi">
                      <r.icon aria-hidden size={18} />
                    </span>
                    <b>{r.name}</b>
                    <small>{r.line}</small>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      </section>
      <Final title="Try it on your next release." sub="Set up in minutes, free for 7 days." secondary={seePricing} />
    </div>
  );
}
