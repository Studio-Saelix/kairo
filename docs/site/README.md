# @orca/docs

This package contains the product documentation and public media intended to
ship alongside Orca's source code.

Open-source product documentation for [Orca](https://orca.dev), served at `/docs` (same URL shape as `https://orca.dev/docs`).

This package is a **self-contained Next.js app**. It is intentionally **not** a root monorepo workspace member, so installing Electron app dependencies does not pull Next/fumadocs.

## Local development

Use Node.js 24 and the pnpm version pinned in `package.json`. CI reads the
Node.js version from this package's `engines.node` field.

```bash
cd docs/site
pnpm install
pnpm dev
```

Open [http://localhost:3004/docs](http://localhost:3004/docs).

## Linting

Run `pnpm lint` inside this directory. The isolated Oxlint
configuration keeps the native equivalents of the previous Next.js, React,
React hooks and accessibility checks at their existing severities, including
alt text on Next.js `Image` components. Generated Next.js and MDX output is
excluded. Oxlint also reports its default correctness warnings.

The migration does not provide equivalents for React's deprecated-API check,
React Compiler configuration/gating diagnostics, or Next.js's relative
`location.assign` advisory. JSX variable-use bookkeeping is handled by Oxlint's
parser. Keep TypeScript and the production Next.js build in the validation
workflow; this is not a claim of complete ESLint rule parity.

## Production build

```bash
cd docs/site
pnpm install
pnpm build
pnpm start
```

`pnpm start` serves the production build on port 3004. Paths:

| Path                      | Purpose                                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `/`                       | Redirects to `/docs`                                                                                     |
| `/robots.txt`             | Blocks crawling on standalone `*.vercel.app` origins (`orca.dev/robots.txt` stays on the marketing zone) |
| `/docs`                   | Docs index                                                                                               |
| `/docs/...`               | Nested doc pages from `content/docs`                                                                     |
| `/docs/search-index.json` | Static index for the in-browser docs search                                                              |
| `/docs/og/...`            | Per-page Open Graph PNG image route (1200×630)                                                           |
| `/docs/sitemap.xml`       | XML sitemap with per-page `lastModified` timestamps                                                      |
| `/docs/llms.txt`          | Structured AI/LLM documentation index                                                                    |
| `/docs/<page>.md`         | Clean Markdown per page (`X-Robots-Tag: noindex, follow`); the docs home is `/docs/index.md`             |
| `/docs/raw/...`           | Backing route for the `.md` URLs                                                                         |

## Layout

- `content/docs/` — MDX pages + `meta.json` navigation
- `public/docs/` — docs-only media, logo, and favicon (GIFs, posters, screenshots)
- `src/app/docs/` — fumadocs routes, OG images
- `src/components/` — docs-scoped chrome (header/footer/search), not marketing site

## Media budget & large assets

To prevent binary bloat in the public `stablyai/orca` repository, `pnpm check:media` (enforced in `.github/workflows/docs.yml`) enforces:

- **No video or GIF binaries in `docs/site/public/`** (`.gif`, `.mp4`, `.mov`, `.webm`, etc.). Animated demo clips resolve via `src/lib/demoMedia.mjs` from `NEXT_PUBLIC_DOCS_MEDIA_BASE` (defaulting to Cloudflare R2 at `https://media.orca.dev/docs`).
- **250 KB max per static image** under `docs/site/public/` (prefer compressed WebP/AVIF screenshots) and **3 MB total budget** for `docs/site/public/`.
- **Reference integrity**: every `/docs/...` image referenced in `content/docs/**/*.mdx` must exist on disk, and `/whats-new/` or legacy `onorca.dev` site links are rejected.

## SEO checks & structured data

`pnpm check:seo` (also enforced in CI) verifies every MDX page has a unique `title`, a unique meta `description` (40–220 chars), and zero broken internal `/docs/...` links.

- Every page emits canonical `https://orca.dev/docs/...` URLs, `openGraph` / `twitter` metadata with per-page 1200×630 OG PNGs, `googleBot` large-preview directives, and JSON-LD structured data (`BreadcrumbList`, `TechArticle`, `SoftwareApplication` on `/docs`, and `FAQPage` on `/docs/troubleshooting`).
- `src/app/robots.ts` returns `Disallow: /` on the standalone `*.vercel.app` deployment so search engines never duplicate-index the preview/origin host, while `https://orca.dev/robots.txt` (marketing zone) keeps `https://orca.dev/docs/*` fully indexable.
- When cutting over `orca-marketing-website`, add `https://orca.dev/docs/sitemap.xml` to `orca-marketing-website/src/app/robots.ts` (or merge it in `sitemap.ts`) before deleting the old `content/docs/` directory.

## Updating content

Treat the documentation tree as a deliberate publication boundary. Before
importing source material, review the diff for internal references, credentials,
third-party media rights, and feature/version claims, then copy only approved
pages and assets. Keep the app shell and deployment configuration in this
repository so a docs-only pull request can be reviewed and built independently.

## Same-domain routing

The docs app is a separate Vercel project (the **docs zone**) and keeps the
public `/docs` URL namespace. The marketing site remains the default zone for
`orca.dev`; configure its Next/Vercel proxy with these `beforeFiles`
rewrites, replacing `DOCS_ORIGIN` with the docs project's production URL:

```js
return {
  beforeFiles: [
    {
      source: '/docs',
      destination: `${DOCS_ORIGIN}/docs`
    },
    {
      source: '/docs/:path*',
      destination: `${DOCS_ORIGIN}/docs/:path*`
    },
    {
      source: '/docs-static/:path*',
      destination: `${DOCS_ORIGIN}/docs-static/:path*`
    }
  ]
}
```

`/docs-static` is the docs zone's `assetPrefix`; it prevents `_next` asset
collisions with the marketing zone. Keep the rewrites in the default zone and
use ordinary `<a>` links when navigating between zones. Do not add
`basePath: '/docs'` to this app: its route tree and Fumadocs `baseUrl` already
include `/docs`, so doing so would publish `/docs/docs/...` URLs. If a future
deployment needs `basePath`, first move the route tree to an unprefixed
`src/app/[[...slug]]` shape and update every generated/link URL together.

## Deploy (Vercel)

Kairo does not deploy docs to an Orca-owned Vercel project. The docs workflow only
lints, typechecks, and builds the site. Do not add `VERCEL_TOKEN`, `VERCEL_ORG_ID`, or
`VERCEL_PROJECT_ID`; a Kairo-owned deployment target needs explicit authorization first.

Before redeploying an older tag, or cutting a stable release from an older
branch, check that it contains `public/docs/oauth/client-metadata.json`. Kairo signs in to some MCP servers with
that address as its identity. A deploy from a tag without the file removes it:
new sign-ins at those servers fail, and existing ones stop renewing until a
deploy brings it back.

## Versioning

`versioning.config.ts` keeps the current unversioned `/docs` URLs stable while
reserving `content/versions/<id>` for future snapshots. Versioned routes are not
live yet; when they are needed, add the corresponding loader/routes and a
version entry. The release workflow can then deploy them without a trigger
change.

## Isolation from the desktop app

- Own `package.json` + `pnpm-lock.yaml` under `docs/site/`
- Not listed in the root `pnpm-workspace.yaml`; its own `pnpm-workspace.yaml` makes it a separate workspace root and holds its pnpm settings, which pnpm 12 ignores under `--ignore-workspace`
- Engineering notes remain in repo-root `docs/` — do not confuse with this package
