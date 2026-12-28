/**
 * Multi-page same-origin B2B contact crawler with bounded concurrency,
 * automatic discovery of /contact, /about, /team, /imprint, /legal, /careers, /pricing,
 * and strict SSRF validation on every request and redirect hop.
 */

import { safeFetchPage, DEFAULT_FETCH_TIMEOUT_MS, DEFAULT_MAX_RESPONSE_BYTES } from "./ssrf-guard.mjs";
import { discoverContactLinks, enrichCompanyFromPages, normalizeDomain } from "./extractor.mjs";

const FALLBACK_CONTACT_PATHS = ["/contact", "/contact-us", "/about", "/team", "/pricing", "/imprint"];

export function buildCompanyTargets({ domains = [], urls = [], rawPages = [] } = {}) {
  const byDomain = new Map();

  const ensure = (dom) => {
    if (!byDomain.has(dom)) {
      byDomain.set(dom, { domain: dom, seedUrls: [], rawPages: [] });
    }
    return byDomain.get(dom);
  };

  for (const raw of rawPages) {
    if (!raw || typeof raw !== "object") continue;
    const rawUrl = String(raw.url ?? "").trim();
    const dom = normalizeDomain(raw.domain || rawUrl);
    if (!dom) continue;
    const entry = ensure(dom);
    entry.rawPages.push({
      url: rawUrl || `https://${dom}/`,
      html: String(raw.html ?? raw.body ?? ""),
    });
  }

  const addSeedUrl = (entry, seedUrl) => {
    let key = seedUrl.toLowerCase();
    try {
      const u = new URL(seedUrl);
      const host = u.hostname.toLowerCase().replace(/^www\./, "");
      const pathNorm = u.pathname.replace(/\/+$/, "") || "/";
      key = `${u.protocol}//${host}${u.port ? `:${u.port}` : ""}${pathNorm}${u.search}`;
    } catch {
      // keep raw key
    }
    if (!entry.seedKeys) entry.seedKeys = new Set();
    if (!entry.seedKeys.has(key)) {
      entry.seedKeys.add(key);
      entry.seedUrls.push(seedUrl);
    }
  };

  for (const raw of domains) {
    const s = String(raw ?? "").trim();
    if (!s) continue;
    // Preserve explicit scheme/port for test loopback URLs while normalizing host key.
    let seedUrl = s;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(seedUrl)) seedUrl = `https://${seedUrl}`;
    const dom = normalizeDomain(seedUrl);
    if (!dom) continue;
    const entry = ensure(dom);
    addSeedUrl(entry, seedUrl);
  }

  for (const raw of urls) {
    const s = String(raw ?? "").trim();
    if (!s) continue;
    let seedUrl = s;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(seedUrl)) seedUrl = `https://${seedUrl}`;
    const dom = normalizeDomain(seedUrl);
    if (!dom) continue;
    const entry = ensure(dom);
    addSeedUrl(entry, seedUrl);
  }

  return Array.from(byDomain.values()).map(({ domain, seedUrls, rawPages }) => ({
    domain,
    seedUrls,
    rawPages,
  }));
}

async function crawlSingleCompany(target, opts) {
  // Offline fixture mode: enrich directly without network calls.
  if (target.rawPages.length > 0 && target.seedUrls.length === 0) {
    return enrichCompanyFromPages(target.domain, target.rawPages, {
      includeTechStack: opts.includeTechStack,
      includeMarkdownSummary: opts.includeMarkdownSummary,
    });
  }

  const visited = new Set();
  const queue = [...target.seedUrls];
  const fetchedPages = [...target.rawPages];
  const pageErrors = [];
  let discoveredAdded = false;

  while (queue.length > 0 && fetchedPages.length < opts.maxPagesPerDomain) {
    const nextUrl = queue.shift();
    if (!nextUrl) continue;
    let canonKey = nextUrl;
    try {
      const u = new URL(nextUrl);
      u.hash = "";
      canonKey = u.href;
    } catch {
      // let safeFetchPage emit INVALID_URL error
    }
    if (visited.has(canonKey)) continue;
    visited.add(canonKey);

    try {
      const res = await safeFetchPage(nextUrl, {
        fetchImpl: opts.fetchImpl,
        timeoutMs: opts.timeoutMs,
        maxBytes: opts.maxResponseBytes,
        allowLoopbackForTest: opts.allowLoopbackForTest,
        skipDnsLookup: opts.skipDnsLookup,
        lookupImpl: opts.lookupImpl,
      });

      if (!res.ok) {
        pageErrors.push({ url: nextUrl, errorCode: "HTTP_ERROR", errorMessage: `HTTP ${res.status}` });
        continue;
      }

      visited.add(res.url);
      fetchedPages.push({ url: res.url, html: res.text });

      if (opts.followContactLinks && !discoveredAdded && fetchedPages.length < opts.maxPagesPerDomain) {
        discoveredAdded = true;
        const discovered = discoverContactLinks(res.text, res.url);
        for (const link of discovered) {
          if (!visited.has(link) && !queue.includes(link)) queue.push(link);
        }
        // Append common high-value fallback paths if homepage had few links.
        if (discovered.length < 2) {
          for (const p of FALLBACK_CONTACT_PATHS) {
            const candidate = `${res.origin}${p}`;
            if (!visited.has(candidate) && !queue.includes(candidate)) queue.push(candidate);
          }
        }
      }
    } catch (err) {
      pageErrors.push({
        url: nextUrl,
        errorCode: err?.code || "FETCH_ERROR",
        errorMessage: err?.message || String(err),
      });
    }
  }

  if (fetchedPages.length === 0) {
    const primaryErr = pageErrors[0] || { errorCode: "FETCH_ERROR", errorMessage: "No pages fetched" };
    return {
      domain: target.domain,
      status: "error",
      errorCode: primaryErr.errorCode,
      errorMessage: primaryErr.errorMessage,
      companyName: target.domain,
      leadScore: 0,
      leadGrade: "F",
      primaryEmail: null,
      primaryEmailRole: null,
      primaryPhone: null,
      linkedinCompanyUrl: null,
      twitterUrl: null,
      githubUrl: null,
      emailsCount: 0,
      phonesCount: 0,
      socialsCount: 0,
      techStackCount: 0,
      pagesCrawled: [],
      pageErrors,
      summary: `${target.domain} failed (${primaryErr.errorCode}): ${primaryErr.errorMessage}`,
    };
  }

  const enriched = enrichCompanyFromPages(target.domain, fetchedPages, {
    includeTechStack: opts.includeTechStack,
    includeMarkdownSummary: opts.includeMarkdownSummary,
  });
  if (pageErrors.length > 0) enriched.pageErrors = pageErrors;
  return enriched;
}

export async function crawlCompaniesConcurrently(targets, rawOpts = {}) {
  const opts = {
    maxPagesPerDomain: Math.max(1, Math.min(10, Number(rawOpts.maxPagesPerDomain) || 4)),
    followContactLinks: rawOpts.followContactLinks !== false,
    includeTechStack: rawOpts.includeTechStack !== false,
    includeMarkdownSummary: rawOpts.includeMarkdownSummary !== false,
    concurrency: Math.max(1, Math.min(10, Number(rawOpts.concurrency) || 4)),
    timeoutMs: Math.max(1000, Math.min(25_000, Number(rawOpts.timeoutMs) || DEFAULT_FETCH_TIMEOUT_MS)),
    maxResponseBytes: Math.max(16_384, Math.min(5_000_000, Number(rawOpts.maxResponseBytes) || DEFAULT_MAX_RESPONSE_BYTES)),
    fetchImpl: rawOpts.fetchImpl,
    allowLoopbackForTest: rawOpts.allowLoopbackForTest,
    skipDnsLookup: rawOpts.skipDnsLookup,
    lookupImpl: rawOpts.lookupImpl,
  };

  const results = new Array(targets.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= targets.length) break;
      results[idx] = await crawlSingleCompany(targets[idx], opts);
    }
  }

  const workerCount = Math.min(opts.concurrency, targets.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
