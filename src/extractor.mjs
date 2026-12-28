/**
 * Zero-dependency B2B contact, social profile, company metadata, tech-stack,
 * buying-signal extractor and 0-100 Lead Quality Scorer.
 */

const COMMON_TWO_PART_TLDS = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk",
  "com.au", "net.au", "org.au",
  "co.jp", "ne.jp", "or.jp",
  "co.nz", "co.in", "com.br", "com.mx", "co.za", "com.sg", "com.cn", "com.hk",
]);

const JUNK_EMAIL_DOMAINS = new Set([
  "example.com", "example.org", "example.net", "example.edu",
  "domain.com", "email.com", "yourcompany.com", "yourdomain.com", "company.com",
  "test.com", "localhost", "sentry.io", "sentry-next.wixpress.com",
  "wixpress.com", "wix.com", "squarespace.com", "cloudflare.com",
  "w3.org", "schema.org", "googleapis.com", "googleusercontent.com",
]);

const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com",
  "live.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com", "qq.com", "163.com",
]);

const ASSET_EXT_RE = /\.(png|jpe?g|gif|svg|webp|bmp|ico|css|js|mjs|woff2?|ttf|eot|otf|pdf|mp4|webm|mov|zip|json|xml|map)$/i;
const NOREPLY_LOCAL_RE = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|bounce[s]?|unsubscribe|auto[-_.]?reply|notification[s]?)$/i;
const EMAIL_RE = /\b[a-zA-Z0-9][a-zA-Z0-9._%+-]{0,63}@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,15}\b/g;
const OBFUSCATED_EMAIL_RE = /\b([a-zA-Z0-9][a-zA-Z0-9._%+-]{0,63})\s*(?:\[\s*at\s*\]|\(\s*at\s*\)|\{\s*at\s*\}|\s+AT\s+)\s*([a-zA-Z0-9-]+(?:\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\}|\s+DOT\s+|\.)\s*[a-zA-Z0-9-]+)+)\b/gi;

const PHONE_RE = /(?<!\d)(?:\+\d{1,3}[\s.-]?\(\d{1,4}\)[\s.-]?\d{3,4}[\s.-]?\d{3,4}|\+\d{1,3}[\s.-]\d{2,4}[\s.-]\d{3,4}[\s.-]\d{3,4}|\+\d{1,3}[\s.-]\d{2,4}[\s.-]\d{4,8}|\(\d{2,4}\)[\s.-]?\d{3,4}[\s.-]?\d{3,4}|\d{3}[\s.-]\d{3}[\s.-]\d{4})(?!\d)/g;

const TECH_SIGNATURES = [
  { name: "HubSpot", category: "crm_marketing", pattern: /js\.hs-scripts\.com|js\.hsforms\.net|hs-analytics\.net|hbspt\.forms/i },
  { name: "Salesforce", category: "crm_marketing", pattern: /force\.com\/embeddedservice|salesforce\.com\/servlet|pardot\.com/i },
  { name: "Marketo", category: "crm_marketing", pattern: /munchkin\.marketo\.net|mktoForms2/i },
  { name: "Intercom", category: "support_chat", pattern: /widget\.intercom\.io|js\.intercomcdn\.com|window\.intercomSettings/i },
  { name: "Zendesk", category: "support_chat", pattern: /static\.zdassets\.com|ekr\.zdassets\.com|zE\('webWidget'/i },
  { name: "Crisp", category: "support_chat", pattern: /client\.crisp\.chat|window\.\$crisp/i },
  { name: "Drift", category: "support_chat", pattern: /js\.driftt\.com|drift\.load\(/i },
  { name: "Freshdesk", category: "support_chat", pattern: /wchat\.freshchat\.com|widget\.freshworks\.com/i },
  { name: "Stripe", category: "payments", pattern: /js\.stripe\.com|checkout\.stripe\.com/i },
  { name: "Paddle", category: "payments", pattern: /cdn\.paddle\.com|Paddle\.Setup/i },
  { name: "Shopify", category: "ecommerce", pattern: /cdn\.shopify\.com|Shopify\.theme/i },
  { name: "Segment", category: "analytics", pattern: /cdn\.segment\.com\/analytics\.js|analytics\.load\(/i },
  { name: "PostHog", category: "analytics", pattern: /posthog\.com\/static|us\.i\.posthog\.com|eu\.i\.posthog\.com|posthog\.init\(/i },
  { name: "GA4", category: "analytics", pattern: /googletagmanager\.com\/gtag\/js|gtag\(['"]config['"]/i },
  { name: "Google Tag Manager", category: "analytics", pattern: /googletagmanager\.com\/gtm\.js/i },
  { name: "Plausible", category: "analytics", pattern: /plausible\.io\/js\//i },
  { name: "Mixpanel", category: "analytics", pattern: /cdn\.mxpnl\.com|mixpanel\.init\(/i },
  { name: "Amplitude", category: "analytics", pattern: /cdn\.amplitude\.com|amplitude\.init\(/i },
  { name: "Hotjar", category: "analytics", pattern: /static\.hotjar\.com|hjid/i },
  { name: "Calendly", category: "scheduling", pattern: /assets\.calendly\.com|calendly\.com\/[a-z0-9_-]+/i },
  { name: "Chili Piper", category: "scheduling", pattern: /js\.chilipiper\.com|chilipiper\.com\/concierge/i },
  { name: "Cal.com", category: "scheduling", pattern: /app\.cal\.com\/embed|cal\.com\/[a-z0-9_-]+\/[a-z0-9_-]+/i },
  { name: "Cloudflare", category: "infra", pattern: /cdnjs\.cloudflare\.com|static\.cloudflareinsights\.com|__cf_email__/i },
  { name: "Sentry", category: "observability", pattern: /browser\.sentry-cdn\.com|ingest\.sentry\.io/i },
  { name: "Next.js", category: "framework", pattern: /\/_next\/static\/|__NEXT_DATA__/i },
  { name: "Webflow", category: "cms", pattern: /website-files\.com|data-wf-site|content="Webflow"/i },
  { name: "WordPress", category: "cms", pattern: /\/wp-content\/|\/wp-includes\/|name=["']generator["'][^>]*WordPress/i },
  { name: "Framer", category: "cms", pattern: /framerusercontent\.com|content="Framer/i },
];

const ORG_TYPES = new Set([
  "Organization",
  "Corporation",
  "LocalBusiness",
  "OnlineStore",
  "ProfessionalService",
  "SoftwareApplication",
  "MedicalBusiness",
  "FinancialService",
]);

export function decodeHtmlEntities(input) {
  return String(input ?? "")
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
    })
    .replace(/&#(\d{1,7});/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&copy;/gi, "©");
}

export function getRegistrableDomain(hostname) {
  const clean = String(hostname ?? "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/^www\./, "")
    .replace(/\.$/, "");
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = parts.slice(-2).join(".");
  if (COMMON_TWO_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

export function normalizeDomain(input) {
  let s = String(input ?? "").trim().toLowerCase();
  if (!s) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try {
      s = new URL(s).hostname;
    } catch {
      return "";
    }
  } else {
    s = s.split("/")[0].split("?")[0].split("#")[0];
  }
  return s.replace(/^www\./, "").replace(/\.$/, "").replace(/:\d+$/, "");
}

function stripNoiseForText(html) {
  return String(html ?? "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
}

function classifyEmailRole(localPart) {
  const l = localPart.toLowerCase();
  if (/(^|[._-])(founders?|co[-_]?founders?|ceos?|ctos?|coos?|cfos?|cmos?|cros?|president|owners?|partners?|execs?|leadership)([._-]|$)/.test(l)) {
    return "founders_exec";
  }
  if (/(^|[._-])(sales|bd|bizdev|partnership|partnerships|growth|revenue|enterprise|commercial|deals|demo|newbiz|accounts?)([._-]|$)/.test(l)) {
    return "sales";
  }
  if (/(^|[._-])(support|help|care|service|success|cs|customer|billing|helpdesk)([._-]|$)/.test(l)) {
    return "support";
  }
  if (/(^|[._-])(jobs?|careers?|hr|people|talent|recruiting|hiring)([._-]|$)/.test(l)) {
    return "recruiting";
  }
  if (/(^|[._-])(press|media|pr|comms|communications|marketing|ir|investors?)([._-]|$)/.test(l)) {
    return "press_pr";
  }
  return "general";
}

function isValidBusinessEmail(email) {
  const clean = email.toLowerCase().trim();
  if (!clean || clean.length > 120) return false;
  const atIdx = clean.indexOf("@");
  if (atIdx <= 0 || atIdx !== clean.lastIndexOf("@")) return false;
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  if (!local || !domain || !domain.includes(".")) return false;
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) return false;
  if (ASSET_EXT_RE.test(clean) || /@[23]x\./i.test(clean)) return false;
  if (NOREPLY_LOCAL_RE.test(local)) return false;
  if (JUNK_EMAIL_DOMAINS.has(domain)) return false;
  if (local.includes("sentry") || domain.endsWith(".wixpress.com")) return false;
  if (/^[0-9a-f]{24,}$/i.test(local)) return false;
  const tld = domain.split(".").pop();
  if (!tld || tld.length < 2 || tld.length > 15 || !/^[a-z]+$/.test(tld)) return false;
  return true;
}

function emailMatchesDomain(emailDomain, targetDomain) {
  const targetReg = getRegistrableDomain(targetDomain);
  if (!targetReg) return false;
  const ed = emailDomain.toLowerCase().replace(/^www\./, "");
  return ed === targetReg || ed.endsWith(`.${targetReg}`);
}

function scoreEmailConfidence(email, role, matchesDomain, source) {
  let score = 0.55;
  if (source === "mailto" || source === "json-ld") score += 0.2;
  else if (source === "text") score += 0.1;
  else if (source === "obfuscated") score += 0.05;

  if (matchesDomain) score += 0.2;
  else {
    const emailDom = email.split("@")[1];
    if (FREE_EMAIL_DOMAINS.has(emailDom)) score -= 0.15;
  }

  if (role === "sales" || role === "founders_exec") score += 0.05;
  return Number(Math.max(0.1, Math.min(1.0, score)).toFixed(2));
}

function extractHrefs(html) {
  const hrefs = [];
  const re = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    hrefs.push(decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? "").trim());
  }
  return hrefs;
}

function parseMetaTags(html) {
  const metas = {};
  const re = /<meta\b([^>]+)>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1];
    const nameMatch = /\b(?:name|property)\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const contentMatch = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    if (!nameMatch || !contentMatch) continue;
    const key = (nameMatch[1] ?? nameMatch[2]).toLowerCase().trim();
    const val = decodeHtmlEntities(contentMatch[1] ?? contentMatch[2]).trim();
    if (key && val && !metas[key]) metas[key] = val;
  }
  return metas;
}

function extractTitle(html) {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!m) return "";
  return decodeHtmlEntities(m[1].replace(/\s+/g, " ").trim());
}

function formatPostalAddress(addr) {
  if (!addr) return "";
  if (typeof addr === "string") return addr.trim();
  if (typeof addr !== "object") return "";
  const parts = [
    addr.streetAddress,
    addr.addressLocality,
    addr.addressRegion,
    addr.postalCode,
    typeof addr.addressCountry === "object" ? addr.addressCountry?.name : addr.addressCountry,
  ]
    .map((x) => (typeof x === "string" ? x.trim() : ""))
    .filter(Boolean);
  return parts.join(", ");
}

function extractJsonLdObjects(html) {
  const results = [];
  const re = /<script\b[^>]*type\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json')[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const body = m[1].trim();
    if (!body) continue;
    try {
      const parsed = JSON.parse(body);
      const stack = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (stack.length > 0) {
        const node = stack.shift();
        if (!node || typeof node !== "object") continue;
        if (Array.isArray(node["@graph"])) {
          stack.push(...node["@graph"]);
        }
        results.push(node);
      }
    } catch {
      // Ignore malformed JSON-LD blocks gracefully.
    }
  }
  return results;
}

function normalizePhone(raw) {
  const cleaned = String(raw ?? "").trim().replace(/^tel:/i, "").split("?")[0].trim();
  const hasPlus = cleaned.startsWith("+");
  const digits = cleaned.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  if (/^(\d)\1+$/.test(digits)) return null;
  if (digits === "1234567890" || digits === "0123456789" || digits === "123456789") return null;
  // Reject plain date-like matches such as 2026-12-28 or 20260101
  if (/^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(digits)) return null;
  return {
    value: cleaned,
    normalized: hasPlus ? `+${digits}` : digits,
  };
}

function normalizeSocialUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl.startsWith("//") ? `https:${rawUrl}` : rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "").replace(/^mobile\./, "");
  const pathname = u.pathname.replace(/\/+$/, "");
  if (!pathname || pathname === "/") return null;

  if (host === "linkedin.com" || host.endsWith(".linkedin.com")) {
    if (/^\/(sharearticle|sharing|feed|jobs|signup|login|authwall|pulse|posts)\b/i.test(pathname)) return null;
    if (/^\/(company|school)\/[^/]+/i.test(pathname)) {
      const seg = pathname.split("/").slice(0, 3).join("/");
      return { platform: "linkedinCompany", url: `https://www.linkedin.com${seg}` };
    }
    if (/^\/in\/[^/]+/i.test(pathname)) {
      const seg = pathname.split("/").slice(0, 3).join("/");
      return { platform: "linkedinPersonal", url: `https://www.linkedin.com${seg}` };
    }
    return null;
  }

  if (host === "twitter.com" || host === "x.com") {
    if (/^\/(intent|share|home|search|hashtag|i|login|signup|tos|privacy)\b/i.test(pathname)) return null;
    const handle = pathname.split("/")[1];
    if (!handle || !/^[A-Za-z0-9_]{1,30}$/.test(handle)) return null;
    return { platform: "twitter", url: `https://x.com/${handle}` };
  }

  if (host === "github.com") {
    if (/^\/(features|pricing|topics|explore|marketplace|about|login|signup|join|settings|orgs|sponsors)\b/i.test(pathname)) return null;
    const seg = pathname.split("/")[1];
    if (!seg || !/^[A-Za-z0-9-]{1,39}$/.test(seg)) return null;
    return { platform: "github", url: `https://github.com/${seg}` };
  }

  if (host === "youtube.com" || host === "m.youtube.com") {
    if (/^\/(watch|embed|results|feed|playlist|shorts)\b/i.test(pathname)) return null;
    if (/^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)/i.test(pathname)) {
      const parts = pathname.split("/");
      const keep = parts[1].startsWith("@") ? `/${parts[1]}` : `/${parts[1]}/${parts[2]}`;
      return { platform: "youtube", url: `https://www.youtube.com${keep}` };
    }
    return null;
  }

  if (host === "instagram.com") {
    if (/^\/(p|reel|reels|explore|accounts|share|stories|direct)\b/i.test(pathname)) return null;
    const handle = pathname.split("/")[1];
    if (!handle || !/^[A-Za-z0-9._]{1,30}$/.test(handle)) return null;
    return { platform: "instagram", url: `https://www.instagram.com/${handle}` };
  }

  if (host === "facebook.com" || host === "m.facebook.com" || host === "fb.com") {
    if (/^\/(sharer|share|dialog|plugins|tr|events|login|policies|privacy)\b/i.test(pathname)) return null;
    const handle = pathname.split("/")[1];
    if (!handle || !/^[A-Za-z0-9.]{1,50}$/.test(handle)) return null;
    return { platform: "facebook", url: `https://www.facebook.com/${handle}` };
  }

  if (host === "tiktok.com" || host === "m.tiktok.com") {
    if (/^\/(tag|music|explore|login|signup|video)\b/i.test(pathname)) return null;
    const m = /^\/(@[A-Za-z0-9._]{1,30})/.exec(pathname);
    if (!m) return null;
    return { platform: "tiktok", url: `https://www.tiktok.com/${m[1]}` };
  }

  return null;
}

function extractCopyright(text) {
  const m = /(?:©|\bcopyright\b)\s*(?:\d{4}(?:\s*[-–]\s*\d{4})?\s+)?([A-Z][A-Za-z0-9&.,' -]{2,60}(?:Inc\.?|LLC|Ltd\.?|GmbH|Corp\.?|Corporation|S\.A\.|B\.V\.|Pte\.?\s*Ltd\.?|PLC|AG)?)/i.exec(text);
  return m ? m[1].replace(/\s+/g, " ").trim().replace(/[.,;]+$/, "") : "";
}

function cleanCompanyNameFromTitle(title) {
  if (!title) return "";
  const parts = title.split(/\s*[|\-–—:]\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return "";
  // Prefer the shortest brand-like suffix/prefix when a tagline is present.
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (first.length <= 36 && !/^(home|welcome|contact|about|pricing|team)\b/i.test(first)) return first;
  if (last.length <= 36) return last;
  return first.slice(0, 50);
}

function computeGrade(score) {
  if (score >= 90) return "A+";
  if (score >= 80) return "A";
  if (score >= 65) return "B";
  if (score >= 50) return "C";
  if (score >= 30) return "D";
  return "F";
}

function extractDomainLinks(html, baseUrl) {
  const hrefs = extractHrefs(html);
  const scored = [];
  const seen = new Set();

  let baseOrigin = "";
  try {
    baseOrigin = new URL(baseUrl).origin;
  } catch {
    return [];
  }

  for (const href of hrefs) {
    if (!href || /^(mailto:|tel:|javascript:|data:|#)/i.test(href)) continue;
    let abs;
    try {
      abs = new URL(href, baseUrl);
    } catch {
      continue;
    }
    if (abs.origin !== baseOrigin) continue;
    abs.hash = "";
    abs.search = "";
    const p = abs.pathname.toLowerCase();
    if (ASSET_EXT_RE.test(p)) continue;

    let priority = 0;
    if (/\/(contact|contact-us|get-in-touch|reach-us)(\/|$)/.test(p)) priority = 100;
    else if (/\/(imprint|impressum|legal|company)(\/|$)/.test(p)) priority = 90;
    else if (/\/(about|about-us|team|leadership|founders)(\/|$)/.test(p)) priority = 85;
    else if (/\/(pricing|plans)(\/|$)/.test(p)) priority = 75;
    else if (/\/(careers|jobs|hiring)(\/|$)/.test(p)) priority = 70;
    else if (/\/(demo|book-a-demo|request-demo|sales)(\/|$)/.test(p)) priority = 80;
    else if (/\/(press|newsroom|media)(\/|$)/.test(p)) priority = 60;

    if (priority > 0 && !seen.has(abs.href)) {
      seen.add(abs.href);
      scored.push({ url: abs.href, priority });
    }
  }

  scored.sort((a, b) => b.priority - a.priority);
  return scored.map((s) => s.url);
}

export function discoverContactLinks(html, baseUrl) {
  return extractDomainLinks(html, baseUrl);
}

export function enrichCompanyFromPages(domain, pages, { includeTechStack = true, includeMarkdownSummary = true } = {}) {
  const normDomain = normalizeDomain(domain);
  const emailMap = new Map();
  const phoneMap = new Map();
  const socialSets = {
    linkedinCompany: new Set(),
    linkedinPersonal: new Set(),
    twitter: new Set(),
    github: new Set(),
    youtube: new Set(),
    instagram: new Set(),
    facebook: new Set(),
    tiktok: new Set(),
  };
  const techMap = new Map();
  const jsonLdTypes = new Set();
  const buyingSignals = {
    hasPricingPage: false,
    hasCareersPage: false,
    hasDemoBooking: false,
    hasContactPage: false,
    hasSecurityOrLegalPage: false,
    hasBlogOrDocs: false,
  };

  let bestName = "";
  let legalName = "";
  let description = "";
  let address = "";
  let copyright = "";
  let foundingDate = "";
  let employeeCount = "";
  let ogSiteName = "";
  let titleName = "";
  const pagesCrawled = [];

  const recordEmail = (raw, source) => {
    const clean = String(raw ?? "").toLowerCase().trim().replace(/^[<(\["']+|[>),.;:"'\]]+$/g, "");
    if (!isValidBusinessEmail(clean)) return;
    const [local, emailDom] = clean.split("@");
    const role = classifyEmailRole(local);
    const matchesDomain = emailMatchesDomain(emailDom, normDomain);
    const confidence = scoreEmailConfidence(clean, role, matchesDomain, source);
    const existing = emailMap.get(clean);
    if (!existing || confidence > existing.confidence) {
      emailMap.set(clean, { email: clean, role, matchesDomain, confidence, source });
    }
  };

  const recordPhone = (raw, source) => {
    const norm = normalizePhone(raw);
    if (!norm) return;
    if (!phoneMap.has(norm.normalized)) {
      phoneMap.set(norm.normalized, { value: norm.value, normalized: norm.normalized, source });
    }
  };

  const recordSocial = (rawUrl) => {
    const soc = normalizeSocialUrl(rawUrl);
    if (!soc) return;
    socialSets[soc.platform].add(soc.url);
  };

  for (const page of pages) {
    const url = String(page?.url ?? "");
    const html = String(page?.html ?? "");
    if (url) pagesCrawled.push(url);
    if (!html) continue;

    // Inspect URL path & page links for buying signals
    const lowerUrl = url.toLowerCase();
    if (/\/(pricing|plans)(\/|$)/.test(lowerUrl)) buyingSignals.hasPricingPage = true;
    if (/\/(careers|jobs|hiring)(\/|$)/.test(lowerUrl)) buyingSignals.hasCareersPage = true;
    if (/\/(demo|book-a-demo|request-demo)(\/|$)/.test(lowerUrl)) buyingSignals.hasDemoBooking = true;
    if (/\/(contact|contact-us|imprint)(\/|$)/.test(lowerUrl)) buyingSignals.hasContactPage = true;
    if (/\/(security|trust|legal|privacy|terms|imprint)(\/|$)/.test(lowerUrl)) buyingSignals.hasSecurityOrLegalPage = true;
    if (/\/(blog|docs|documentation|developers)(\/|$)/.test(lowerUrl)) buyingSignals.hasBlogOrDocs = true;

    const hrefs = extractHrefs(html);
    for (const href of hrefs) {
      if (/^mailto:/i.test(href)) {
        let addrPart = href.slice(7).split("?")[0];
        try {
          addrPart = decodeURIComponent(addrPart);
        } catch {
          // keep raw
        }
        for (const item of addrPart.split(/[,;]/)) recordEmail(item, "mailto");
      } else if (/^tel:/i.test(href)) {
        let telPart = href.slice(4);
        try {
          telPart = decodeURIComponent(telPart);
        } catch {
          // keep raw
        }
        recordPhone(telPart, "tel");
      } else {
        const lh = href.toLowerCase();
        if (/\/(pricing|plans)(\/|$|\?)/.test(lh)) buyingSignals.hasPricingPage = true;
        if (/\/(careers|jobs|join-us)(\/|$|\?)/.test(lh)) buyingSignals.hasCareersPage = true;
        if (/(calendly\.com|chilipiper\.com|cal\.com|\/book-a-demo|\/request-demo|\/demo(\/|$|\?))/.test(lh)) {
          buyingSignals.hasDemoBooking = true;
        }
        if (/\/(contact|contact-us|imprint|impressum)(\/|$|\?)/.test(lh)) buyingSignals.hasContactPage = true;
        if (/\/(security|trust|legal|privacy|imprint)(\/|$|\?)/.test(lh)) buyingSignals.hasSecurityOrLegalPage = true;
        if (/\/(blog|docs|documentation|developers)(\/|$|\?)/.test(lh)) buyingSignals.hasBlogOrDocs = true;
        if (/^https?:\/\//i.test(href) || href.startsWith("//")) recordSocial(href);
      }
    }

    // JSON-LD structured company metadata
    for (const obj of extractJsonLdObjects(html)) {
      const rawType = obj["@type"];
      const types = Array.isArray(rawType) ? rawType : rawType ? [rawType] : [];
      const isOrg = types.some((t) => ORG_TYPES.has(String(t)));
      if (!isOrg) continue;
      for (const t of types) jsonLdTypes.add(String(t));
      if (!bestName && typeof obj.name === "string" && obj.name.trim()) bestName = decodeHtmlEntities(obj.name.trim());
      if (!legalName && typeof obj.legalName === "string" && obj.legalName.trim()) {
        legalName = decodeHtmlEntities(obj.legalName.trim());
      }
      if (!description && typeof obj.description === "string" && obj.description.trim()) {
        description = decodeHtmlEntities(obj.description.trim()).slice(0, 320);
      }
      if (typeof obj.email === "string") recordEmail(obj.email.replace(/^mailto:/i, ""), "json-ld");
      if (typeof obj.telephone === "string") recordPhone(obj.telephone, "json-ld");
      if (!address && obj.address) address = formatPostalAddress(obj.address);
      if (!foundingDate && typeof obj.foundingDate === "string") foundingDate = obj.foundingDate.trim();
      if (!employeeCount && obj.numberOfEmployees) {
        employeeCount = typeof obj.numberOfEmployees === "object"
          ? String(obj.numberOfEmployees.value ?? "")
          : String(obj.numberOfEmployees);
      }
      if (Array.isArray(obj.sameAs)) {
        for (const link of obj.sameAs) if (typeof link === "string") recordSocial(link);
      } else if (typeof obj.sameAs === "string") {
        recordSocial(obj.sameAs);
      }
    }

    // Meta tags & title fallback
    const metas = parseMetaTags(html);
    if (!ogSiteName && metas["og:site_name"]) ogSiteName = metas["og:site_name"];
    if (!description && (metas["description"] || metas["og:description"])) {
      description = (metas["description"] || metas["og:description"]).slice(0, 320);
    }
    if (!titleName) {
      const candidate = cleanCompanyNameFromTitle(extractTitle(html));
      if (candidate) titleName = candidate;
    }

    // Visible text extraction (after entity decoding)
    const visibleText = decodeHtmlEntities(stripNoiseForText(html));
    let em;
    EMAIL_RE.lastIndex = 0;
    while ((em = EMAIL_RE.exec(visibleText)) !== null) {
      recordEmail(em[0], "text");
    }

    let obf;
    OBFUSCATED_EMAIL_RE.lastIndex = 0;
    while ((obf = OBFUSCATED_EMAIL_RE.exec(visibleText)) !== null) {
      const local = obf[1].trim();
      const domNormalized = obf[2]
        .replace(/\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\}|\s+DOT\s+)\s*/gi, ".")
        .replace(/\s*\.\s*/g, ".")
        .replace(/\s+/g, "");
      recordEmail(`${local}@${domNormalized}`, "obfuscated");
    }

    let ph;
    PHONE_RE.lastIndex = 0;
    while ((ph = PHONE_RE.exec(visibleText)) !== null) {
      recordPhone(ph[0], "text");
    }

    if (!copyright) {
      const cr = extractCopyright(visibleText);
      if (cr) copyright = cr;
    }

    if (includeTechStack) {
      for (const sig of TECH_SIGNATURES) {
        if (!techMap.has(sig.name) && sig.pattern.test(html)) {
          techMap.set(sig.name, { name: sig.name, category: sig.category });
        }
      }
      if (techMap.has("Calendly") || techMap.has("Chili Piper") || techMap.has("Cal.com")) {
        buyingSignals.hasDemoBooking = true;
      }
    }
  }

  const companyName = bestName || ogSiteName || titleName || copyright || normDomain;

  // Sort emails by domain match, role priority, confidence
  const roleRank = { sales: 0, founders_exec: 1, general: 2, press_pr: 3, support: 4, recruiting: 5 };
  const emails = Array.from(emailMap.values()).sort((a, b) => {
    if (a.matchesDomain !== b.matchesDomain) return a.matchesDomain ? -1 : 1;
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return (roleRank[a.role] ?? 9) - (roleRank[b.role] ?? 9);
  });
  const phones = Array.from(phoneMap.values());
  const socials = {
    linkedinCompany: Array.from(socialSets.linkedinCompany),
    linkedinPersonal: Array.from(socialSets.linkedinPersonal),
    twitter: Array.from(socialSets.twitter),
    github: Array.from(socialSets.github),
    youtube: Array.from(socialSets.youtube),
    instagram: Array.from(socialSets.instagram),
    facebook: Array.from(socialSets.facebook),
    tiktok: Array.from(socialSets.tiktok),
  };
  const techStack = Array.from(techMap.values());
  const socialsCount = Object.values(socials).reduce((sum, arr) => sum + arr.length, 0);

  // Lead Quality Score (0-100)
  let leadScore = 0;
  if (emails.length > 0) leadScore += 25;
  if (emails.some((e) => e.matchesDomain)) leadScore += 10;
  if (emails.some((e) => e.role === "sales" || e.role === "founders_exec")) leadScore += 5;
  if (phones.length > 0) leadScore += 12;
  if (socials.linkedinCompany.length > 0) leadScore += 12;
  const otherSocialPlatforms = Object.entries(socials).filter(([k, arr]) => k !== "linkedinCompany" && arr.length > 0).length;
  leadScore += Math.min(9, otherSocialPlatforms * 3);
  if (jsonLdTypes.size > 0) leadScore += 10;
  if (bestName || description || address) leadScore += 5;
  if (techStack.length >= 1) leadScore += 3;
  if (techStack.length >= 3) leadScore += 3;
  if (buyingSignals.hasPricingPage) leadScore += 2;
  if (buyingSignals.hasCareersPage) leadScore += 2;
  if (buyingSignals.hasDemoBooking) leadScore += 2;
  if (pagesCrawled.length >= 2) leadScore += 2;
  leadScore = Math.max(0, Math.min(100, leadScore));

  const hasUsefulSignal =
    emails.length > 0 ||
    phones.length > 0 ||
    socialsCount > 0 ||
    jsonLdTypes.size > 0 ||
    Boolean(address) ||
    techStack.length > 0;

  const primaryEmailObj = emails[0] || null;
  const primaryPhoneObj = phones[0] || null;

  const record = {
    domain: normDomain,
    status: hasUsefulSignal ? "ok" : "empty",
    companyName,
    leadScore,
    leadGrade: computeGrade(leadScore),
    primaryEmail: primaryEmailObj?.email ?? null,
    primaryEmailRole: primaryEmailObj?.role ?? null,
    primaryPhone: primaryPhoneObj?.normalized ?? null,
    linkedinCompanyUrl: socials.linkedinCompany[0] ?? null,
    twitterUrl: socials.twitter[0] ?? null,
    githubUrl: socials.github[0] ?? null,
    emailsCount: emails.length,
    phonesCount: phones.length,
    socialsCount,
    techStackCount: techStack.length,
    emails,
    phones,
    socials,
    company: {
      name: companyName,
      legalName: legalName || null,
      description: description || null,
      address: address || null,
      copyright: copyright || null,
      jsonLdTypes: Array.from(jsonLdTypes),
      foundingDate: foundingDate || null,
      employeeCount: employeeCount || null,
    },
    techStack,
    buyingSignals,
    pagesCrawled,
    summary: `${companyName} (${normDomain}) — Score ${leadScore}/100 (${computeGrade(leadScore)}) | ${emails.length} email(s), ${phones.length} phone(s), ${socialsCount} social(s), ${techStack.length} tech signal(s).`,
  };

  if (includeMarkdownSummary) {
    const lines = [
      `# ${companyName} (\`${normDomain}\`) — Lead Score **${leadScore}/100 (${record.leadGrade})**`,
      `- **Primary Email**: ${record.primaryEmail ? `\`${record.primaryEmail}\` (${record.primaryEmailRole})` : "none"} | **Phone**: ${record.primaryPhone ? `\`${record.primaryPhone}\`` : "none"}`,
      `- **LinkedIn**: ${record.linkedinCompanyUrl || "none"} | **Socials**: ${socialsCount} | **Pages Crawled**: ${pagesCrawled.length}`,
      `- **Tech Stack (${techStack.length})**: ${techStack.length ? techStack.map((t) => t.name).join(", ") : "none detected"}`,
      `- **Buying Signals**: pricing=${buyingSignals.hasPricingPage}, careers=${buyingSignals.hasCareersPage}, demo=${buyingSignals.hasDemoBooking}`,
    ];
    if (record.company.address) lines.push(`- **Address**: ${record.company.address}`);
    record.tokenOptimizedMarkdown = lines.join("\n");
  }

  return record;
}
