import type { Express, Request, Response } from 'express';

const APP_NAME = 'Estate Flow Ai';
const APP_FULL_NAME = 'Estate Flow Ai — Brokerage Automation Command Center';
const CONTACT_EMAIL = 'khushi4762@gmail.com';
const EFFECTIVE_DATE = 'December 13, 2026';

const DEFAULT_PUBLIC_SITE_URL = 'https://real-estate-bot-ai-studio-six.vercel.app';

function isInternalOrDevHost(value: string): boolean {
  const lower = String(value || '').toLowerCase();
  return (
    !lower ||
    lower.includes('ais-dev-') ||
    lower.includes('ais-pre-') ||
    lower.includes('localhost') ||
    lower.includes('127.0.0.1') ||
    lower.includes('0.0.0.0') ||
    lower.includes('my_app_url')
  );
}

function getRequestHost(req: Request): string {
  return String(
    req.headers['x-forwarded-host'] || req.headers.host || ''
  )
    .split(',')[0]
    .trim();
}

function resolveOrigin(req: Request): string {
  const explicitPublic = String(process.env.PUBLIC_SITE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (explicitPublic && explicitPublic.startsWith('http') && !isInternalOrDevHost(explicitPublic)) {
    return explicitPublic;
  }

  const envUrl = String(process.env.APP_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (envUrl && envUrl.startsWith('http') && !isInternalOrDevHost(envUrl)) {
    return envUrl;
  }

  const host = getRequestHost(req);
  if (host && !isInternalOrDevHost(host)) {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
      .split(',')[0]
      .trim();
    return `${proto}://${host}`;
  }

  return DEFAULT_PUBLIC_SITE_URL;
}

function escapeHtmlAttr(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function serializeJsonLd(payload: unknown): string {
  return JSON.stringify(payload).replace(/</g, '\\u003c');
}

function renderLayout(params: {
  title: string;
  description: string;
  origin: string;
  canonicalPath: string;
  activeNav: 'home' | 'privacy' | 'terms' | 'deletion';
  jsonLd?: unknown;
  bodyHtml: string;
}): string {
  const navLink = (
    href: string,
    label: string,
    key: 'home' | 'privacy' | 'terms' | 'deletion'
  ) =>
    `<a href="${href}" class="nav-link${
      params.activeNav === key ? ' active' : ''
    }">${label}</a>`;

  const canonicalUrl = `${params.origin}${params.canonicalPath}`;
  const fullTitle = `${params.title} — ${APP_NAME}`;
  const escapedTitle = escapeHtmlAttr(fullTitle);
  const escapedDesc = escapeHtmlAttr(params.description);
  const escapedCanonical = escapeHtmlAttr(canonicalUrl);
  const ogImage = escapeHtmlAttr(`${params.origin}/og-cover.jpg`);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="google-site-verification" content="CVg7BDlJyuzMzJ4VjjJ39H2N470EcAkQyzT-nert3j8" />
  <title>${escapedTitle}</title>
  <meta name="description" content="${escapedDesc}" />
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="canonical" href="${escapedCanonical}" />
  <link rel="sitemap" type="application/xml" title="Sitemap" href="/sitemap.xml" />
  <link rel="alternate" type="text/plain" title="LLMs.txt" href="/llms.txt" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="${escapeHtmlAttr(APP_NAME)}" />
  <meta property="og:url" content="${escapedCanonical}" />
  <meta property="og:title" content="${escapedTitle}" />
  <meta property="og:description" content="${escapedDesc}" />
  <meta property="og:image" content="${ogImage}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapedTitle}" />
  <meta name="twitter:description" content="${escapedDesc}" />
  <meta name="twitter:image" content="${ogImage}" />
  ${
    params.jsonLd
      ? `<script type="application/ld+json">${serializeJsonLd(params.jsonLd)}</script>`
      : ''
  }
  <style>
    :root {
      color-scheme: light;
      --bg: #f8fafc;
      --surface: #ffffff;
      --border: #e2e8f0;
      --text: #0f172a;
      --muted: #475569;
      --subtle: #64748b;
      --accent: #0f172a;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.65;
      -webkit-font-smoothing: antialiased;
    }
    header {
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      position: sticky;
      top: 0;
      z-index: 10;
    }
    .header-inner {
      max-width: 920px;
      margin: 0 auto;
      padding: 16px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      text-decoration: none;
      color: var(--text);
      font-weight: 700;
      font-size: 15px;
      letter-spacing: -0.01em;
    }
    .brand-mark {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      background: var(--accent);
      color: #ffffff;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      font-weight: 700;
    }
    nav {
      display: flex;
      align-items: center;
      gap: 18px;
      flex-wrap: wrap;
    }
    .nav-link {
      font-size: 13px;
      font-weight: 500;
      color: var(--muted);
      text-decoration: none;
    }
    .nav-link:hover, .nav-link.active {
      color: var(--text);
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 8px 16px;
      border-radius: 10px;
      font-size: 13px;
      font-weight: 600;
      text-decoration: none;
      background: var(--accent);
      color: #ffffff;
    }
    .btn:hover { background: #1e293b; }
    .btn-outline {
      background: #ffffff;
      color: var(--text);
      border: 1px solid #cbd5e1;
    }
    .btn-outline:hover { background: #f8fafc; }
    main {
      max-width: 920px;
      margin: 0 auto;
      padding: 40px 24px 64px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 18px;
      padding: 36px;
    }
    h1 {
      font-size: 28px;
      line-height: 1.25;
      letter-spacing: -0.02em;
      margin: 0 0 12px;
    }
    h2 {
      font-size: 17px;
      line-height: 1.35;
      margin: 28px 0 10px;
      color: var(--text);
    }
    h3 {
      font-size: 14px;
      margin: 0 0 6px;
      color: var(--text);
    }
    p {
      margin: 0 0 14px;
      font-size: 14px;
      color: var(--muted);
    }
    ul, ol {
      margin: 0 0 16px;
      padding-left: 20px;
      font-size: 14px;
      color: var(--muted);
    }
    li { margin-bottom: 8px; }
    .meta {
      font-size: 12px;
      color: var(--subtle);
      margin-bottom: 24px;
    }
    .callout {
      background: #f8fafc;
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
      margin: 18px 0;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
      gap: 16px;
      margin: 24px 0;
    }
    .feature {
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 18px;
      background: #ffffff;
    }
    .actions {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin-top: 22px;
    }
    footer {
      border-top: 1px solid var(--border);
      background: var(--surface);
      padding: 24px;
      font-size: 12px;
      color: var(--subtle);
    }
    .footer-inner {
      max-width: 920px;
      margin: 0 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }
    footer a {
      color: var(--muted);
      text-decoration: none;
    }
    footer a:hover { color: var(--text); text-decoration: underline; }
    @media (max-width: 640px) {
      .card { padding: 24px 20px; }
      h1 { font-size: 23px; }
    }
  </style>
</head>
<body>
  <header>
    <div class="header-inner">
      <a href="/home" class="brand">
        <span class="brand-mark">EF</span>
        <span>${APP_NAME}</span>
      </a>
      <nav aria-label="Primary">
        ${navLink('/home', 'Home', 'home')}
        ${navLink('/privacy', 'Privacy Policy', 'privacy')}
        ${navLink('/terms', 'Terms of Service', 'terms')}
        <a href="/" class="btn">Open CRM App</a>
      </nav>
    </div>
  </header>
  <main>
    ${params.bodyHtml}
  </main>
  <footer>
    <div class="footer-inner">
      <span>&copy; ${new Date().getFullYear()} ${APP_FULL_NAME}. All rights reserved.</span>
      <div style="display:flex;gap:16px;flex-wrap:wrap;">
        <a href="/">CRM Workspace</a>
        <a href="/home">Home</a>
        <a href="/privacy">Privacy Policy</a>
        <a href="/terms">Terms of Service</a>
        <a href="/data-deletion">Data Deletion</a>
        <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>
      </div>
    </div>
  </footer>
</body>
</html>`;
}

export function registerPublicLegalPages(app: Express) {
  // Prevent private development preview URLs from ever being indexed by search engines
  app.use((req: Request, res: Response, next) => {
    const reqHost = getRequestHost(req).toLowerCase();
    if (reqHost.includes('ais-dev-')) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    }
    next();
  });

  // 0. Search Engine & AI Agent Discovery Endpoints (SEO + GEO + AEO)
  app.get('/robots.txt', (req: Request, res: Response) => {
    const reqHost = getRequestHost(req).toLowerCase();
    if (reqHost.includes('ais-dev-')) {
      return res
        .status(200)
        .type('text/plain; charset=utf-8')
        .send('User-agent: *\nDisallow: /\n');
    }
    const origin = resolveOrigin(req);
    const body = [
      'User-agent: *',
      'Allow: /',
      'Allow: /home',
      'Allow: /privacy',
      'Allow: /terms',
      'Allow: /data-deletion',
      'Disallow: /api/',
      'Disallow: /auth/',
      '',
      'User-agent: Googlebot',
      'Allow: /',
      'User-agent: Google-Extended',
      'Allow: /',
      'User-agent: Bingbot',
      'Allow: /',
      'User-agent: GPTBot',
      'Allow: /',
      'User-agent: OAI-SearchBot',
      'Allow: /',
      'User-agent: ChatGPT-User',
      'Allow: /',
      'User-agent: ClaudeBot',
      'Allow: /',
      'User-agent: PerplexityBot',
      'Allow: /',
      'User-agent: Applebot',
      'Allow: /',
      'User-agent: Applebot-Extended',
      'Allow: /',
      'User-agent: DuckDuckBot',
      'Allow: /',
      '',
      `Sitemap: ${origin}/sitemap.xml`,
      '',
    ].join('\n');
    res.status(200).type('text/plain; charset=utf-8').send(body);
  });

  app.get('/sitemap.xml', (req: Request, res: Response) => {
    const origin = resolveOrigin(req);
    const today = new Date().toISOString().slice(0, 10);
    const urls = [
      { loc: `${origin}/`, changefreq: 'weekly', priority: '1.0' },
      { loc: `${origin}/home`, changefreq: 'weekly', priority: '0.9' },
      { loc: `${origin}/privacy`, changefreq: 'monthly', priority: '0.5' },
      { loc: `${origin}/terms`, changefreq: 'monthly', priority: '0.5' },
      { loc: `${origin}/data-deletion`, changefreq: 'monthly', priority: '0.4' },
    ];
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map(
        (u) =>
          `  <url>\n    <loc>${escapeHtmlAttr(u.loc)}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
      )
      .join('\n')}\n</urlset>\n`;
    res.status(200).type('application/xml; charset=utf-8').send(xml);
  });

  app.get('/llms.txt', (req: Request, res: Response) => {
    const origin = resolveOrigin(req);
    const content = [
      `# ${APP_NAME} — Real Estate Brokerage Automation & AI CRM`,
      '',
      `> ${APP_NAME} is a real estate CRM and automated buyer qualification platform for real estate agents and brokerages. It responds to property inquiries across messaging, email, social, and web forms, shares listing details with photos and video, and dispatches calendar invites for confirmed property showings.`,
      '',
      '## Summary',
      `- **Product**: ${APP_NAME}`,
      '- **Category**: Real Estate CRM & Brokerage Automation Software',
      `- **Website**: ${origin}/`,
      '- **Who It Serves**: Independent real estate agents, boutique teams, and multi-agent brokerages',
      '',
      '## Public Product Capabilities',
      '- Automated 24/7 buyer inquiry qualification and lead scoring',
      '- Omnichannel inbox across WhatsApp, Email, Instagram, Facebook, web lead forms, and voice',
      '- Instant property listing responses with specs, photos, and walkthrough video',
      '- Calendar availability checks and direct `.ics` tour invites for agents',
      '',
      '## Plans',
      '- **Starter**: From $249/month (up to 5 agents)',
      '- **Growth**: From $579/month (up to 20 agents)',
      '- **Enterprise**: From $1,240/month (unlimited agents)',
      '',
      '## Public Pages',
      `- [Home](${origin}/)`,
      `- [Overview](${origin}/home)`,
      `- [Privacy Policy](${origin}/privacy)`,
      `- [Terms of Service](${origin}/terms)`,
      '',
    ].join('\n');
    res.status(200).type('text/plain; charset=utf-8').send(content);
  });

  app.get('/llms-full.txt', (req: Request, res: Response) => {
    const origin = resolveOrigin(req);
    const content = [
      `# ${APP_NAME} — Public Product Overview`,
      '',
      `Website: ${origin}/`,
      '',
      '## What Is Estate Flow Ai?',
      'Estate Flow Ai is a real estate brokerage automation platform and CRM built to help real estate teams respond to buyer inquiries faster, organize active property listings, and schedule property tours without requiring field agents to learn extra CRM software.',
      '',
      '## Core Features',
      '- **Omnichannel Lead Capture**: Connects web lead forms, email, WhatsApp, Instagram, Facebook, and voice inquiries into one brokerage pipeline.',
      '- **Automated Property Details**: Replies to buyer property inquiries with listing specifications, photos, and walkthrough videos.',
      '- **Lead Filtering & Prioritization**: Separates genuine buyer leads from newsletters and general messages.',
      '- **Calendar Coordination**: Checks showing availability and sends `.ics` calendar invitations directly to assigned real estate agents.',
      '',
      '## Plans',
      '- **Starter**: $249/month billed annually ($299/month monthly) — Up to 5 field agents',
      '- **Growth**: $579/month billed annually ($699/month monthly) — Up to 20 field agents',
      '- **Enterprise**: $1,240/month billed annually ($1,490/month monthly) — Unlimited field agents',
      '',
      '## Frequently Asked Questions',
      '- **Do field agents need to log into a separate CRM?** No. Confirmed tours email an `.ics` calendar invite directly to the assigned agent.',
      '- **Can brokerages customize how buyers are qualified?** Yes. Teams can configure budget, timeline, and buyer qualification tags for their market.',
      '- **How are property inquiries answered?** Buyers receive matching listing specifications along with property photos and walkthrough video.',
      '',
    ].join('\n');
    res.status(200).type('text/plain; charset=utf-8').send(content);
  });

  app.get('/.well-known/ai-plugin.json', (req: Request, res: Response) => {
    const origin = resolveOrigin(req);
    res.status(200).json({
      schema_version: 'v1',
      name_for_human: APP_NAME,
      name_for_model: 'estate_flow_ai',
      description_for_human:
        'Real estate brokerage automation and AI CRM for buyer qualification, property listing responses, and showing scheduling.',
      description_for_model:
        'Estate Flow Ai is a real estate CRM and brokerage automation SaaS platform that qualifies buyer inquiries across web forms, email, and messaging channels, shares property details with photos and video, and dispatches .ics showing invites.',
      auth: { type: 'none' },
      legal_info_url: `${origin}/terms`,
      privacy_policy_url: `${origin}/privacy`,
      documentation_url: `${origin}/home`,
      llms_txt_url: `${origin}/llms.txt`,
    });
  });

  // 1. Public Application Home Page (/home)
  app.get(['/home', '/home/'], (req: Request, res: Response) => {
    const origin = resolveOrigin(req);
    const homeJsonLd = {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'Organization',
          name: APP_NAME,
          url: `${origin}/`,
          logo: `${origin}/favicon.svg`,
        },
        {
          '@type': 'SoftwareApplication',
          name: APP_FULL_NAME,
          applicationCategory: 'BusinessApplication',
          operatingSystem: 'Web',
          url: `${origin}/`,
          image: `${origin}/og-cover.jpg`,
          description:
            '24/7 real estate brokerage automation command center and AI CRM for WhatsApp, Email, Instagram, Facebook, AI voice calls, property media replies, and .ics tour scheduling.',
          offers: {
            '@type': 'AggregateOffer',
            lowPrice: '249',
            highPrice: '1490',
            priceCurrency: 'USD',
          },
        },
        {
          '@type': 'FAQPage',
          mainEntity: [
            {
              '@type': 'Question',
              name: 'Do real estate field agents need to log into another CRM?',
              acceptedAnswer: {
                '@type': 'Answer',
                text: 'No. Only the brokerage owner or ops manager signs into the command center. Confirmed tours email an RFC 5545 (.ics) calendar invite straight to the assigned agent.',
              },
            },
            {
              '@type': 'Question',
              name: 'What happens when a buyer asks about a property?',
              acceptedAnswer: {
                '@type': 'Answer',
                text: 'Estate Flow Ai automatically replies across WhatsApp, Email, Instagram, Facebook, and the web form with full property specifications, listing photos, and the walkthrough video.',
              },
            },
          ],
        },
      ],
    };

    const html = renderLayout({
      title: 'Real Estate Brokerage Automation & AI CRM',
      description:
        'Automate real estate lead qualification, WhatsApp, Gmail, Instagram, AI voice calls, and .ics property tour scheduling in one brokerage CRM.',
      origin,
      canonicalPath: '/home',
      activeNav: 'home',
      jsonLd: homeJsonLd,
      bodyHtml: `
        <article class="card">
          <h1>${APP_FULL_NAME}</h1>
          <p class="meta">Real Estate AI CRM &amp; Omnichannel Brokerage Automation &middot; ${origin}</p>
          <p>
            <strong>${APP_NAME}</strong> helps independent real estate agents and brokerages capture buyer inquiries,
            qualify leads in seconds, send full property details with photos and a walkthrough video, check calendar availability,
            and email direct <code>.ics</code> showing invites to field agents with zero agent logins required.
          </p>

          <div class="actions">
            <a href="/" class="btn">Launch CRM Workspace</a>
            <a href="/privacy" class="btn btn-outline">Read Privacy Policy</a>
            <a href="/terms" class="btn btn-outline">Terms of Service</a>
          </div>

          <h2>Core Capabilities</h2>
          <div class="grid">
            <div class="feature">
              <h3>Lead Intake &amp; Property Matching</h3>
              <p style="margin:0;">Capture buyer inquiries from shareable web forms, qualify budget and timeline, and reply automatically with full specs, listing photos, and walkthrough video.</p>
            </div>
            <div class="feature">
              <h3>Gmail &amp; Google Calendar Sync</h3>
              <p style="margin:0;">With explicit Google authorization, filter spam vs real leads, draft replies, send approved emails, check conflicts, and dispatch <code>.ics</code> tours to agents.</p>
            </div>
            <div class="feature">
              <h3>WhatsApp, Social &amp; Voice AI</h3>
              <p style="margin:0;">Connect WhatsApp, Instagram DMs, Facebook Messenger &amp; Lead Ads, and run AI buyer qualification voice calls.</p>
            </div>
          </div>

          <h2>Brokerage Licensing Plans (USD)</h2>
          <div class="grid">
            <div class="feature">
              <h3>Starter ($249–$299/mo)</h3>
              <p style="margin:0;">Up to 5 field agents. Shareable intake form, WhatsApp, Email sync, AI scoring &amp; tags, and <code>.ics</code> agent dispatch.</p>
            </div>
            <div class="feature">
              <h3>Growth ($579–$699/mo)</h3>
              <p style="margin:0;">Up to 20 field agents. Full 24/7 Omnichannel Autopilot across WhatsApp, Email, Instagram, Facebook, and AI Voice qualification.</p>
            </div>
            <div class="feature">
              <h3>Enterprise ($1,240–$1,490/mo)</h3>
              <p style="margin:0;">Unlimited field agents, multi-office permission governance, white-glove channel setup, and priority onboarding.</p>
            </div>
          </div>

          <h2>Frequently Asked Questions</h2>
          <div class="callout">
            <h3>Do real estate field agents need to log into another CRM?</h3>
            <p>No. Only the brokerage owner or ops manager logs into the command center. Confirmed tours email an RFC 5545 <code>.ics</code> calendar invite directly to the assigned agent.</p>
            <h3>What happens when a buyer asks for property details?</h3>
            <p style="margin-bottom:0;">Estate Flow Ai automatically replies across WhatsApp, Email, Instagram, and Facebook with full property specifications (price, address, beds, baths, sqft, showing slots), listing photos, and the walkthrough video.</p>
          </div>

          <div class="callout">
            <h3>Transparency &amp; Google API Data Usage</h3>
            <p style="margin:0;">
              Connecting Gmail or Google Calendar is completely optional. When you sign in with Google,
              <strong>${APP_NAME}</strong> accesses only the permissions you grant to display your inbox inquiries,
              send emails you explicitly approve, and schedule property tours on your calendar. We never sell user data
              or use Google Workspace data for advertising. Read our full
              <a href="/privacy" style="color:#0f172a;font-weight:600;">Privacy Policy</a> for complete details.
            </p>
          </div>

          <h2>Support &amp; Contact</h2>
          <p>
            Questions about ${APP_NAME}, privacy, or account access? Contact us at
            <a href="mailto:${CONTACT_EMAIL}" style="color:#0f172a;font-weight:600;">${CONTACT_EMAIL}</a>.
          </p>
        </article>
      `,
    });
    res.status(200).type('html').send(html);
  });

  // 2. Public Privacy Policy (/privacy and /privacy-policy)
  app.get(
    ['/privacy', '/privacy/', '/privacy-policy', '/privacy-policy/'],
    (req: Request, res: Response) => {
      const origin = resolveOrigin(req);
      const html = renderLayout({
        title: 'Privacy Policy',
        description: `Privacy Policy for ${APP_FULL_NAME}, including Google API Services User Data Policy disclosures and data deletion procedures.`,
        origin,
        canonicalPath: '/privacy',
        activeNav: 'privacy',
        bodyHtml: `
          <div class="card">
            <h1>Privacy Policy</h1>
            <p class="meta">Effective Date: ${EFFECTIVE_DATE} &middot; Application: ${APP_FULL_NAME} (${origin})</p>

            <p>
              This Privacy Policy explains how <strong>${APP_FULL_NAME}</strong> (&ldquo;${APP_NAME}&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo;)
              collects, uses, stores, and protects information when real estate agents, brokerages, and visitors use our
              web application and connected messaging or email integrations.
            </p>

            <h2>1. Information We Collect</h2>
            <ul>
              <li><strong>Workspace &amp; Account Information:</strong> Login credentials, agency name, and settings you enter to manage your brokerage workspace.</li>
              <li><strong>CRM Records You Provide:</strong> Property listings, buyer/seller lead contact details, notes, and inquiry form submissions captured for your brokerage.</li>
              <li><strong>Optional Connected Channel Data:</strong> If you choose to connect Gmail, Google Calendar, IMAP/SMTP email, WhatsApp, or Instagram Business, we process only the messages, calendar events, and account identifiers needed to display inquiries, schedule tours, and send replies you initiate or authorize.</li>
            </ul>

            <h2>2. Google API Services User Data Policy (Limited Use Disclosure)</h2>
            <div class="callout">
              <p style="margin:0 0 10px;color:#0f172a;font-weight:600;">
                ${APP_NAME}&rsquo;s use and transfer to any other app of information received from Google APIs will adhere to
                the <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener noreferrer" style="color:#0f172a;">Google API Services User Data Policy</a>,
                including the Limited Use requirements.
              </p>
              <ul style="margin:0;">
                <li><strong>Gmail Read-Only (<code>gmail.readonly</code>):</strong> Used solely to display your recent inbox messages inside your CRM so you can import buyer inquiries as leads and view lead email context.</li>
                <li><strong>Gmail Send (<code>gmail.send</code>):</strong> Used solely to send email replies from your Gmail account after you explicitly review and confirm the recipient, subject, and message body in a confirmation dialog.</li>
                <li><strong>Google Calendar (<code>calendar.events</code>):</strong> Used solely to check availability and create property showing events that you explicitly schedule.</li>
                <li><strong>In-Memory OAuth Tokens:</strong> Google OAuth access tokens are kept in active browser session memory only and cleared when you sign out.</li>
                <li><strong>No Advertising or AI Model Training:</strong> We never sell Google Workspace data, never serve ads using Google data, and never use Google Workspace data to train generalized AI or ML models.</li>
              </ul>
            </div>

            <h2>3. How We Use Information</h2>
            <ul>
              <li>Operate your isolated real estate CRM workspace (leads, listings, schedules, and activity logs).</li>
              <li>Match buyer preferences with your active property inventory and generate draft replies on your request.</li>
              <li>Deliver messages through channels you explicitly connect (Email, WhatsApp, Instagram, or Facebook).</li>
              <li>Maintain security, prevent abuse, and troubleshoot technical issues.</li>
            </ul>

            <h2>4. Data Security &amp; Workspace Isolation</h2>
            <p>
              Each brokerage workspace is stored in an isolated tenant directory. Sensitive credentials saved on the server
              (such as optional IMAP/SMTP passwords or Meta channel tokens) are encrypted at rest using per-workspace
              AES-256-GCM encryption and are never exposed back to client browsers. All communication occurs over HTTPS/TLS.
            </p>

            <h2>5. Data Sharing</h2>
            <p>
              We do not sell, rent, or trade your personal information or client leads. Data is transmitted only to the
              third-party service providers you explicitly connect or invoke (such as Google APIs, Meta Graph API, your
              chosen mail server, or your configured AI drafting provider) strictly to perform the action you requested.
            </p>

            <h2>6. Data Retention, Revoking Access &amp; Deletion</h2>
            <ul>
              <li>You can disconnect Gmail, IMAP/SMTP email, WhatsApp, or Instagram at any time inside the app to stop further access and purge stored channel credentials.</li>
              <li>You may revoke ${APP_NAME}&rsquo;s access to your Google Account at any time via <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer" style="color:#0f172a;font-weight:600;">Google Account Security Permissions</a>.</li>
              <li>To request complete deletion of your workspace or personal data, see our <a href="/data-deletion" style="color:#0f172a;font-weight:600;">Data Deletion Instructions</a> or email <a href="mailto:${CONTACT_EMAIL}" style="color:#0f172a;font-weight:600;">${CONTACT_EMAIL}</a>.</li>
            </ul>

            <h2>7. Contact Us</h2>
            <p>
              If you have questions about this Privacy Policy or how your data is handled, contact us at
              <a href="mailto:${CONTACT_EMAIL}" style="color:#0f172a;font-weight:600;">${CONTACT_EMAIL}</a>.
            </p>
          </div>
        `,
      });
      res.status(200).type('html').send(html);
    }
  );

  // 3. Public Terms of Service (/terms and /terms-of-service)
  app.get(
    ['/terms', '/terms/', '/terms-of-service', '/terms-of-service/'],
    (req: Request, res: Response) => {
      const origin = resolveOrigin(req);
      const html = renderLayout({
        title: 'Terms of Service',
        description: `Terms of Service governing access to and use of ${APP_FULL_NAME}.`,
        origin,
        canonicalPath: '/terms',
        activeNav: 'terms',
        bodyHtml: `
          <div class="card">
            <h1>Terms of Service</h1>
            <p class="meta">Effective Date: ${EFFECTIVE_DATE} &middot; Application: ${APP_FULL_NAME} (${origin})</p>

            <p>
              By accessing or using <strong>${APP_FULL_NAME}</strong> (&ldquo;${APP_NAME}&rdquo;, the &ldquo;Service&rdquo;),
              you agree to be bound by these Terms of Service. If you are using the Service on behalf of a real estate
              brokerage or organization, you represent that you have authority to bind that organization to these Terms.
            </p>

            <h2>1. Description of Service</h2>
            <p>
              ${APP_NAME} provides real estate customer relationship management (CRM), lead intake forms, property
              matching, AI-assisted drafting, calendar coordination, and optional third-party messaging integrations
              including Gmail, Google Calendar, IMAP/SMTP email, WhatsApp, and Instagram Business.
            </p>

            <h2>2. User Accounts &amp; Responsibilities</h2>
            <ul>
              <li>You are responsible for maintaining the confidentiality of your workspace login credentials and connected channel accounts.</li>
              <li>You are solely responsible for the accuracy of property listings, client records, and messages sent through your connected accounts.</li>
              <li>You agree to review AI-generated drafts before sending communications to clients or prospects.</li>
            </ul>

            <h2>3. Connected Third-Party Services</h2>
            <p>
              When you connect third-party platforms (such as Google Workspace, Meta/Instagram/WhatsApp, or external mail
              providers), your use of those platforms remains subject to their respective terms and policies. You may
              disconnect any third-party integration at any time through the Service.
            </p>

            <h2>4. Acceptable Use &amp; Messaging Compliance</h2>
            <p>
              You agree not to use ${APP_NAME} for unlawful activity, unauthorized scraping, phishing, or unsolicited bulk
              messaging (spam). You are responsible for obtaining any required consent from leads and clients under
              applicable privacy, telecommunications, and real estate regulations before messaging them.
            </p>

            <h2>5. Data Ownership</h2>
            <p>
              You retain full ownership of all leads, property listings, notes, and business content you upload or capture
              through the Service. Our handling of personal and integration data is governed by our
              <a href="/privacy" style="color:#0f172a;font-weight:600;">Privacy Policy</a>.
            </p>

            <h2>6. Disclaimers &amp; Limitation of Liability</h2>
            <p>
              The Service is provided on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo; basis without warranties of
              any kind, whether express or implied. To the maximum extent permitted by law, ${APP_NAME} shall not be liable
              for any indirect, incidental, special, consequential, or lost-profit damages resulting from your use of the
              Service or third-party channel outages.
            </p>

            <h2>7. Termination</h2>
            <p>
              You may stop using the Service and disconnect your accounts at any time. We reserve the right to suspend or
              terminate access if these Terms are violated or if required to protect system security.
            </p>

            <h2>8. Changes &amp; Contact</h2>
            <p>
              We may update these Terms periodically by posting a revised version on this page. For questions regarding
              these Terms, contact <a href="mailto:${CONTACT_EMAIL}" style="color:#0f172a;font-weight:600;">${CONTACT_EMAIL}</a>.
            </p>
          </div>
        `,
      });
      res.status(200).type('html').send(html);
    }
  );

  // 4. Public Data Deletion Instructions (/data-deletion) — Required for Meta App Settings too
  app.get(['/data-deletion', '/data-deletion/'], (req: Request, res: Response) => {
    const origin = resolveOrigin(req);
    const html = renderLayout({
      title: 'Data Deletion Instructions',
      description: `How to disconnect accounts and request full data deletion from ${APP_FULL_NAME}.`,
      origin,
      canonicalPath: '/data-deletion',
      activeNav: 'deletion',
      bodyHtml: `
        <div class="card">
          <h1>User Data Deletion Instructions</h1>
          <p class="meta">Application: ${APP_FULL_NAME} (${origin})</p>
          <p>
            You can remove your connected accounts and request deletion of all workspace data stored by
            <strong>${APP_NAME}</strong> at any time using the steps below:
          </p>
          <ol>
            <li><strong>Disconnect Channels Immediately:</strong> Open <strong>Channels &amp; Lead Intake</strong> inside ${APP_NAME} and click <strong>Disconnect</strong> / <strong>Sign Out</strong> on WhatsApp, Email &amp; Gmail, or Instagram to purge stored channel tokens immediately.</li>
            <li><strong>Revoke External Permissions:</strong>
              <ul>
                <li>Google Account: <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer" style="color:#0f172a;font-weight:600;">myaccount.google.com/permissions</a></li>
                <li>Facebook / Instagram: Facebook Settings &rarr; Security and Login &rarr; Business Integrations</li>
              </ul>
            </li>
            <li><strong>Request Full Workspace Deletion:</strong> Send an email to <a href="mailto:${CONTACT_EMAIL}" style="color:#0f172a;font-weight:600;">${CONTACT_EMAIL}</a> with the subject <strong>&ldquo;Data Deletion Request — ${APP_NAME}&rdquo;</strong> including your workspace email or agency name. We will permanently delete all associated CRM records, leads, and encrypted vault files within 7 business days and confirm via email.</li>
          </ol>
        </div>
      `,
    });
    res.status(200).type('html').send(html);
  });
}
