export interface EnrichedPropertyMatch {
  id: string;
  title: string;
  address: string;
  neighborhood: string;
  price: number;
  priceFormatted: string;
  beds: number;
  baths: number;
  sqft: string;
  status: string;
  highlightTag: string;
  showingSlots: string[];
  images: string[];
  video: string;
  matchScore: number;
  reason: string;
}

export function isHttpUrl(raw: unknown): boolean {
  const s = String(raw ?? '').trim();
  return /^https?:\/\/\S+$/i.test(s);
}

export function parsePriceNumber(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const text = String(raw || '')
    .toLowerCase()
    .replace(/,/g, '')
    .trim();
  if (!text) return 0;

  const crMatch = text.match(/([\d.]+)\s*(cr|crore)/i);
  if (crMatch) return Math.round(parseFloat(crMatch[1]) * 10_000_000);

  const lacMatch = text.match(/([\d.]+)\s*(l|lac|lakh)/i);
  if (lacMatch) return Math.round(parseFloat(lacMatch[1]) * 100_000);

  const mMatch = text.match(/([\d.]+)\s*m\b/i);
  if (mMatch) return Math.round(parseFloat(mMatch[1]) * 1_000_000);

  const kMatch = text.match(/([\d.]+)\s*k\b/i);
  if (kMatch) return Math.round(parseFloat(kMatch[1]) * 1_000);

  const digits = text.match(/[\d.]+/);
  return digits ? Math.round(parseFloat(digits[0])) : 0;
}

export function normalizeInventoryItem(p: any): Omit<EnrichedPropertyMatch, 'matchScore' | 'reason'> {
  const propPrice = parsePriceNumber(p?.price ?? p?.priceFormatted);
  const priceFormatted =
    String(p?.priceFormatted || '').trim() ||
    (propPrice > 0 ? `$${propPrice.toLocaleString()}` : 'Price on request');

  const rawImages: unknown[] = [
    ...(Array.isArray(p?.images) ? p.images : []),
    p?.image,
  ];
  const images = Array.from(
    new Set(
      rawImages
        .map((u) => String(u ?? '').trim())
        .filter((u) => isHttpUrl(u))
    )
  ).slice(0, 4);

  const rawVideo = String(p?.video ?? '').trim();
  const video = isHttpUrl(rawVideo) ? rawVideo : '';

  const showingSlots = Array.isArray(p?.showingSlots)
    ? p.showingSlots
        .map((s: unknown) => String(s ?? '').trim())
        .filter(Boolean)
    : [];

  return {
    id: String(p?.id || p?.title || ''),
    title: String(p?.title || 'Featured Listing').trim(),
    address: String(p?.address || '').trim(),
    neighborhood: String(p?.neighborhood || p?.address || 'Prime Location').trim(),
    price: propPrice,
    priceFormatted,
    beds: Number(p?.beds || 0),
    baths: Number(p?.baths || 0),
    sqft: String(p?.sqft || '').trim(),
    status: String(p?.status || 'Active').trim(),
    highlightTag: String(p?.highlightTag || p?.HighlightTag || '').trim(),
    showingSlots,
    images,
    video,
  };
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'this',
  'that',
  'are',
  'you',
  'any',
  'all',
  'have',
  'has',
  'can',
  'send',
  'share',
  'give',
  'tell',
  'show',
  'more',
  'about',
  'details',
  'detail',
  'info',
  'looking',
  'want',
  'need',
  'interested',
  'please',
  'hello',
  'there',
  'home',
  'house',
  'property',
  'properties',
  'listing',
  'listings',
  'price',
  'cost',
  'photos',
  'photo',
  'pictures',
  'images',
  'video',
]);

export function matchPropertiesWithFullDetails(
  queryText: string,
  properties: any[],
  budgetText = '',
  limit = 3
): EnrichedPropertyMatch[] {
  const budgetNum = parsePriceNumber(budgetText);
  const queryLower = String(queryText || '').toLowerCase();
  const keywords = queryLower
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));

  const activeProps = (Array.isArray(properties) ? properties : []).filter(
    (p) => p && String(p.status || 'Active').toLowerCase() !== 'sold'
  );

  return activeProps
    .map((raw) => {
      const p = normalizeInventoryItem(raw);
      const titleLower = p.title.toLowerCase();
      const hoodLower = p.neighborhood.toLowerCase();
      const addrLower = p.address.toLowerCase();
      const tagLower = p.highlightTag.toLowerCase();
      const descLower = String(raw?.description || '').toLowerCase();

      let matchScore = 55;
      const reasons: string[] = [];

      if (titleLower && queryLower.includes(titleLower)) {
        matchScore += 36;
        reasons.push(`Exact match for ${p.title}`);
      } else if (hoodLower && hoodLower !== 'prime location' && queryLower.includes(hoodLower)) {
        matchScore += 24;
        reasons.push(`Located in ${p.neighborhood}`);
      }

      if (budgetNum > 0 && p.price > 0) {
        const diffRatio = Math.abs(p.price - budgetNum) / Math.max(budgetNum, 1);
        if (diffRatio <= 0.15) {
          matchScore += 25;
          reasons.push('Within target budget');
        } else if (diffRatio <= 0.35) {
          matchScore += 15;
          reasons.push('Close to budget range');
        } else if (p.price <= budgetNum) {
          matchScore += 10;
          reasons.push('Under budget');
        } else {
          matchScore -= 10;
        }
      }

      let keywordHits = 0;
      for (const kw of keywords) {
        if (
          titleLower.includes(kw) ||
          hoodLower.includes(kw) ||
          addrLower.includes(kw) ||
          tagLower.includes(kw) ||
          descLower.includes(kw)
        ) {
          keywordHits += 1;
        }
      }
      if (keywordHits > 0) {
        matchScore += Math.min(28, keywordHits * 11);
        if (reasons.length === 0) {
          reasons.push(`Matches "${p.neighborhood || p.title}"`);
        }
      }

      if (p.status.toLowerCase() === 'active') {
        matchScore += 4;
      }

      matchScore = Math.min(99, Math.max(30, matchScore));
      return {
        ...p,
        matchScore,
        reason: reasons.length > 0 ? reasons.join(' · ') : 'Active portfolio match',
      };
    })
    .sort((a, b) => b.matchScore - a.matchScore)
    .slice(0, Math.max(1, limit));
}

export function isPropertyInquiryMessage(
  text: string,
  properties: any[]
): boolean {
  const lower = String(text || '').toLowerCase().trim();
  if (!lower) return false;

  if (
    /(property|properties|listing|listings|house|home|villa|penthouse|apartment|flat|condo|estate|manor|residence|bhk|bed|bath|sqft|sq\s?ft|price|cost|budget|photo|photos|pic|pics|picture|pictures|image|images|video|walkthrough|tour|viewing|visit|details|detail|info|information|brochure|location|address|where|available|avail|match|shortlist|tell me about|show me|send me|share)/i.test(
      lower
    )
  ) {
    return true;
  }

  for (const raw of Array.isArray(properties) ? properties : []) {
    const p = normalizeInventoryItem(raw);
    const tokens = `${p.title} ${p.neighborhood} ${p.address}`
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
    if (tokens.some((tok) => lower.includes(tok))) {
      return true;
    }
  }

  return false;
}

export function formatFullPropertyDossierText(
  prop: EnrichedPropertyMatch,
  options?: { includeMediaUrls?: boolean }
): string {
  const includeMedia = options?.includeMediaUrls !== false;
  const lines: string[] = [];

  lines.push(
    `${prop.title}${prop.highlightTag ? ` (${prop.highlightTag})` : ''}`
  );
  if (prop.address || prop.neighborhood) {
    const loc = [prop.address, prop.neighborhood].filter(Boolean).join(', ');
    lines.push(`Location: ${loc}`);
  }
  lines.push(`Price: ${prop.priceFormatted} · Status: ${prop.status || 'Active'}`);

  const specs: string[] = [];
  if (prop.beds > 0) specs.push(`${prop.beds} Beds`);
  if (prop.baths > 0) specs.push(`${prop.baths} Baths`);
  if (prop.sqft) specs.push(`${prop.sqft} Sq Ft`);
  if (specs.length > 0) {
    lines.push(`Specs: ${specs.join(' · ')}`);
  }

  if (prop.showingSlots.length > 0) {
    lines.push(`Available Tour Slots: ${prop.showingSlots.join(', ')}`);
  }

  if (includeMedia) {
    if (prop.images.length > 0) {
      lines.push(`Photos (${prop.images.length}):`);
      prop.images.forEach((url, idx) => {
        lines.push(`  Photo ${idx + 1}: ${url}`);
      });
    }
    if (prop.video) {
      lines.push(`Walkthrough Video: ${prop.video}`);
    }
  }

  return lines.join('\n');
}

export function buildPropertyContextForPrompt(
  properties: any[],
  maxCount = 10
): Array<{
  title: string;
  address: string;
  neighborhood: string;
  price: string;
  beds: number;
  baths: number;
  sqft: string;
  status: string;
  highlightTag: string;
  showingSlots: string[];
  photos: string[];
  video: string;
}> {
  return (Array.isArray(properties) ? properties : [])
    .filter((p) => p && String(p.status || 'Active').toLowerCase() !== 'sold')
    .slice(0, maxCount)
    .map((raw) => {
      const p = normalizeInventoryItem(raw);
      return {
        title: p.title,
        address: p.address,
        neighborhood: p.neighborhood,
        price: p.priceFormatted,
        beds: p.beds,
        baths: p.baths,
        sqft: p.sqft,
        status: p.status,
        highlightTag: p.highlightTag,
        showingSlots: p.showingSlots,
        photos: p.images,
        video: p.video,
      };
    });
}

export function selectPropertiesForInquiry(
  queryText: string,
  matched: EnrichedPropertyMatch[]
): EnrichedPropertyMatch[] {
  if (matched.length === 0) return [];
  const lower = String(queryText || '').toLowerCase();

  // If the user explicitly names one specific property or its clear score gap is large, focus on that exact listing
  const exactNamed = matched.filter((m) => {
    const titleWords = m.title
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
    return (
      lower.includes(m.title.toLowerCase()) ||
      titleWords.some((w) => lower.includes(w))
    );
  });
  if (exactNamed.length === 1) {
    return [exactNamed[0]];
  }
  if (matched.length >= 2 && matched[0].matchScore - matched[1].matchScore >= 12) {
    return [matched[0]];
  }
  return matched.slice(0, 2);
}

export function ensureReplyIncludesPropertyDetails(
  replyText: string,
  matched: EnrichedPropertyMatch[],
  queryText: string,
  options?: {
    includeMediaUrls?: boolean;
    omitInlineUrlsWhenSendingNativeMedia?: boolean;
  }
): string {
  const cleanReply = String(replyText || '').trim();
  const targets = selectPropertiesForInquiry(queryText, matched);
  if (targets.length === 0) return cleanReply;

  const includeUrls = options?.includeMediaUrls !== false;
  const primary = targets[0];

  const hasAddressOrHood =
    (!primary.address || cleanReply.toLowerCase().includes(primary.address.toLowerCase())) &&
    (!primary.sqft || cleanReply.includes(primary.sqft)) &&
    cleanReply.includes(primary.priceFormatted);
  const hasPhotoUrls =
    !includeUrls ||
    primary.images.length === 0 ||
    primary.images.every((url) => cleanReply.includes(url));
  const hasVideoUrl =
    !includeUrls || !primary.video || cleanReply.includes(primary.video);

  if (hasAddressOrHood && hasPhotoUrls && hasVideoUrl) {
    return cleanReply;
  }

  const dossiers = targets
    .map((prop) =>
      formatFullPropertyDossierText(prop, { includeMediaUrls: includeUrls })
    )
    .join('\n\n');

  const mediaNote =
    !includeUrls && (primary.images.length > 0 || primary.video)
      ? `\n\nSharing ${primary.images.length > 0 ? `${primary.images.length} photo(s)` : ''}${
          primary.images.length > 0 && primary.video ? ' and ' : ''
        }${primary.video ? 'the walkthrough video' : ''} right below.`
      : '';

  return `${cleanReply}\n\n${dossiers}${mediaNote}`.trim();
}

export function collectMediaForProperties(
  targets: EnrichedPropertyMatch[]
): {
  images: Array<{ url: string; caption: string; propertyTitle: string }>;
  videos: Array<{ url: string; caption: string; propertyTitle: string }>;
} {
  const images: Array<{ url: string; caption: string; propertyTitle: string }> = [];
  const videos: Array<{ url: string; caption: string; propertyTitle: string }> = [];

  for (const prop of targets) {
    const specsLine = [
      prop.priceFormatted,
      prop.beds ? `${prop.beds} bd` : '',
      prop.baths ? `${prop.baths} ba` : '',
      prop.sqft ? `${prop.sqft} sqft` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    prop.images.slice(0, 4).forEach((url, idx) => {
      if (!images.some((i) => i.url === url)) {
        images.push({
          url,
          caption:
            idx === 0
              ? `${prop.title} — ${specsLine}${prop.address ? `\n${prop.address}` : ''}`
              : `${prop.title} (Photo ${idx + 1}/${prop.images.length})`,
          propertyTitle: prop.title,
        });
      }
    });

    if (prop.video && !videos.some((v) => v.url === prop.video)) {
      videos.push({
        url: prop.video,
        caption: `${prop.title} — Walkthrough Video (${specsLine})`,
        propertyTitle: prop.title,
      });
    }
  }

  return { images: images.slice(0, 8), videos: videos.slice(0, 2) };
}
