import { ArrowRightIcon, CheckIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { FEATURES, feature } from "../../../features";
import { SIGN_UP } from "../../../links";
import { pageMetadata } from "../../../metadata";
import { CONTENT } from "./content";

// The pictures' styles (the earlier page's), then this page's own, which win.
import "../../../landing.css";
import "./features.css";

/**
 * A feature's page (features.ts, its words and pictures in content.tsx): the home page's look (features.css) for one
 * part of Tuti. Its hero and the product's window, what it does as cards of pictures, the features it works with, and
 * the closing call to action. The pictures are the earlier page's (scenes.tsx, drawn by landing.css in the product's
 * own colours), which is why the page stays inside `.lp`.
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

/** A headline in two: what comes before its accent phrase, and the phrase (content.tsx names it; it ends the headline). */
function split(text: string, accent: string) {
  if (!text.endsWith(accent)) throw new Error(`"${accent}" doesn't end "${text}"`);
  return [text.slice(0, -accent.length).trimEnd(), accent] as const;
}

/** The trial button and the link to the plans, under the hero and in the closing band. */
const actions = (
  <div className="fpx-actions">
    {/* Into the app (another app on this domain): a plain link. */}
    <a href={SIGN_UP} className="site-cta">
      Start free trial
      <span className="site-cta-arrow" aria-hidden>
        <ArrowRightIcon />
      </span>
    </a>
    <Link className="site-link" href="/pricing">
      See pricing
    </Link>
  </div>
);

export default async function FeaturePage({ params }: PageProps<"/features/[slug]">) {
  const { slug } = await params;
  const f = feature(slug);
  if (!f) notFound();
  const { headline, accent, sub, url, hero, parts, related } = CONTENT[slug];
  const [before, phrase] = split(headline, accent);
  return (
    <div data-full className="lp fpx">
      <header className="site-wrap fpx-top">
        <span className="site-badge">
          <f.icon aria-hidden />
          {f.name}
        </span>
        <h1 className="fpx-h1">
          <span>{before}</span> <span className="site-accent">{phrase}</span>
        </h1>
        <p className="fpx-sub">{sub}</p>
        {actions}
        <div className="fpx-stage">
          <div className="fpx-win">
            <div className="fpx-win-in">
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
        </div>
      </header>
      {parts.map(({ eyebrow, title: partTitle, accent: partAccent, sub: partSub, sections }, n) => (
        <section key={n} className="fpx-part">
          <div className="site-wrap">
            {/* The cards' titles are h3s: a heading over them, the part's own or (for screen readers) "What it does". */}
            {partTitle ? (
              <div className="fpx-head">
                {eyebrow && (
                  <span className="site-badge">
                    {eyebrow[1]}
                    {eyebrow[0]}
                  </span>
                )}
                <h2>
                  {partAccent ? (
                    <>
                      {split(partTitle, partAccent)[0]} <span className="site-accent">{partAccent}</span>
                    </>
                  ) : (
                    partTitle
                  )}
                </h2>
                {partSub && <p>{partSub}</p>}
              </div>
            ) : (
              <h2 className="sr-only">What it does</h2>
            )}
            <div className="fpx-cards">
              {sections.map(({ title, line, picture, wide, dark }) => (
                <div key={title} className={`fpx-card${wide ? " is-wide" : ""}${dark ? " is-dark" : ""}`}>
                  <h3>{title}</h3>
                  <p>{line}</p>
                  {picture}
                </div>
              ))}
            </div>
          </div>
        </section>
      ))}
      <section className="fpx-rest">
        <div className="site-wrap">
          <h2>
            Works with the <span className="site-accent">rest of Tuti.</span>
          </h2>
          <ul className="fpx-rest-list">
            {related.map((slug) => {
              const r = feature(slug)!;
              return (
                <li key={slug}>
                  <Link href={`/features/${slug}`} className="fpx-rest-item">
                    <span className="site-tile">
                      <r.icon aria-hidden />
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
      <section className="fpx-final">
        <div className="site-wrap">
          <h2>
            Try it on your <span className="site-accent">next release.</span>
          </h2>
          <p className="fpx-final-sub">Set up in minutes, free for 7 days.</p>
          {actions}
          <ul className="fpx-ticks">
            {["7-day free trial, no card", "Import from Intercom, Ferndesk and more", "Redirects for old links", "Open source"].map((item) => (
              <li key={item}>
                <span className="site-tick">
                  <CheckIcon aria-hidden />
                </span>
                {item}
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
