import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  assertSafeUrl,
  safeFetchPage,
  isPrivateOrReservedIp,
  SsrfError,
} from "../src/ssrf-guard.mjs";
import {
  decodeHtmlEntities,
  getRegistrableDomain,
  normalizeDomain,
  discoverContactLinks,
  enrichCompanyFromPages,
} from "../src/extractor.mjs";
import { buildCompanyTargets, crawlCompaniesConcurrently } from "../src/crawler.mjs";
import {
  runLeadExtractor,
  createApifyRestClient,
  CHARGE_EVENT_NAME,
} from "../src/main.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("1. SSRF guard blocks localhost, RFC 1918, CGNAT, link-local metadata, IPv6 ULA & mapped IPv4", async () => {
  const blocked = [
    "http://localhost/contact",
    "http://127.0.0.1:8080/about",
    "http://10.20.30.40/",
    "http://172.16.0.5/",
    "http://192.168.1.1/",
    "http://100.64.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "http://[fc00::1]/",
    "http://[fe80::1]/",
    "http://metadata.google.internal/",
    "file:///etc/passwd",
    "ftp://example.com/",
    "https://user:pass@example.com/",
  ];
  for (const url of blocked) {
    await assert.rejects(
      () => assertSafeUrl(url),
      (err) => err instanceof SsrfError,
      `Expected SSRF rejection for ${url}`,
    );
  }
  assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("::ffff:169.254.169.254"), true);
  assert.equal(isPrivateOrReservedIp("8.8.8.8"), false);
});

test("2. SSRF guard blocks DNS rebinding to private IP", async () => {
  await assert.rejects(
    () =>
      assertSafeUrl("https://evil-rebind.example/", {
        lookupImpl: async () => [{ address: "10.0.0.9" }],
      }),
    (err) => err.code === "SSRF_BLOCKED",
  );
});

test("3. safeFetchPage blocks redirect hops targeting private metadata IP", async () => {
  await assert.rejects(
    () =>
      safeFetchPage("https://public.example.com/", {
        skipDnsLookup: true,
        fetchImpl: async () =>
          new Response("", {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data/" },
          }),
      }),
    (err) => err.code === "SSRF_BLOCKED",
  );
});

test("4. safeFetchPage enforces maxBytes truncation cleanly and rejects too many redirects", async () => {
  const big = await safeFetchPage("https://public.example.com/", {
    skipDnsLookup: true,
    maxBytes: 100,
    fetchImpl: async () => new Response("A".repeat(400), { status: 200 }),
  });
  assert.equal(big.truncated, true);
  assert.equal(big.text.length, 100);

  await assert.rejects(
    () =>
      safeFetchPage("https://public.example.com/loop", {
        skipDnsLookup: true,
        maxRedirects: 2,
        fetchImpl: async () =>
          new Response("", { status: 301, headers: { location: "https://public.example.com/loop" } }),
      }),
    (err) => err.code === "TOO_MANY_REDIRECTS",
  );
});

test("5. Domain normalization and two-part TLD registrable domain matching", () => {
  assert.equal(normalizeDomain("https://www.Acme.co.uk/contact?a=1"), "acme.co.uk");
  assert.equal(normalizeDomain("WWW.ExampleHQ.com:443/team"), "examplehq.com");
  assert.equal(getRegistrableDomain("mail.acme.co.uk"), "acme.co.uk");
  assert.equal(getRegistrableDomain("eu.sales.acme.io"), "acme.io");
});

test("6. Decodes HTML entities and recovers obfuscated emails ([at]/[dot]/(at)/(dot)/entities)", () => {
  assert.equal(decodeHtmlEntities("sales&#64;acme&#x2e;io"), "sales@acme.io");
  const out = enrichCompanyFromPages("acme.io", [
    {
      url: "https://acme.io/contact",
      html: `<html><body>
        <p>Reach us at founder [at] acme [dot] io</p>
        <p>Also try bd(at)acme(dot)io or hello&#64;acme&#46;io</p>
        <p>Partners: partnerships {at} acme {dot} io</p>
      </body></html>`,
    },
  ]);
  const set = new Set(out.emails.map((e) => e.email));
  assert.ok(set.has("founder@acme.io"));
  assert.ok(set.has("bd@acme.io"));
  assert.ok(set.has("hello@acme.io"));
  assert.ok(set.has("partnerships@acme.io"));
  assert.equal(out.emails.find((e) => e.email === "founder@acme.io").role, "founders_exec");
  assert.equal(out.emails.find((e) => e.email === "bd@acme.io").role, "sales");
});

test("7. Filters static asset emails, @2x sprites, noreply, tracking & placeholder junk", () => {
  const out = enrichCompanyFromPages("clean.io", [
    {
      url: "https://clean.io/",
      html: `<html><body>
        <img src="hero@2x.png" alt="logo@3x.webp" />
        <p>icon.svg@domain.com test@example.com noreply@clean.io no-reply@clean.io</p>
        <p>donotreply@clean.io error@sentry.io abc@sentry-next.wixpress.com</p>
        <p>abcdef0123456789abcdef0123@clean.io</p>
        <a href="mailto:sales@clean.io?subject=Demo">Email Sales</a>
      </body></html>`,
    },
  ]);
  assert.deepEqual(out.emails.map((e) => e.email), ["sales@clean.io"]);
  assert.equal(out.emails[0].source, "mailto");
  assert.equal(out.emails[0].matchesDomain, true);
});

test("8. Classifies all email roles accurately and prioritizes domain-matched sales/exec emails", () => {
  const out = enrichCompanyFromPages("growthco.com", [
    {
      url: "https://growthco.com/about",
      html: `<html><body>
        <a href="mailto:help@gmail.com">Gmail</a>
        <a href="mailto:careers@growthco.com">Jobs</a>
        <a href="mailto:press@growthco.com">Press</a>
        <a href="mailto:support@growthco.com">Support</a>
        <a href="mailto:info@growthco.com">Info</a>
        <a href="mailto:ceo@growthco.com">CEO</a>
        <a href="mailto:enterprise.sales@growthco.com">Sales</a>
      </body></html>`,
    },
  ]);
  const roles = Object.fromEntries(out.emails.map((e) => [e.email, e.role]));
  assert.equal(roles["enterprise.sales@growthco.com"], "sales");
  assert.equal(roles["ceo@growthco.com"], "founders_exec");
  assert.equal(roles["support@growthco.com"], "support");
  assert.equal(roles["press@growthco.com"], "press_pr");
  assert.equal(roles["careers@growthco.com"], "recruiting");
  assert.equal(roles["info@growthco.com"], "general");
  assert.equal(roles["help@gmail.com"], "support");
  assert.equal(out.emails.find((e) => e.email === "help@gmail.com").matchesDomain, false);
  assert.equal(out.primaryEmail, "enterprise.sales@growthco.com");
});

test("9. Extracts & deduplicates tel: and international/US/EU phones while rejecting dates & dummy numbers", () => {
  const out = enrichCompanyFromPages("globalcorp.com", [
    {
      url: "https://globalcorp.com/contact",
      html: `<html><body>
        <a href="tel:+1%20(415)%20555-2671">US</a>
        <p>US duplicate: +1 (415) 555-2671</p>
        <p>UK: +44 20 7946 0958</p>
        <p>DE: +49 30 901820</p>
        <p>Dates: 2026-12-28 20250101 Dummy: 1234567890 00000000</p>
      </body></html>`,
    },
  ]);
  const norms = out.phones.map((p) => p.normalized);
  assert.ok(norms.includes("+14155552671"));
  assert.ok(norms.includes("+442079460958"));
  assert.ok(norms.includes("+4930901820"));
  assert.equal(norms.length, 3);
});

test("10. Extracts social profiles cleanly (LinkedIn company vs personal) and blocks share/intent URLs", () => {
  const out = enrichCompanyFromPages("socialco.io", [
    {
      url: "https://socialco.io/",
      html: `<html><body>
        <a href="https://linkedin.com/company/socialco/?trk=footer">LI Co</a>
        <a href="https://www.linkedin.com/in/jane-doe/">Jane</a>
        <a href="https://www.linkedin.com/shareArticle?mini=true">Share</a>
        <a href="https://twitter.com/intent/tweet?text=hi">Tweet</a>
        <a href="https://twitter.com/socialcohq">X</a>
        <a href="https://github.com/socialco">GH</a>
        <a href="https://github.com/pricing">GH Pricing</a>
        <a href="https://www.youtube.com/@socialco">YT</a>
        <a href="https://www.youtube.com/watch?v=abc">Watch</a>
        <a href="https://www.instagram.com/socialco/">IG</a>
        <a href="https://www.instagram.com/p/xyz/">Post</a>
        <a href="https://www.facebook.com/socialco">FB</a>
        <a href="https://www.facebook.com/sharer/sharer.php">FB Share</a>
        <a href="https://www.tiktok.com/@socialco">TT</a>
      </body></html>`,
    },
  ]);
  assert.deepEqual(out.socials.linkedinCompany, ["https://www.linkedin.com/company/socialco"]);
  assert.deepEqual(out.socials.linkedinPersonal, ["https://www.linkedin.com/in/jane-doe"]);
  assert.deepEqual(out.socials.twitter, ["https://x.com/socialcohq"]);
  assert.deepEqual(out.socials.github, ["https://github.com/socialco"]);
  assert.deepEqual(out.socials.youtube, ["https://www.youtube.com/@socialco"]);
  assert.deepEqual(out.socials.instagram, ["https://www.instagram.com/socialco"]);
  assert.deepEqual(out.socials.facebook, ["https://www.facebook.com/socialco"]);
  assert.deepEqual(out.socials.tiktok, ["https://www.tiktok.com/@socialco"]);
  assert.equal(out.socialsCount, 8);
});

test("11. Parses JSON-LD @graph Organization metadata, PostalAddress, sameAs, email & phone", () => {
  const out = enrichCompanyFromPages("struct.ai", [
    {
      url: "https://struct.ai/",
      html: `<html><head>
        <title>StructAI - Data Pipelines</title>
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@graph": [
            { "@type": "WebSite", "name": "Ignore WebSite" },
            {
              "@type": ["Organization", "Corporation"],
              "name": "StructAI Labs",
              "legalName": "StructAI Labs Inc.",
              "description": "Zero-latency ETL for AI teams.",
              "email": "mailto:hello@struct.ai",
              "telephone": "+1-650-555-0142",
              "foundingDate": "2024",
              "numberOfEmployees": { "@type": "QuantitativeValue", "value": 32 },
              "address": {
                "@type": "PostalAddress",
                "streetAddress": "100 Main St",
                "addressLocality": "Palo Alto",
                "addressRegion": "CA",
                "postalCode": "94301",
                "addressCountry": { "name": "United States" }
              },
              "sameAs": ["https://www.linkedin.com/company/structai"]
            }
          ]
        }
        </script>
      </head><body></body></html>`,
    },
  ]);
  assert.equal(out.companyName, "StructAI Labs");
  assert.equal(out.company.legalName, "StructAI Labs Inc.");
  assert.equal(out.company.foundingDate, "2024");
  assert.equal(out.company.employeeCount, "32");
  assert.equal(out.company.address, "100 Main St, Palo Alto, CA, 94301, United States");
  assert.equal(out.primaryEmail, "hello@struct.ai");
  assert.equal(out.primaryPhone, "+16505550142");
  assert.equal(out.linkedinCompanyUrl, "https://www.linkedin.com/company/structai");
});

test("12. Gracefully handles malformed JSON-LD and falls back to OpenGraph / title / copyright", () => {
  const out = enrichCompanyFromPages("fallback.dev", [
    {
      url: "https://fallback.dev/",
      html: `<html><head>
        <title>Fallback Cloud | Developer Tools</title>
        <meta property="og:site_name" content="FallbackCloud" />
        <meta name="description" content="Cloud dev tooling." />
        <script type="application/ld+json">{ broken json </script>
      </head><body><footer>© 2026 FallbackCloud LLC.</footer></body></html>`,
    },
  ]);
  assert.equal(out.companyName, "FallbackCloud");
  assert.equal(out.company.description, "Cloud dev tooling.");
  assert.equal(out.company.copyright, "FallbackCloud LLC");
});

test("13. Detects SaaS tech stack accurately without English prose false positives", () => {
  const out = enrichCompanyFromPages("stack.io", [
    {
      url: "https://stack.io/",
      html: `<html><head>
        <script src="https://js.hs-scripts.com/999.js"></script>
        <script src="https://widget.intercom.io/widget/xyz"></script>
        <script src="https://js.stripe.com/v3/"></script>
        <script src="https://us.i.posthog.com/static/array.js"></script>
        <script src="/_next/static/chunks/main.js"></script>
        <script src="https://assets.calendly.com/assets/external/widget.js"></script>
        <script src="https://cdnjs.cloudflare.com/ajax/libs/foo.js"></script>
      </head><body><p>Don't let your roadmap drift away with crisp ideas.</p></body></html>`,
    },
  ]);
  const names = new Set(out.techStack.map((t) => t.name));
  assert.ok(names.has("HubSpot"));
  assert.ok(names.has("Intercom"));
  assert.ok(names.has("Stripe"));
  assert.ok(names.has("PostHog"));
  assert.ok(names.has("Next.js"));
  assert.ok(names.has("Calendly"));
  assert.ok(names.has("Cloudflare"));
  assert.ok(!names.has("Drift"), "English word 'drift' must not trigger Drift");
  assert.ok(!names.has("Crisp"), "English word 'crisp' must not trigger Crisp");
  assert.equal(out.buyingSignals.hasDemoBooking, true);
});

test("14. includeTechStack=false disables tech stack detection cleanly", () => {
  const out = enrichCompanyFromPages(
    "notech.io",
    [{ url: "https://notech.io/", html: `<script src="https://js.stripe.com/v3/"></script>` }],
    { includeTechStack: false },
  );
  assert.equal(out.techStackCount, 0);
  assert.equal(out.status, "empty");
});

test("15. Lead quality score yields A+ for complete lead and F (0) for empty shell", () => {
  const rich = enrichCompanyFromPages("rich.io", [
    {
      url: "https://rich.io/",
      html: `<script type="application/ld+json">{"@type":"Organization","name":"RichCo","address":"1 Market St, SF"}</script>
        <script src="https://js.stripe.com/v3/"></script>
        <script src="https://js.hs-scripts.com/1.js"></script>
        <script src="https://widget.intercom.io/w.js"></script>
        <a href="/pricing">Pricing</a><a href="/careers">Careers</a><a href="/demo">Demo</a>
        <a href="https://linkedin.com/company/richco">LI</a>
        <a href="https://x.com/richco">X</a>
        <a href="https://github.com/richco">GH</a>
        <a href="https://youtube.com/@richco">YT</a>`,
    },
    {
      url: "https://rich.io/contact",
      html: `<a href="mailto:sales@rich.io">Sales</a><a href="tel:+14155550101">Call</a>`,
    },
  ]);
  assert.equal(rich.leadScore, 100);
  assert.equal(rich.leadGrade, "A+");
  assert.equal(rich.status, "ok");

  const empty = enrichCompanyFromPages("empty.io", [{ url: "https://empty.io/", html: "<html><body>Hi</body></html>" }]);
  assert.equal(empty.leadScore, 0);
  assert.equal(empty.leadGrade, "F");
  assert.equal(empty.status, "empty");
});

test("16. discoverContactLinks ranks same-origin contact/imprint/about/pricing links and ignores external", () => {
  const html = `<html><body>
    <a href="https://external.example/contact">External</a>
    <a href="/blog/hello">Blog</a>
    <a href="/pricing">Pricing</a>
    <a href="/about-us">About</a>
    <a href="/imprint">Imprint</a>
    <a href="/contact-us">Contact</a>
    <a href="/assets/contact.pdf">PDF</a>
    <a href="mailto:a@b.com">Mail</a>
  </body></html>`;
  const links = discoverContactLinks(html, "https://acme.io/");
  assert.deepEqual(links, [
    "https://acme.io/contact-us",
    "https://acme.io/imprint",
    "https://acme.io/about-us",
    "https://acme.io/pricing",
  ]);
});

test("17. buildCompanyTargets groups URLs and rawPages under normalized domain without duplicates", () => {
  const targets = buildCompanyTargets({
    domains: ["www.acme.io", "acme.io"],
    urls: ["https://acme.io/pricing"],
    rawPages: [{ url: "https://other.dev/contact", html: "<p>hi</p>" }],
  });
  assert.equal(targets.length, 2);
  const acme = targets.find((t) => t.domain === "acme.io");
  assert.equal(acme.seedUrls.length, 2);
  assert.equal(targets.find((t) => t.domain === "other.dev").rawPages.length, 1);
});

test("18. End-to-end multi-page discovery against a live local loopback HTTP server", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<html><head><title>LoopCo</title><script src="https://js.stripe.com/v3/"></script></head>
        <body><a href="/contact">Contact Us</a><a href="/about">About</a></body></html>`);
    } else if (req.url === "/contact") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<html><body><a href="mailto:sales@127.0.0.1">nope</a><p>founders [at] loopco [dot] dev</p><a href="tel:+14155550177">Phone</a></body></html>`);
    } else if (req.url === "/about") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<html><body><a href="https://linkedin.com/company/loopco">LI</a></body></html>`);
    } else {
      res.writeHead(404);
      res.end("Not Found");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const out = await runLeadExtractor(
      { domains: [`http://127.0.0.1:${port}/`], maxPagesPerDomain: 3 },
      { allowLoopbackForTest: true },
    );
    assert.equal(out.enrichedCount, 1);
    assert.equal(out.chargedCount, 1);
    const rec = out.results[0];
    assert.equal(rec.pagesCrawled.length, 3);
    assert.equal(rec.primaryEmail, "founders@loopco.dev");
    assert.equal(rec.primaryPhone, "+14155550177");
    assert.equal(rec.linkedinCompanyUrl, "https://www.linkedin.com/company/loopco");
    assert.equal(rec.techStackCount, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("19. Falls back to probing /contact & /about when homepage has zero contact links", async () => {
  const seen = [];
  const res = await crawlCompaniesConcurrently(
    buildCompanyTargets({ domains: ["https://minimal.example/"] }),
    {
      maxPagesPerDomain: 3,
      skipDnsLookup: true,
      fetchImpl: async (url) => {
        seen.push(url);
        if (url === "https://minimal.example/") return new Response("<html><body>Minimal</body></html>", { status: 200 });
        if (url === "https://minimal.example/contact") {
          return new Response(`<a href="mailto:hello@minimal.example">Hi</a>`, { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      },
    },
  );
  assert.ok(seen.includes("https://minimal.example/contact"));
  assert.equal(res[0].primaryEmail, "hello@minimal.example");
});

test("20. Honest PPE billing: charges only status=ok; never charges SSRF/HTTP errors/empty", async () => {
  const charges = [];
  const out = await runLeadExtractor(
    {
      domains: ["https://good.example/", "http://169.254.169.254/", "https://empty.example/", "https://down.example/"],
      followContactLinks: false,
    },
    {
      skipDnsLookup: true,
      fetchImpl: async (url) => {
        if (url.includes("good.example")) {
          return new Response(`<a href="mailto:sales@good.example">Sales</a>`, { status: 200 });
        }
        if (url.includes("empty.example")) {
          return new Response(`<html><body>Nothing here</body></html>`, { status: 200 });
        }
        return new Response("Err", { status: 503 });
      },
      charge: async (ev) => {
        charges.push(ev.eventName);
        return { eventChargeLimitReached: false };
      },
    },
  );
  assert.equal(out.results.length, 4);
  assert.equal(out.enrichedCount, 1);
  assert.equal(out.errorCount, 2);
  assert.deepEqual(charges, [CHARGE_EVENT_NAME]);
});

test("21. Respects eventChargeLimitReached and stops charging remaining companies cleanly", async () => {
  let count = 0;
  const out = await runLeadExtractor(
    {
      rawPages: [
        { domain: "one.io", url: "https://one.io/", html: `<a href="mailto:a@one.io">a</a>` },
        { domain: "two.io", url: "https://two.io/", html: `<a href="mailto:b@two.io">b</a>` },
        { domain: "three.io", url: "https://three.io/", html: `<a href="mailto:c@three.io">c</a>` },
      ],
    },
    {
      charge: async () => {
        count += 1;
        return { eventChargeLimitReached: count >= 2 };
      },
    },
  );
  assert.equal(out.chargedCount, 2);
  assert.equal(out.limitReached, true);
  assert.equal(out.results.length, 2);
});

test("22. Apify REST client supports APIFY_INPUT, Bearer auth, and idempotency-key on charge", async () => {
  const calls = [];
  const client = createApifyRestClient(
    {
      APIFY_API_BASE_URL: "https://api.apify.test",
      APIFY_TOKEN: "tok_test",
      APIFY_DEFAULT_KEY_VALUE_STORE_ID: "kvs1",
      APIFY_DEFAULT_DATASET_ID: "ds1",
      APIFY_ACTOR_RUN_ID: "run1",
      APIFY_INPUT: JSON.stringify({ domains: ["apify.com"] }),
    },
    async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ data: { eventChargeLimitReached: false, chargedCount: 1 } }), {
        status: 201,
      });
    },
  );
  assert.deepEqual(await client.getInput(), { domains: ["apify.com"] });
  await client.pushData({ domain: "apify.com", status: "ok" });
  await client.charge({ eventName: CHARGE_EVENT_NAME, count: 1 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok_test");
  assert.ok(calls[1].init.headers["idempotency-key"]);
});

test("23. All .actor manifests, mcp-manifest.json & package.json are valid with zero dependencies", () => {
  for (const rel of [
    ".actor/actor.json",
    ".actor/input_schema.json",
    ".actor/dataset_schema.json",
    ".actor/pay_per_event.json",
    "mcp-manifest.json",
    "package.json",
  ]) {
    JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.dependencies, undefined);
  const ppe = JSON.parse(fs.readFileSync(path.join(ROOT, ".actor/pay_per_event.json"), "utf8"));
  assert.equal(ppe[1]["company-enriched"].eventPriceUsd, 0.015);
  assert.equal(ppe[1]["company-enriched"].isPrimaryEvent, true);
});

test("24. Local CLI (--local) outputs valid CRM-ready JSON and exits 0", () => {
  const r = spawnSync("node", ["src/main.mjs", "--local"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.domain, "acmecloud.io");
  assert.equal(parsed.status, "ok");
  assert.equal(parsed.primaryEmail, "sales@acmecloud.io");
  assert.equal(parsed.emails.find((e) => e.email === "founders@acmecloud.io").role, "founders_exec");
  assert.equal(parsed.leadGrade, "A+");
});
