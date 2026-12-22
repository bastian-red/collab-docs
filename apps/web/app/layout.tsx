import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';

import './globals.css';

/**
 * The document, the three typefaces, and the skip link.
 *
 * **`auth()` is not called here, and must not be.** A root layout that awaits the
 * session opts every route into dynamic rendering, including `/sign-in`, which has
 * no session to read. Pages read it themselves (`lib/session.ts`).
 *
 * The faces (docs/SPECS.md 8.1, docs/DESIGN.md 2.5):
 *
 * - **Spectral** is the page. Drawn by Production Type for reading documents on
 *   screen, and this is the one project where the body face is the product. It
 *   appears on the page and in document titles and nowhere else, so a reader can
 *   tell somebody's writing from the application by typography alone.
 * - **Karla** is the chrome: toolbar, lists, dialogs. A grotesque that stays
 *   legible at 13px.
 * - **Red Hat Mono** carries ids, byte sizes and `seq`, where columns of digits
 *   must not shuffle.
 *
 * The faces are self-hosted latin-subset woff2 files, committed in
 * `app/fonts/<Face>/` beside their SIL Open Font License. `next/font/google`
 * downloads them during `next build` instead, and CI failed on that fetch
 * intermittently: a build that depends on a third party is not reproducible.
 * `lib/identity.test.ts` and `web/scripts/identity-distinct.mjs` read the face
 * names from the single-quoted `./fonts/<Face>/` paths below, so keep that shape.
 */
const prose = localFont({
  src: [
    { path: './fonts/Spectral/spectral-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: './fonts/Spectral/spectral-latin-400-italic.woff2', weight: '400', style: 'italic' },
    { path: './fonts/Spectral/spectral-latin-600-normal.woff2', weight: '600', style: 'normal' },
    { path: './fonts/Spectral/spectral-latin-600-italic.woff2', weight: '600', style: 'italic' },
  ],
  display: 'swap',
  variable: '--font-prose',
  // A serif, so its metric-matched fallback is one too.
  adjustFontFallback: 'Times New Roman',
});

const ui = localFont({
  src: [
    { path: './fonts/Karla/karla-latin-wght-normal.woff2', weight: '200 800', style: 'normal' },
  ],
  display: 'swap',
  variable: '--font-ui',
});

const mono = localFont({
  src: [
    {
      path: './fonts/Red_Hat_Mono/red-hat-mono-latin-wght-normal.woff2',
      weight: '300 700',
      style: 'normal',
    },
  ],
  display: 'swap',
  variable: '--font-mono',
});

export const metadata: Metadata = {
  title: { default: 'collab-docs', template: '%s | collab-docs' },
  description:
    'A collaborative document editor: Yjs CRDT sync across replicas, an append-only update log ' +
    'that survives kill -9, server-enforced read-only roles, version history and offline merge.',
};

/**
 * `color-scheme` makes the browser paint its own furniture (scrollbars, form
 * controls) in the scheme the stylesheet is using. Without it a dark page keeps a
 * white scrollbar, the one part of the page CSS cannot reach.
 */
export const viewport: Viewport = {
  colorScheme: 'light dark',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${prose.variable} ${ui.variable} ${mono.variable}`}>
      <body>
        {/* First focusable element on every page. Every page renders a
            `<main id="main">`, so the target always exists; a skip link pointing
            at nothing moves focus to the document root and the reader loses
            their place. */}
        <a className="skip-link" href="#main">
          Skip to main content
        </a>
        {children}
      </body>
    </html>
  );
}
