import { FileSpreadsheetIcon, GlobeIcon, PackageIcon, SparklesIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

// Each tool's mark, simplified from its own site's icon, in its own colours on a square that `ImportSourceLogo` rounds
// (lucide has no brand icons). Brand colours are the tools', so they're written here rather than as tokens.
const tile = (fill: string, children: ReactNode, viewBox = "0 0 24 24") => (
  <svg viewBox={viewBox}>
    <rect x="-100" y="-100" width="300" height="300" fill={fill} />
    {children}
  </svg>
);

/** The tools' marks, by IMPORT_SOURCES' keys (and "fresh", Starting fresh). A key without one gets a neutral icon. */
export const IMPORT_SOURCE_LOGOS: Record<string, () => ReactNode> = {
  fresh: () => <SparklesIcon className="size-4.5" />,
  website: () => <GlobeIcon className="size-4.5" />,
  csv: () => <FileSpreadsheetIcon className="size-4.5" />,
  featurebase: () =>
    tile(
      "#5048e5",
      <g transform="translate(6.5 6.5) scale(0.8636)" fill="#fff">
        <path d="M19.1064 5.83416C20.158 6.56113 20.9798 7.5734 21.4753 8.75178C21.9708 9.93015 22.1194 11.2256 21.9034 12.4855C21.6875 13.7455 21.1159 14.9175 20.2564 15.8636C19.3966 16.8096 18.2845 17.4905 17.051 17.8257C16.5252 17.966 15.9676 17.9289 15.4649 17.7204C14.9622 17.5117 14.5422 17.1434 14.27 16.6719C13.9978 16.2007 13.8887 15.6527 13.9593 15.113C14.03 14.5733 14.2765 14.072 14.6609 13.6866L16.5655 11.7805C17.3635 10.9869 17.983 10.0324 18.3831 8.98044C18.783 7.92853 18.954 6.80343 18.8848 5.68018C18.954 5.73046 19.031 5.78073 19.1064 5.83416Z" />
        <path d="M5.83416 2.89086C6.56162 1.83999 7.57408 1.01873 8.75243 0.523713C9.93076 0.0286976 11.226 -0.11949 12.4857 0.0965962C13.7454 0.312681 14.9172 0.884048 15.8633 1.74347C16.8093 2.6029 17.49 3.71462 17.8257 4.94786C17.9671 5.47402 17.9308 6.0321 17.7226 6.53556C17.5144 7.03903 17.1459 7.45973 16.6743 7.73243C16.2027 8.00514 15.6542 8.11461 15.114 8.04386C14.5738 7.97311 14.0721 7.7261 13.6866 7.34115L11.782 5.43658C10.9869 4.64077 10.0321 4.02268 8.98054 3.62315C7.92898 3.2236 6.80464 3.05167 5.68173 3.11872C5.73045 3.04329 5.7823 2.96629 5.83416 2.89086Z" />
        <path d="M2.89086 16.1631C1.83999 15.4357 1.01873 14.4232 0.523713 13.2449C0.0286976 12.0665 -0.11949 10.7713 0.0965962 9.51164C0.312681 8.25193 0.884028 7.08015 1.74345 6.13414C2.60287 5.18812 3.71461 4.50723 4.94785 4.17159C5.47456 4.02776 6.03405 4.06225 6.53911 4.2697C7.04416 4.47713 7.46641 4.84585 7.73998 5.31836C8.01353 5.79087 8.12306 6.34062 8.0515 6.8819C7.97992 7.42318 7.73126 7.92556 7.34428 8.31074L5.43972 10.2153C5.17872 10.4773 4.93564 10.7566 4.71213 11.0513C3.57219 12.5614 3.00831 14.4285 3.12186 16.3171C3.04486 16.2668 2.96786 16.2165 2.89086 16.1631Z" />
        <path d="M16.1648 19.1064C15.4374 20.1578 14.4249 20.9795 13.2463 21.4748C12.0678 21.9701 10.7722 22.1185 9.51222 21.9024C8.2522 21.6862 7.08014 21.1147 6.134 20.2549C5.18786 19.3952 4.50702 18.2831 4.1716 17.0494C4.02861 16.5228 4.06372 15.9635 4.27149 15.4588C4.47927 14.9541 4.84802 14.5323 5.32039 14.2589C5.79276 13.9855 6.34227 13.876 6.88338 13.9472C7.42449 14.0185 7.92685 14.2666 8.31233 14.653L10.2169 16.5575C10.4778 16.8198 10.7572 17.063 11.0529 17.2851C12.562 18.4258 14.429 18.9898 16.3172 18.8754C16.2685 18.9524 16.2167 19.0309 16.1648 19.1064Z" />
      </g>,
      "0 0 32 32",
    ),
  intercom: () =>
    tile(
      "#000",
      <g fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round">
        <path d="M7 8.5v5M9.5 7v8M12 6.5v9M14.5 7v8M17 8.5v5" />
        <path d="M6.5 17.2q5.5 3.6 11 0" />
      </g>,
    ),
  ferndesk: () =>
    tile(
      "#F2CFA8",
      <>
        <path d="M106-6v58.5c-8.5 1.1-13.8.1-15.2-5-1.2-5-1.5-10.5-3.8-15.5-2-4.2-5-6.8-8.5-7.5-2-1-4.2-1.3-6.5-1-8 1.5-13.5 5-16.5 10.5-2.5 4.5-7.5 6.5-12 6.5-3 0-5.1 1.2-7 3.5-3 2.5-8 7.5-11 11.5-2 2.7-5.9 3.9-8 1-2.5-4.5-9.5-9.5-23.5-11.5V-6Z" fill="#A6D924" />
        <path d="M37 63.2q13-9.3 26 0" fill="none" stroke="#B07A55" strokeWidth="6.7" strokeLinecap="round" />
        <g fill="#fff" stroke="#B07A55" strokeWidth="7.4" strokeLinejoin="round" paintOrder="stroke">
          <path d="M10 66c0-14.5 2.3-16.7 16.8-16.7a16.7 16.7 0 1 1-16.8 16.7Z" />
          <path d="M90 66c0-14.5-2.3-16.7-16.8-16.7a16.7 16.7 0 1 0 16.8 16.7Z" />
        </g>
        <rect x="29.9" y="56.5" width="9.8" height="15.8" rx="4.9" fill="#2A1A14" />
        <rect x="60.4" y="56.5" width="9.8" height="15.8" rx="4.9" fill="#2A1A14" />
      </>,
      "6 6 88 88",
    ),
  canny: () =>
    tile(
      "#525DF9",
      <path d="M16.67 10.6A4.8 6 0 1 0 16.67 13.4M10.8 10.8a1.6 1.6 0 0 1 3.2 0" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />,
    ),
  frill: () =>
    tile(
      "#EE5C80",
      <path
        d="M4.5 9.2l6.3-4.4q1-.3.4.8l-2.8 7.2q-.2.8.6.3l7.5-2.5q1-.2.5.8l-2.7 6.2q-.1.8.7.7h3.6"
        fill="none"
        stroke="#fff"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />,
    ),
  userjot: () =>
    tile(
      "#fff",
      <g transform="translate(64 64) scale(0.64) translate(-64 -64)">
        <path
          d="M5.89913 90.8654C8.0522 95.5121 10.6368 100.378 9.13098 105.618C8.06985 109.311 5.75106 112.334 5.42471 116.308C4.86915 123.072 10.8259 128.553 17.5205 127.438C23.7626 126.398 29.7626 120.467 36.339 122.014C36.9967 122.168 39.1761 122.939 44.4944 124.841C50.4386 126.967 56.7724 128 64 128C99.3462 128 128 99.3462 128 64C128 28.6538 99.3462 0 64 0C28.6538 0 0 28.6538 0 64C0 73.5861 2.11243 82.6911 5.89913 90.8654Z"
          fill="#1F1F1F"
        />
        <path d="M86 82.6663C80.9833 89.3457 72.9962 93.6663 64 93.6663C55.0038 93.6663 47.0167 89.3457 42 82.6663" fill="none" stroke="#fff" strokeWidth="13" strokeLinecap="round" strokeLinejoin="round" />
      </g>,
      "0 0 128 128",
    ),
  nolt: () =>
    tile(
      "#FD7672",
      <>
        <rect x="6" y="6" width="12" height="6" fill="#fff" />
        <rect x="12" y="12" width="6" height="6" fill="#fff" fillOpacity="0.6" />
      </>,
    ),
};

/** A source's logo on its card in the import picker: its tool's mark, or a neutral icon (a site, starting fresh, a tool without one). */
export function ImportSourceLogo({ source, className }: { source: string; className?: string }) {
  const logo = IMPORT_SOURCE_LOGOS[source]?.() ?? <PackageIcon className="size-4.5" />;
  return (
    <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground [&>svg:not([class])]:size-full", className)}>
      {logo}
    </span>
  );
}
