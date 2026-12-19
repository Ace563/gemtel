import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import type { WebExtractionMethod, WebSourceExtractorType } from '../src/types/index.ts';

export interface DiscoveredWebSource {
  canonicalUrl: string;
  domain: string;
  title: string;
  feedUrl?: string;
  wpCategoryId?: string;
  extractorType: WebSourceExtractorType;
}

export interface ExtractedWebArticleCandidate {
  title: string;
  url: string;
  publishedAt: string;
  contentText: string;
  contentHash: string;
  extractionMethod: WebExtractionMethod;
}

const USER_AGENT =
  'Mozilla/5.0 (compatible; MarketIntelBot/1.0; +https://fardaname.com)';

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6ToWords(ip: string): number[] | null {
  const clean = ip.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  // Convert trailing embedded IPv4 (e.g., ::ffff:127.0.0.1) into 2 hex words
  const lastColon = clean.lastIndexOf(':');
  let normalized = clean;
  if (lastColon !== -1 && clean.slice(lastColon + 1).includes('.')) {
    const ipv4Part = clean.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octets = ipv4Part.split('.').map(Number);
    const w1 = ((octets[0] << 8) | octets[1]).toString(16);
    const w2 = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${clean.slice(0, lastColon + 1)}${w1}:${w2}`;
  }

  const parts = normalized.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':').filter(Boolean) : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':').filter(Boolean) : [];
  const missing = 8 - (head.length + tail.length);
  if ((parts.length === 1 && missing !== 0) || (parts.length === 2 && missing < 0)) return null;

  const groups = [...head, ...Array(Math.max(0, missing)).fill('0'), ...tail];
  if (groups.length !== 8) return null;
  const words = groups.map((g) => parseInt(g, 16));
  if (words.some((w) => !Number.isInteger(w) || w < 0 || w > 0xffff)) return null;
  return words;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (net.isIPv4(clean)) {
    return isPrivateOrReservedIpv4(clean);
  }
  if (net.isIPv6(clean)) {
    const words = expandIpv6ToWords(clean);
    if (!words) return true;
    const isZeroPrefix = words.slice(0, 6).every((w) => w === 0);
    // :: (unspecified) or ::1 (loopback)
    if (isZeroPrefix && words[6] === 0 && (words[7] === 0 || words[7] === 1)) return true;
    // IPv4-mapped ::ffff:a.b.c.d or hex ::ffff:w6:w7, or IPv4-compatible ::a.b.c.d
    if (words.slice(0, 5).every((w) => w === 0) && (words[5] === 0xffff || words[5] === 0)) {
      const mappedIpv4 = `${(words[6] >> 8) & 0xff}.${words[6] & 0xff}.${(words[7] >> 8) & 0xff}.${words[7] & 0xff}`;
      return isPrivateOrReservedIpv4(mappedIpv4);
    }
    // NAT64 well-known prefix 64:ff9b::/96 -> embedded IPv4 in last 32 bits
    if (words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0) {
      const nat64Ipv4 = `${(words[6] >> 8) & 0xff}.${words[6] & 0xff}.${(words[7] >> 8) & 0xff}.${words[7] & 0xff}`;
      return isPrivateOrReservedIpv4(nat64Ipv4);
    }
    // Unique local fc00::/7, link-local fe80::/10, deprecated site-local fec0::/10, multicast ff00::/8
    if ((words[0] & 0xfe00) === 0xfc00) return true;
    if ((words[0] & 0xffc0) === 0xfe80) return true;
    if ((words[0] & 0xffc0) === 0xfec0) return true;
    if ((words[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

export async function assertSafePublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('آدرس اینترنتی واردشده معتبر نیست.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('فقط آدرس‌های http و https پشتیبانی می‌شوند.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('آدرس‌های دارای نام کاربری یا رمز عبور مجاز نیستند.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('دسترسی به آدرس‌های شبکه داخلی یا محلی مجاز نیست.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('آدرس IP خصوصی یا رزروشده مسدود شد.');
    }
    return parsed;
  }

  const resolved = await dns.lookup(host, { all: true });
  if (!resolved || resolved.length === 0) {
    throw new Error('دامنه واردشده قابل شناسایی نیست.');
  }
  for (const rec of resolved) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('آدرس شبکه مقصد به فضای خصوصی اشاره دارد و مسدود شد.');
    }
  }

  return parsed;
}

export async function fetchPublicText(
  rawUrl: string,
  options: { accept?: string; maxBytes?: number; timeoutMs?: number } = {}
): Promise<{ text: string; finalUrl: string; contentType: string }> {
  const maxBytes = options.maxBytes ?? 1_500_000;
  const timeoutMs = options.timeoutMs ?? 15000;
  let currentUrl = rawUrl.trim();

  for (let hop = 0; hop <= 3; hop++) {
    const safeUrl = await assertSafePublicHttpUrl(currentUrl);
    const res = await fetch(safeUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': USER_AGENT,
        Accept: options.accept || 'text/html,application/xhtml+xml,application/xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'fa-IR,fa;q=0.9,en;q=0.8',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`تغییر مسیر نامعتبر از سایت (${res.status}).`);
      }
      currentUrl = new URL(location, safeUrl).toString();
      continue;
    }

    if (!res.ok) {
      throw new Error(`سایت کد خطای ${res.status} برگرداند.`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (!res.body) {
      const text = await res.text();
      return {
        text: text.slice(0, maxBytes),
        finalUrl: safeUrl.toString(),
        contentType,
      };
    }

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        const remaining = maxBytes - totalBytes;
        if (remaining <= 0) {
          await reader.cancel().catch(() => undefined);
          break;
        }
        if (value.byteLength >= remaining) {
          chunks.push(value.subarray(0, remaining));
          totalBytes += remaining;
          await reader.cancel().catch(() => undefined);
          break;
        }
        chunks.push(value);
        totalBytes += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }

    return {
      text: Buffer.concat(chunks, totalBytes).toString('utf-8'),
      finalUrl: safeUrl.toString(),
      contentType,
    };
  }

  throw new Error('تعداد تغییر مسیرهای آدرس بیش از حد مجاز بود.');
}

export function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&nbsp;': ' ',
    '&zwnj;': '\u200c',
    '&laquo;': '«',
    '&raquo;': '»',
    '&ndash;': '–',
    '&mdash;': '—',
    '&hellip;': '...',
  };

  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp|zwnj|laquo|raquo|ndash|mdash|hellip);/g, (m) => named[m] ?? m);
}

export function stripHtmlToCleanText(html: string, maxLen = 19000): string {
  if (!html) return '';
  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<form[\s\S]*?<\/form>/gi, ' ')
    .replace(/<\/(p|div|h1|h2|h3|h4|h5|h6|li|tr|blockquote|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  text = decodeHtmlEntities(text)
    .replace(/[\u202A-\u202E\u2066-\u2069\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t\r]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();

  if (text.length > maxLen) {
    text = text.slice(0, maxLen).trim();
  }
  return text;
}

export function computeWebContentHash(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

export function computeWebArticleDocId(canonicalUrl: string): string {
  const digest = crypto.createHash('sha256').update(canonicalUrl.trim()).digest('hex').slice(0, 24);
  return `web_${digest}`;
}

export function computeWebSourceDocId(canonicalUrl: string): string {
  const digest = crypto.createHash('sha256').update(canonicalUrl.trim().toLowerCase()).digest('hex').slice(0, 20);
  return `wsrc_${digest}`;
}

function normalizeIsoDate(raw?: string | null): string {
  if (!raw) return new Date().toISOString();
  const trimmed = raw.trim();
  // WP date_gmt sometimes lacks trailing Z
  const isoCandidate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(trimmed) ? `${trimmed}Z` : trimmed;
  const ms = Date.parse(isoCandidate);
  if (!Number.isFinite(ms)) return new Date().toISOString();
  return new Date(ms).toISOString();
}

function extractMainHtmlContainer(html: string): string {
  const withoutChrome = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<header[\s\S]*?<\/header>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ');

  const articleMatch = withoutChrome.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  if (articleMatch && articleMatch[1].length > 300) {
    return articleMatch[1];
  }
  const mainMatch = withoutChrome.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  if (mainMatch && mainMatch[1].length > 300) {
    return mainMatch[1];
  }
  const bodyMatch = withoutChrome.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  return bodyMatch ? bodyMatch[1] : withoutChrome;
}

function parseJsonLdArticle(html: string): { title?: string; publishedAt?: string; body?: string } | null {
  const scripts = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of scripts) {
    try {
      const parsed = JSON.parse(m[1].trim());
      const queue = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const node of queue) {
        if (!node || typeof node !== 'object') continue;
        const typeVal = Array.isArray(node['@type']) ? node['@type'].join(',') : String(node['@type'] || '');
        if (/Article|BlogPosting|NewsArticle|AnalysisNewsArticle/i.test(typeVal)) {
          return {
            title: typeof node.headline === 'string' ? decodeHtmlEntities(node.headline) : undefined,
            publishedAt: typeof node.datePublished === 'string' ? node.datePublished : undefined,
            body: typeof node.articleBody === 'string' ? node.articleBody : undefined,
          };
        }
      }
    } catch {
      // Ignore invalid JSON-LD blocks
    }
  }
  return null;
}

function extractTagAttr(tagHtml: string, attrName: string): string | undefined {
  const re = new RegExp(`${attrName}\\s*=\\s*["']([^"']+)["']`, 'i');
  const m = tagHtml.match(re);
  return m ? decodeHtmlEntities(m[1].trim()) : undefined;
}

export async function discoverWebSource(rawUrl: string): Promise<DiscoveredWebSource> {
  const safeInitial = await assertSafePublicHttpUrl(rawUrl);
  const { text: html, finalUrl, contentType } = await fetchPublicText(safeInitial.toString());
  const finalParsed = new URL(finalUrl);
  const domain = finalParsed.hostname.replace(/^www\./, '').toLowerCase();

  if (contentType.includes('xml') || contentType.includes('rss') || contentType.includes('atom')) {
    const feedTitle = stripHtmlToCleanText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '', 180) || domain;
    return {
      canonicalUrl: finalUrl,
      domain,
      title: feedTitle,
      feedUrl: finalUrl,
      extractorType: 'rss',
    };
  }

  const rawTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
  const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] || '';
  const pageTitle = stripHtmlToCleanText(ogTitle || rawTitle, 180) || domain;

  let feedUrl: string | undefined;
  let wpCategoryId: string | undefined;

  const altLinks = [...html.matchAll(/<link[^>]+rel=["'][^"']*alternate[^"']*["'][^>]*>/gi)];
  for (const m of altLinks) {
    const tag = m[0];
    const typeAttr = (extractTagAttr(tag, 'type') || '').toLowerCase();
    const hrefAttr = extractTagAttr(tag, 'href');
    if (!hrefAttr) continue;

    let absHref: string;
    try {
      absHref = new URL(hrefAttr, finalUrl).toString();
    } catch {
      continue;
    }

    if (!feedUrl && (typeAttr.includes('rss') || typeAttr.includes('atom'))) {
      if (!absHref.includes('/comments/feed')) {
        feedUrl = absHref;
      }
    }
    if (!wpCategoryId && typeAttr.includes('json')) {
      const catMatch = absHref.match(/\/wp-json\/wp\/v2\/categories\/(\d+)/i);
      if (catMatch) {
        wpCategoryId = catMatch[1];
      }
    }
  }

  // Fallback RSS probe on common WordPress category feeds
  if (!feedUrl && (html.includes('/wp-content/') || html.includes('wp-json'))) {
    const candidateFeed = new URL(finalParsed.pathname.replace(/\/?$/, '/feed/'), finalParsed.origin).toString();
    try {
      const probe = await fetchPublicText(candidateFeed, {
        accept: 'application/rss+xml, application/xml, text/xml',
        maxBytes: 200_000,
        timeoutMs: 8000,
      });
      if (probe.text.includes('<rss') || probe.text.includes('<feed') || probe.text.includes('<item>')) {
        feedUrl = probe.finalUrl;
      }
    } catch {
      // Ignore probe failure
    }
  }

  const extractorType: WebSourceExtractorType = wpCategoryId
    ? 'wp_json'
    : feedUrl
      ? 'rss'
      : 'html_auto';

  return {
    canonicalUrl: finalUrl,
    domain,
    title: pageTitle,
    feedUrl,
    wpCategoryId,
    extractorType,
  };
}

export async function extractSingleWebArticleUrl(
  rawUrl: string,
  methodOverride: WebExtractionMethod = 'manual_url'
): Promise<ExtractedWebArticleCandidate & { domain: string }> {
  const { text: html, finalUrl } = await fetchPublicText(rawUrl);
  const parsed = new URL(finalUrl);
  const domain = parsed.hostname.replace(/^www\./, '').toLowerCase();

  const jsonLd = parseJsonLdArticle(html);
  const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
  const h1Title = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  const headTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];

  const title =
    stripHtmlToCleanText(jsonLd?.title || ogTitle || h1Title || headTitle || 'مقاله تحلیلی', 320) ||
    'مقاله تحلیلی';

  const metaPublished =
    html.match(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<meta[^>]+name=["']pubdate["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<time[^>]+datetime=["']([^"']+)["']/i)?.[1];

  const publishedAt = normalizeIsoDate(jsonLd?.publishedAt || metaPublished);

  const mainHtml = extractMainHtmlContainer(html);
  const bodyFromDom = stripHtmlToCleanText(mainHtml, 19000);
  const bodyFromJsonLd = jsonLd?.body ? stripHtmlToCleanText(jsonLd.body, 19000) : '';
  const contentText = bodyFromDom.length >= bodyFromJsonLd.length ? bodyFromDom : bodyFromJsonLd;

  if (contentText.length < 40) {
    throw new Error('متن تحلیلی کافی در این صفحه یافت نشد.');
  }

  return {
    domain,
    title,
    url: finalUrl,
    publishedAt,
    contentText,
    contentHash: computeWebContentHash(contentText),
    extractionMethod: methodOverride,
  };
}

async function fetchFromWpJson(
  sourceUrl: string,
  wpCategoryId?: string,
  limit = 10
): Promise<ExtractedWebArticleCandidate[]> {
  const base = new URL(sourceUrl);
  const apiUrl = new URL('/wp-json/wp/v2/posts', base.origin);
  apiUrl.searchParams.set('per_page', String(limit));
  if (wpCategoryId) {
    apiUrl.searchParams.set('categories', wpCategoryId);
  }

  const { text } = await fetchPublicText(apiUrl.toString(), {
    accept: 'application/json',
    maxBytes: 2_000_000,
  });

  const posts = JSON.parse(text);
  if (!Array.isArray(posts)) return [];

  const results: ExtractedWebArticleCandidate[] = [];
  for (const post of posts.slice(0, limit)) {
    const rawLink = String(post?.link || '').trim();
    let safeLink = '';
    try {
      const u = new URL(rawLink, base.origin);
      if (u.protocol === 'http:' || u.protocol === 'https:') safeLink = u.toString();
    } catch {
      safeLink = '';
    }
    const title = stripHtmlToCleanText(String(post?.title?.rendered || ''), 320);
    const rawHtml = String(post?.content?.rendered || post?.excerpt?.rendered || '');
    const contentText = stripHtmlToCleanText(rawHtml, 19000);
    if (!safeLink || !title || contentText.length < 40) continue;

    results.push({
      title,
      url: safeLink,
      publishedAt: normalizeIsoDate(post?.date_gmt || post?.date),
      contentText,
      contentHash: computeWebContentHash(contentText),
      extractionMethod: 'wp_json',
    });
  }
  return results;
}

async function fetchFromRssFeed(feedUrl: string, limit = 10): Promise<ExtractedWebArticleCandidate[]> {
  const { text: xml } = await fetchPublicText(feedUrl, {
    accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml',
    maxBytes: 2_000_000,
  });

  const items = [...xml.matchAll(/<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi)].slice(0, limit);
  const results: ExtractedWebArticleCandidate[] = [];

  for (const m of items) {
    const block = m[1];
    const titleRaw = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
    const linkAttr = block.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1];
    const linkTag = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1];
    const rawLink = decodeHtmlEntities((linkAttr || linkTag || '').trim());
    let link = '';
    try {
      const parsedLink = new URL(rawLink, feedUrl);
      if (parsedLink.protocol === 'http:' || parsedLink.protocol === 'https:') {
        link = parsedLink.toString();
      }
    } catch {
      link = '';
    }
    const pubRaw =
      block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] ||
      block.match(/<published[^>]*>([\s\S]*?)<\/published>/i)?.[1] ||
      block.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i)?.[1] ||
      '';

    const contentEncoded = block.match(/<content:encoded[^>]*>([\s\S]*?)<\/content:encoded>/i)?.[1] || '';
    const contentAtom = block.match(/<content[^>]*>([\s\S]*?)<\/content>/i)?.[1] || '';
    const description = block.match(/<(?:description|summary)[^>]*>([\s\S]*?)<\/(?:description|summary)>/i)?.[1] || '';

    const title = stripHtmlToCleanText(titleRaw, 320);
    let contentText = stripHtmlToCleanText(contentEncoded || contentAtom || description, 19000);

    if (link && contentText.length < 350) {
      try {
        const full = await extractSingleWebArticleUrl(link, 'rss');
        if (full.contentText.length > contentText.length) {
          contentText = full.contentText;
        }
      } catch {
        // Keep feed text if full article fetch fails
      }
    }

    if (!link || !title || contentText.length < 40) continue;

    results.push({
      title,
      url: link,
      publishedAt: normalizeIsoDate(decodeHtmlEntities(pubRaw)),
      contentText,
      contentHash: computeWebContentHash(contentText),
      extractionMethod: 'rss',
    });
  }

  return results;
}

async function fetchFromHtmlListing(sourceUrl: string, limit = 6): Promise<ExtractedWebArticleCandidate[]> {
  const { text: html, finalUrl } = await fetchPublicText(sourceUrl);
  const base = new URL(finalUrl);
  const baseHost = base.hostname.replace(/^www\./, '').toLowerCase();

  // Focus on main/article region first to avoid nav/footer clutter
  const scopedHtml =
    html.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1] ||
    html.replace(/<header[\s\S]*?<\/header>/gi, ' ').replace(/<footer[\s\S]*?<\/footer>/gi, ' ');

  const linkMatches = [...scopedHtml.matchAll(/<a[^>]+href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
  const candidateUrls: string[] = [];
  const seen = new Set<string>();
  const skipPattern = /\/(tag|category|author|about|contact|login|register|wp-admin|feed|search)\b/i;

  for (const m of linkMatches) {
    const href = decodeHtmlEntities(m[1].trim());
    const anchorText = stripHtmlToCleanText(m[2], 200);
    if (!href || anchorText.length < 15) continue;

    let abs: URL;
    try {
      abs = new URL(href, base);
    } catch {
      continue;
    }
    if (abs.protocol !== 'http:' && abs.protocol !== 'https:') continue;
    const host = abs.hostname.replace(/^www\./, '').toLowerCase();
    if (host !== baseHost) continue;
    if (abs.pathname === base.pathname || abs.pathname === '/' || skipPattern.test(abs.pathname)) continue;

    const cleanUrl = abs.toString();
    if (!seen.has(cleanUrl)) {
      seen.add(cleanUrl);
      candidateUrls.push(cleanUrl);
    }
    if (candidateUrls.length >= limit) break;
  }

  const results: ExtractedWebArticleCandidate[] = [];
  for (const articleUrl of candidateUrls) {
    try {
      const extracted = await extractSingleWebArticleUrl(articleUrl, 'html');
      results.push({
        title: extracted.title,
        url: extracted.url,
        publishedAt: extracted.publishedAt,
        contentText: extracted.contentText,
        contentHash: extracted.contentHash,
        extractionMethod: 'html',
      });
    } catch {
      // Skip non-article pages cleanly
    }
  }
  return results;
}

export async function fetchArticlesFromWebSource(params: {
  url: string;
  extractorType: WebSourceExtractorType;
  feedUrl?: string;
  wpCategoryId?: string;
  limit?: number;
}): Promise<{
  articles: ExtractedWebArticleCandidate[];
  resolvedExtractorType: WebSourceExtractorType;
  resolvedFeedUrl?: string;
  resolvedWpCategoryId?: string;
}> {
  const limit = params.limit ?? 10;
  let feedUrl = params.feedUrl;
  let wpCategoryId = params.wpCategoryId;
  let extractorType = params.extractorType;

  // Try preferred strategy with automatic fallback
  if (extractorType === 'wp_json') {
    try {
      const wpArticles = await fetchFromWpJson(params.url, wpCategoryId, limit);
      if (wpArticles.length > 0) {
        return {
          articles: wpArticles,
          resolvedExtractorType: 'wp_json',
          resolvedFeedUrl: feedUrl,
          resolvedWpCategoryId: wpCategoryId,
        };
      }
    } catch {
      // Fall through to RSS or HTML
    }
  }

  if (feedUrl) {
    try {
      const rssArticles = await fetchFromRssFeed(feedUrl, limit);
      if (rssArticles.length > 0) {
        return {
          articles: rssArticles,
          resolvedExtractorType: 'rss',
          resolvedFeedUrl: feedUrl,
          resolvedWpCategoryId: wpCategoryId,
        };
      }
    } catch {
      // Fall through to re-discover or HTML
    }
  }

  // Re-discover once if needed
  try {
    const discovered = await discoverWebSource(params.url);
    feedUrl = discovered.feedUrl || feedUrl;
    wpCategoryId = discovered.wpCategoryId || wpCategoryId;
    extractorType = discovered.extractorType;

    if (extractorType === 'wp_json') {
      const wpArticles = await fetchFromWpJson(params.url, wpCategoryId, limit);
      if (wpArticles.length > 0) {
        return {
          articles: wpArticles,
          resolvedExtractorType: 'wp_json',
          resolvedFeedUrl: feedUrl,
          resolvedWpCategoryId: wpCategoryId,
        };
      }
    }
    if (feedUrl) {
      const rssArticles = await fetchFromRssFeed(feedUrl, limit);
      if (rssArticles.length > 0) {
        return {
          articles: rssArticles,
          resolvedExtractorType: 'rss',
          resolvedFeedUrl: feedUrl,
          resolvedWpCategoryId: wpCategoryId,
        };
      }
    }
  } catch {
    // Proceed to HTML fallback
  }

  const htmlArticles = await fetchFromHtmlListing(params.url, Math.min(limit, 6));
  return {
    articles: htmlArticles,
    resolvedExtractorType: 'html_auto',
    resolvedFeedUrl: feedUrl,
    resolvedWpCategoryId: wpCategoryId,
  };
}
