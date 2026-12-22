# Threads Lead Finder: Coming Soon + Privacy Policy

Next.js (App Router) site for **Threads Lead Finder**. The home page is a
"Coming soon." landing page with a Three.js ribbon, and `/policy` holds the
public Privacy Policy described in
`Threads_Lead_Finder_Privacy_Policy_Page_PRD_v1.0.md`.

## Routes

| Route | Description |
| --- | --- |
| `/` | Coming soon landing page with an animated Three.js scene |
| `/policy` | Privacy Policy page, public and statically prerendered |
| `/privacy-policy`, `/privacy` | 308 redirect to `/policy` |
| `/robots.txt`, `/sitemap.xml`, `/icon.svg` | Generated metadata routes |
| anything else | Styled 404 page (`noindex`) |

All routes are prerendered at build time and return HTTP 200 without login.

## Stack

- Next.js 16 (App Router, Turbopack), React 19, TypeScript
- Three.js, dynamically imported in a client component with custom additive
  shaders (no post-processing pass)
- CSS Modules with shared tokens in `app/globals.css`; no Tailwind or UI kit
- Self-hosted fonts: Space Grotesk Variable (display), Geist (body), Geist Mono
  (labels). No runtime requests to Google Fonts or any CDN.

## Getting started

Requires Node.js 20.9 or newer and npm.

```bash
npm install
npm run dev        # http://localhost:3000
npm run build      # production build
npm start          # serve the production build
npm run lint       # ESLint
npm run typecheck  # tsc --noEmit
```

### Environment

| Variable | Default | Used for |
| --- | --- | --- |
| `NEXT_PUBLIC_SITE_URL` | `https://threadsleadfinder.com` | `metadataBase`, canonical URLs, Open Graph URLs, JSON-LD, `robots.txt`, `sitemap.xml` |

Set it to the final production origin before running `npm run build` (the value
is inlined into the prerendered output). Trailing slashes are stripped.

## Project layout

```text
app/
  layout.tsx              Root metadata, fonts, global CSS
  page.tsx                Landing page (Coming soon)
  landing.module.css      Landing theme and entrance animations
  policy/page.tsx         Privacy Policy content and metadata
  policy/policy.module.css Policy theme, TOC, provider and retention layouts
  not-found.tsx           Custom 404 (styles live in globals.css under .nf-)
  robots.ts, sitemap.ts   Metadata routes
  globals.css             Design tokens, resets, focus, selection, 404 styles
  icon.svg                Favicon
components/
  ThreadField.tsx         Three.js scene (ribbon, motes, glow, pointer parallax)
  ThreadField.module.css  Canvas host and fade-in
  BrandMark.tsx           Three-stroke brand mark
lib/
  site.ts                 Site URL, contact email, dates, version, mailto helper
  policy.ts               Policy table of contents (ids must match section ids)
next.config.ts            Redirects and security headers
```

## Editing the policy

- Contact email, dates, and version live in `lib/site.ts`. Date labels and
  `<time dateTime>` values must be updated together; the JSON-LD block in
  `app/policy/page.tsx` reads the same constants.
- Section copy lives in `app/policy/page.tsx`. Each section needs an `id` that
  matches an entry in `lib/policy.ts` and an `aria-labelledby` pointing at its
  heading.
- Provider links currently point to the Meta Privacy Policy, Meta Platform
  Terms, and the Groq Privacy Policy.

## Motion and accessibility

- The landing page respects `prefers-reduced-motion`: the canvas draws a single
  static frame and entrance animations are disabled.
- The scene pauses while the tab is hidden, resizes with a `ResizeObserver`, and
  falls back gracefully (no canvas left in the DOM) if WebGL or Three.js is
  unavailable.
- The policy page has a skip link, a sticky desktop table of contents, a
  collapsible mobile table of contents, visible focus styles, and print styles.
- Neither page sets cookies, loads analytics, or runs third-party scripts.

## Pre-publication checklist

The policy copy was drafted from the PRD. Before publishing, verify every
statement against the real product and update the copy where it differs:

- [ ] **Contact email.** `alfikriwork@gmail.com` is owned, monitored, and able
      to receive mail. Update `CONTACT_EMAIL` in `lib/site.ts` if it changes.
- [ ] **Operator identity.** Section 10 currently names "the Threads Lead Finder
      team"; replace with the real legal entity or operator name if required.
- [ ] **Hosting and database providers.** Sections 03 and 04 currently say
      "Cloud hosting provider" and "Managed PostgreSQL provider". Name the
      actual providers, regions, and transfer safeguards, or keep them generic
      only if that is accurate.
- [ ] **AI provider.** Confirm the Groq model/endpoint, what text is sent, and
      Groq's current retention and training terms. The policy says Groq may
      retain or use submitted text under its own terms.
- [ ] **Token storage.** Confirm how Threads access tokens are stored and
      protected, and that the security wording in Section 04 matches reality.
- [ ] **Retention periods.** Confirm the stated periods: raw public posts up to
      90 days, leads and workspace data kept while connected, verified deletion
      from active systems within 30 days, server logs up to 30 days, backups on
      a rolling cycle of up to 35 days. Do not claim periods the product does
      not implement.
- [ ] **Deletion and access workflow.** Make sure requests sent to the contact
      address can actually be verified and fulfilled within the stated
      timeframes, including backup expiry.
- [ ] **No sale or advertising.** Confirm the product does not sell data, run
      ads, or use data for behavioral advertising.
- [ ] **No cookies or analytics.** Confirm no analytics, pixels, or cookies are
      added to this site or the product's web surface.
- [ ] **Age policy.** The policy says the service is for adults 18 and over;
      confirm this matches the intended audience and signup controls.
- [ ] **International transfers.** Confirm the stated safeguards (for example
      standard contractual clauses) match the providers' agreements.
- [ ] **Production domain.** Set `NEXT_PUBLIC_SITE_URL` to the live origin and
      rebuild so canonical, Open Graph, `robots.txt`, and `sitemap.xml` use it.
- [ ] **Meta App Review.** Use `https://<your-domain>/policy` as the privacy
      policy URL and confirm it loads over HTTPS without login, geographic
      blocking, or robots restrictions.
- [ ] **Version and dates.** Update `POLICY_EFFECTIVE_DATE`,
      `POLICY_LAST_UPDATED`, their display labels, and `POLICY_VERSION` whenever
      the policy changes materially.
- [ ] **Legal review.** Have the final policy reviewed against the laws that
      apply to the operator and users.

## Deployment notes

- Any Node.js host that supports Next.js can serve the app, or deploy to
  Vercel. The build output is fully static apart from the Next.js runtime.
- Redirects, trailing-slash normalization (`/policy/` to `/policy`), and
  security headers (`X-Content-Type-Options`, `X-Frame-Options`,
  `Referrer-Policy`, `Permissions-Policy`) are configured in `next.config.ts`.
  `X-Powered-By` is disabled.
- If a different host or CDN is used, make sure it preserves those headers and
  serves the site over HTTPS.
