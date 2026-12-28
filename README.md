# MCP B2B Lead Contact & Tech-Stack Enrichment Extractor

**Zero-browser · Zero-dependency · CRM/Clay/Apollo-ready · Pay-Per-Event (`$0.015`/company)**

Enrich any list of public B2B company domains or URLs in milliseconds—without paying bloated headless-browser compute costs. This Apify Store Actor & MCP tool automatically discovers high-value same-origin contact pages (`/contact`, `/contact-us`, `/about`, `/team`, `/imprint`, `/legal`, `/careers`, `/pricing`), extracts and deduplicates verified business contact data, detects 25+ SaaS tech stack and buying-intent signals, and scores every lead from **0 to 100**.

---

## Why Teams & AI Sales Agents Use This Actor

- **Role-classified, deobfuscated business emails**: Recovers `mailto:`, JSON-LD, HTML-entity (`&#64;`/`&#46;`), and obfuscated (`sales [at] acme [dot] io`) addresses, filters static assets / `noreply` / placeholder junk, tags `matchesDomain` + confidence, and classifies roles (`sales`, `founders_exec`, `support`, `press_pr`, `recruiting`, `general`).
- **Clean phone & social extraction**: Normalizes `tel:` and international/US/EU phones (skipping dates & dummy numbers), separates LinkedIn **company** vs **personal** profiles, and extracts X/Twitter, GitHub, YouTube, Instagram, Facebook, and TikTok while blocking share/intent URLs.
- **Company metadata, tech stack & buying signals**: Parses JSON-LD (`Organization` / `LocalBusiness` / `Corporation` including `@graph`), OpenGraph, copyright entities, and PostalAddress; detects **28** SaaS/infra technologies (HubSpot, Salesforce, Intercom, Zendesk, Crisp, Drift, Stripe, Paddle, Shopify, Segment, PostHog, GA4, Calendly, Next.js, Webflow, Cloudflare, etc.) plus `hasPricingPage`, `hasCareersPage`, and `hasDemoBooking`.
- **Hardened SSRF protection**: Pure Node.js 20/22 ESM with zero runtime npm dependencies. Blocks RFC 1918, loopback, link-local / cloud metadata (`169.254.169.254`), DNS rebinding, non-HTTP(S) schemes, embedded credentials, and unsafe redirect hops.
- **Honest Pay-Per-Event billing**: You pay **only** when a company is fetched and enriched with at least one valid contact or structured signal.

## Transparent Pricing (Pay-Per-Event)

| Event Name | Price (USD) | Charged When |
| --- | ---: | --- |
| `actor-start` | `$0.001` | Once per Actor run |
| `company-enriched` | `$0.015` | Once per company returning >= 1 valid email, phone, social profile, JSON-LD org, address, or tech signal. **Never charged** on SSRF blocks, HTTP 4xx/5xx, timeouts, or empty pages. |

## Input Example

```json
{
  "domains": ["apify.com", "stripe.com"],
  "maxPagesPerDomain": 4,
  "followContactLinks": true,
  "includeTechStack": true,
  "concurrency": 4,
  "timeoutMs": 10000,
  "includeMarkdownSummary": true
}
```

For zero-network testing or pre-fetched HTML pipelines, pass `rawPages`:

```json
{
  "rawPages": [
    {
      "domain": "acmecloud.io",
      "url": "https://acmecloud.io/contact",
      "html": "<html><body><a href='mailto:sales@acmecloud.io'>Sales</a></body></html>"
    }
  ]
}
```

## Output Example (CRM / Clay / Apollo Ready)

```json
{
  "domain": "acmecloud.io",
  "status": "ok",
  "companyName": "AcmeCloud Inc.",
  "leadScore": 99,
  "leadGrade": "A+",
  "primaryEmail": "sales@acmecloud.io",
  "primaryEmailRole": "sales",
  "primaryPhone": "+14155550199",
  "linkedinCompanyUrl": "https://www.linkedin.com/company/acmecloud",
  "twitterUrl": "https://x.com/acmecloudhq",
  "githubUrl": "https://github.com/acmecloud",
  "emailsCount": 3,
  "phonesCount": 1,
  "socialsCount": 3,
  "techStackCount": 5,
  "emails": [
    { "email": "sales@acmecloud.io", "role": "sales", "matchesDomain": true, "confidence": 1, "source": "mailto" }
  ],
  "techStack": [
    { "name": "Stripe", "category": "payments" },
    { "name": "HubSpot", "category": "crm_marketing" }
  ],
  "buyingSignals": {
    "hasPricingPage": true,
    "hasCareersPage": true,
    "hasDemoBooking": true,
    "hasContactPage": true,
    "hasSecurityOrLegalPage": false,
    "hasBlogOrDocs": false
  },
  "summary": "AcmeCloud Inc. (acmecloud.io) — Score 99/100 (A+) | 3 email(s), 1 phone(s), 3 social(s), 5 tech signal(s)."
}
```

## MCP Setup (Claude Desktop / Cursor)

```json
{
  "mcpServers": {
    "b2b-lead-extractor": {
      "url": "https://mcp.apify.com/?actors=AideaFuture/apify-mcp-b2b-lead-contact-extractor"
    }
  }
}
```

## Local Development & Verification

```bash
npm run check
npm test
npm run local
```

## License

MIT © 2026 AideaFuture
