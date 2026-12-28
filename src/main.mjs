/**
 * Zero-dependency Apify Actor & MCP entrypoint for `apify-mcp-b2b-lead-contact-extractor`.
 *
 * Talks directly to Apify REST API v2 via native Node.js `fetch`:
 * - GET  /v2/key-value-stores/:id/records/INPUT
 * - POST /v2/datasets/:id/items
 * - POST /v2/actor-runs/:runId/charge (with mandatory `idempotency-key`)
 *
 * Honest Pay-Per-Event billing:
 * - Charges `company-enriched` ($0.015) ONCE per domain yielding >= 1 valid contact
 *   or structured company signal. Network, HTTP 4xx/5xx, SSRF, and empty pages are NEVER charged.
 */

import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import { buildCompanyTargets, crawlCompaniesConcurrently } from "./crawler.mjs";

export const CHARGE_EVENT_NAME = "company-enriched";

export const DEFAULT_LOCAL_INPUT = Object.freeze({
  rawPages: [
    {
      domain: "acmecloud.io",
      url: "https://acmecloud.io/",
      html: `<!doctype html>
<html lang="en">
<head>
  <title>AcmeCloud | Enterprise Billing Infrastructure</title>
  <meta name="description" content="Automated usage billing and revenue analytics for SaaS teams." />
  <meta property="og:site_name" content="AcmeCloud" />
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "Organization",
    "name": "AcmeCloud Inc.",
    "legalName": "AcmeCloud Technologies Inc.",
    "foundingDate": "2022",
    "numberOfEmployees": { "value": 48 },
    "address": {
      "@type": "PostalAddress",
      "streetAddress": "548 Market St",
      "addressLocality": "San Francisco",
      "addressRegion": "CA",
      "postalCode": "94104",
      "addressCountry": "US"
    },
    "sameAs": [
      "https://www.linkedin.com/company/acmecloud",
      "https://x.com/acmecloudhq",
      "https://github.com/acmecloud"
    ]
  }
  </script>
  <script src="https://js.stripe.com/v3/"></script>
  <script src="https://js.hs-scripts.com/123456.js"></script>
  <script src="https://widget.intercom.io/widget/abc"></script>
  <script src="https://www.googletagmanager.com/gtag/js?id=G-TEST1234"></script>
</head>
<body>
  <nav>
    <a href="/pricing">Pricing</a>
    <a href="/careers">Careers</a>
    <a href="/contact">Contact</a>
    <a href="https://calendly.com/acmecloud/demo">Book a demo</a>
  </nav>
  <footer>© 2026 AcmeCloud Inc.</footer>
</body>
</html>`,
    },
    {
      domain: "acmecloud.io",
      url: "https://acmecloud.io/contact",
      html: `<!doctype html>
<html lang="en">
<body>
  <h1>Contact AcmeCloud</h1>
  <p>Sales: <a href="mailto:sales@acmecloud.io">sales@acmecloud.io</a></p>
  <p>Executive: founders [at] acmecloud [dot] io</p>
  <p>Support: <a href="mailto:support@acmecloud.io">support@acmecloud.io</a></p>
  <p>Call us: <a href="tel:+1-415-555-0199">+1 (415) 555-0199</a></p>
  <a href="https://www.linkedin.com/shareArticle?url=https://acmecloud.io">Share</a>
</body>
</html>`,
    },
  ],
  includeTechStack: true,
  includeMarkdownSummary: true,
});

export function createApifyRestClient(env = process.env, fetchImpl = globalThis.fetch) {
  const apiBase = (env.APIFY_API_BASE_URL || "https://api.apify.com").replace(/\/+$/, "");
  const token = env.APIFY_TOKEN || "";
  const kvsId = env.APIFY_DEFAULT_KEY_VALUE_STORE_ID || "";
  const datasetId = env.APIFY_DEFAULT_DATASET_ID || "";
  const runId = env.APIFY_ACTOR_RUN_ID || env.ACTOR_RUN_ID || "";
  const isCloud = Boolean(token && datasetId);

  const authHeaders = () => ({
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  });

  return {
    isCloud,
    async getInput() {
      if (env.APIFY_INPUT) return JSON.parse(env.APIFY_INPUT);
      if (!isCloud || !kvsId) return null;
      const res = await fetchImpl(
        `${apiBase}/v2/key-value-stores/${encodeURIComponent(kvsId)}/records/INPUT`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Failed to fetch INPUT (HTTP ${res.status})`);
      return await res.json();
    },

    async pushData(item) {
      if (!isCloud) return;
      const items = Array.isArray(item) ? item : [item];
      if (items.length === 0) return;
      const res = await fetchImpl(
        `${apiBase}/v2/datasets/${encodeURIComponent(datasetId)}/items`,
        {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify(items),
        },
      );
      if (!res.ok) throw new Error(`Failed to push dataset items (HTTP ${res.status})`);
    },

    async charge({ eventName = CHARGE_EVENT_NAME, count = 1 }) {
      if (!isCloud || !runId) return { eventChargeLimitReached: false, chargedEventCount: 0 };
      const idempotencyKey = `${new Date().toISOString()}-${crypto.randomUUID()}`;
      const res = await fetchImpl(
        `${apiBase}/v2/actor-runs/${encodeURIComponent(runId)}/charge`,
        {
          method: "POST",
          headers: {
            ...authHeaders(),
            "idempotency-key": idempotencyKey,
          },
          body: JSON.stringify({ eventName, count }),
        },
      );
      if (!res.ok) throw new Error(`PPE charge failed (HTTP ${res.status})`);
      const payload = await res.json().catch(() => ({}));
      return {
        eventChargeLimitReached: Boolean(payload?.data?.eventChargeLimitReached),
        chargedEventCount: payload?.data?.chargedCount ?? count,
      };
    },
  };
}

export async function runLeadExtractor(rawInput, deps = {}) {
  const input = rawInput || {};
  const targets = buildCompanyTargets({
    domains: Array.isArray(input.domains) ? input.domains : [],
    urls: Array.isArray(input.urls) ? input.urls : [],
    rawPages: Array.isArray(input.rawPages) ? input.rawPages : [],
  });

  if (targets.length === 0) {
    throw new Error("Provide at least one target via 'domains', 'urls', or 'rawPages'.");
  }

  const pushData = deps.pushData || (async () => {});
  const charge = deps.charge || (async () => ({ eventChargeLimitReached: false }));
  const log = deps.log || console;

  const records = await crawlCompaniesConcurrently(targets, {
    maxPagesPerDomain: input.maxPagesPerDomain,
    followContactLinks: input.followContactLinks,
    includeTechStack: input.includeTechStack,
    includeMarkdownSummary: input.includeMarkdownSummary,
    concurrency: input.concurrency,
    timeoutMs: input.timeoutMs,
    maxResponseBytes: input.maxResponseBytes,
    fetchImpl: deps.fetchImpl,
    allowLoopbackForTest: deps.allowLoopbackForTest,
    skipDnsLookup: deps.skipDnsLookup,
    lookupImpl: deps.lookupImpl,
  });

  const results = [];
  let enrichedCount = 0;
  let errorCount = 0;
  let chargedCount = 0;
  let limitReached = false;

  for (const record of records) {
    await pushData(record);
    results.push(record);

    if (record.status === "ok") {
      enrichedCount += 1;
      const chargeRes = await charge({ eventName: CHARGE_EVENT_NAME, count: 1 });
      chargedCount += 1;
      if (chargeRes?.eventChargeLimitReached) {
        limitReached = true;
        log.info?.(`[b2b-lead-extractor] Charge limit reached after ${chargedCount} company(ies); stopping.`);
        break;
      }
    } else if (record.status === "error") {
      errorCount += 1;
      log.warn?.(`[b2b-lead-extractor] Failed ${record.domain} (${record.errorCode}): ${record.errorMessage}`);
    }
  }

  return { results, enrichedCount, errorCount, chargedCount, limitReached };
}

async function main() {
  const isLocal = process.argv.includes("--local");
  if (isLocal) {
    const rawArg = process.argv.find((a) => a.startsWith("--input="));
    const input = rawArg ? JSON.parse(rawArg.slice("--input=".length)) : DEFAULT_LOCAL_INPUT;
    const summary = await runLeadExtractor(input, {
      pushData: async (item) => console.log(JSON.stringify(item, null, 2)),
      charge: async ({ eventName, count }) => {
        console.error(`[local-ppe-sim] would charge ${eventName} x${count}`);
        return { eventChargeLimitReached: false };
      },
    });
    console.error(
      `[local] total=${summary.results.length} enriched=${summary.enrichedCount} errors=${summary.errorCount} charged=${summary.chargedCount}`,
    );
    if (summary.enrichedCount === 0 && summary.errorCount > 0) process.exitCode = 1;
    return;
  }

  const client = createApifyRestClient(process.env);
  const input = (await client.getInput()) || DEFAULT_LOCAL_INPUT;
  const summary = await runLeadExtractor(input, {
    pushData: (item) => client.pushData(item),
    charge: (ev) => client.charge(ev),
  });
  console.log(
    `[done] total=${summary.results.length} enriched=${summary.enrichedCount} errors=${summary.errorCount} charged=${summary.chargedCount} limitReached=${summary.limitReached}`,
  );
  if (summary.enrichedCount === 0 && summary.errorCount > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
