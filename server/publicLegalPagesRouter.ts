import type { Express, Request, Response } from 'express';

const APP_NAME = 'Atelier Estate';
const APP_FULL_NAME = 'Atelier Estate — Brokerage Automation Command Center';
const CONTACT_EMAIL = 'khushi4762@gmail.com';
const EFFECTIVE_DATE = 'December 13, 2026';

function resolveOrigin(req: Request): string {
  const envUrl = String(process.env.APP_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (envUrl && envUrl.startsWith('http') && !envUrl.includes('MY_APP_URL')) {
    return envUrl;
  }
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const host = String(
    req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000'
  )
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

function renderLayout(params: {
  title: string;
  description: string;
  activeNav: 'home' | 'privacy' | 'terms' | 'deletion';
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

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="google-site-verification" content="CVg7BDlJyuzMzJ4VjjJ39H2N470EcAkQyzT-nert3j8" />
  <title>${params.title} — ${APP_NAME}</title>
  <meta name="description" content="${params.description}" />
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
        <span class="brand-mark">A</span>
        <span>${APP_NAME}</span>
      </a>
      <nav>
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
  // 1. Public Application Home Page (/home)
  app.get(['/home', '/home/'], (req: Request, res: Response) => {
    const origin = resolveOrigin(req);
    const html = renderLayout({
      title: 'Brokerage Automation Command Center',
      description:
        'Atelier Estate is a real estate CRM and brokerage automation workspace for lead capture, property matching, showing scheduling, and omnichannel client messaging.',
      activeNav: 'home',
      bodyHtml: `
        <div class="card">
          <h1>${APP_FULL_NAME}</h1>
          <p class="meta">Real Estate CRM &amp; Client Communication Platform &middot; Hosted at ${origin}</p>
          <p>
            <strong>${APP_NAME}</strong> helps independent real estate agents and brokerages capture buyer inquiries,
            qualify leads against active property listings, coordinate private showings, and reply to clients across
            email, WhatsApp, and Instagram from a single workspace.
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
              <p style="margin:0;">Capture buyer inquiries from shareable web forms, qualify budget and timeline, and shortlist active properties automatically.</p>
            </div>
            <div class="feature">
              <h3>Gmail &amp; Google Calendar Sync</h3>
              <p style="margin:0;">With your explicit Google authorization, view buyer inquiry emails inside your CRM, draft replies, send emails after your review, and book showing tours on Google Calendar.</p>
            </div>
            <div class="feature">
              <h3>WhatsApp &amp; Instagram Channels</h3>
              <p style="margin:0;">Manage incoming buyer messages on WhatsApp and Instagram Business, capture leads into your pipeline, and draft property responses.</p>
            </div>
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
        </div>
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
