import dns from 'dns/promises';
import net from 'net';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';

export type EmailProviderPreset =
  | 'gmail'
  | 'outlook'
  | 'zoho'
  | 'icloud'
  | 'custom';

export interface UniversalEmailConfig {
  preset: EmailProviderPreset;
  email: string;
  password: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
}

export interface UniversalInboxMessage {
  id: string;
  subject: string;
  from: string;
  date: string;
  snippet: string;
  messageId?: string;
}

export const EMAIL_PROVIDER_PRESETS: Record<
  Exclude<EmailProviderPreset, 'custom'>,
  { label: string; imapHost: string; imapPort: number; smtpHost: string; smtpPort: number }
> = {
  gmail: {
    label: 'Gmail',
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
  },
  outlook: {
    label: 'Outlook / Microsoft 365',
    imapHost: 'outlook.office365.com',
    imapPort: 993,
    smtpHost: 'smtp.office365.com',
    smtpPort: 587,
  },
  zoho: {
    label: 'Zoho Mail',
    imapHost: 'imap.zoho.com',
    imapPort: 993,
    smtpHost: 'smtp.zoho.com',
    smtpPort: 465,
  },
  icloud: {
    label: 'iCloud Mail',
    imapHost: 'imap.mail.me.com',
    imapPort: 993,
    smtpHost: 'smtp.mail.me.com',
    smtpPort: 587,
  },
};

const ALLOWED_IMAP_PORTS = new Set([993]);
const ALLOWED_SMTP_PORTS = new Set([465, 587]);

function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (clean.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(clean.slice(7));
  }
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast/reserved
    return false;
  }
  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // ULA
    if (
      clean.startsWith('fe8') ||
      clean.startsWith('fe9') ||
      clean.startsWith('fea') ||
      clean.startsWith('feb')
    ) {
      return true; // link-local
    }
    return false;
  }
  return true;
}

export async function assertSafeMailHost(
  host: string,
  port: number,
  protocol: 'imap' | 'smtp'
): Promise<void> {
  const cleanHost = String(host || '').trim().toLowerCase();
  if (!cleanHost || cleanHost.length > 253) {
    throw new Error(`Invalid ${protocol.toUpperCase()} server hostname.`);
  }
  if (
    net.isIP(cleanHost) !== 0 ||
    cleanHost === 'localhost' ||
    cleanHost.endsWith('.local') ||
    cleanHost.endsWith('.internal') ||
    cleanHost.endsWith('.localhost')
  ) {
    throw new Error(
      `${protocol.toUpperCase()} host must be a public mail domain name.`
    );
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(cleanHost)) {
    throw new Error(`Invalid ${protocol.toUpperCase()} server hostname format.`);
  }

  const allowedPorts =
    protocol === 'imap' ? ALLOWED_IMAP_PORTS : ALLOWED_SMTP_PORTS;
  if (!allowedPorts.has(port)) {
    throw new Error(
      protocol === 'imap'
        ? 'IMAP port must be 993 (TLS).'
        : 'SMTP port must be 465 (SSL/TLS) or 587 (STARTTLS).'
    );
  }

  let addresses: { address: string; family: number }[];
  try {
    addresses = await dns.lookup(cleanHost, { all: true });
  } catch {
    throw new Error(
      `Could not resolve ${protocol.toUpperCase()} server "${cleanHost}". Check the hostname.`
    );
  }
  if (!addresses || addresses.length === 0) {
    throw new Error(`Could not resolve ${protocol.toUpperCase()} server.`);
  }
  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error(
        `${protocol.toUpperCase()} server "${cleanHost}" resolves to a private or restricted network address.`
      );
    }
  }
}

export function resolveEmailConfigInput(input: {
  preset?: string;
  email?: string;
  password?: string;
  imapHost?: string;
  imapPort?: number | string;
  smtpHost?: string;
  smtpPort?: number | string;
}): UniversalEmailConfig {
  const email = String(input.email || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Please enter a valid email address.');
  }

  const rawPreset = String(input.preset || 'gmail').trim().toLowerCase();
  const preset: EmailProviderPreset =
    rawPreset === 'gmail' ||
    rawPreset === 'outlook' ||
    rawPreset === 'zoho' ||
    rawPreset === 'icloud' ||
    rawPreset === 'custom'
      ? rawPreset
      : 'gmail';

  const rawPassword = String(input.password || '');
  // Gmail 16-digit app passwords are often pasted with spaces like "abcd efgh ijkl mnop"
  const password =
    preset === 'gmail' ? rawPassword.replace(/\s+/g, '').trim() : rawPassword.trim();

  if (!password) {
    throw new Error(
      preset === 'gmail'
        ? 'Please enter your 16-character Gmail App Password.'
        : 'Please enter your email password or App Password.'
    );
  }

  if (preset !== 'custom') {
    const defaults = EMAIL_PROVIDER_PRESETS[preset];
    return {
      preset,
      email,
      password,
      imapHost: defaults.imapHost,
      imapPort: defaults.imapPort,
      smtpHost: defaults.smtpHost,
      smtpPort: defaults.smtpPort,
    };
  }

  return {
    preset: 'custom',
    email,
    password,
    imapHost: String(input.imapHost || '').trim().toLowerCase(),
    imapPort: Number(input.imapPort) || 993,
    smtpHost: String(input.smtpHost || '').trim().toLowerCase(),
    smtpPort: Number(input.smtpPort) || 465,
  };
}

function formatFriendlyEmailError(
  err: any,
  preset: EmailProviderPreset
): string {
  const msg = String(err?.responseText || err?.message || err || '');
  const lower = msg.toLowerCase();
  if (
    lower.includes('application-specific password') ||
    lower.includes('invalid credentials') ||
    lower.includes('username and password not accepted') ||
    lower.includes('authentication failed') ||
    lower.includes('535')
  ) {
    if (preset === 'gmail') {
      return 'Gmail rejected the login. Make sure 2-Step Verification is enabled and you entered a 16-digit Gmail App Password (not your regular Gmail password).';
    }
    return 'Email server rejected the username or password. Check your email address and password (or App Password if 2FA is enabled).';
  }
  if (lower.includes('etimedout') || lower.includes('timeout')) {
    return 'Connection to the mail server timed out. Check your IMAP/SMTP host and port.';
  }
  return msg || 'Could not connect to the email server.';
}

function createSmtpTransporter(config: UniversalEmailConfig) {
  return nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpPort === 465,
    requireTLS: config.smtpPort === 587,
    auth: {
      user: config.email,
      pass: config.password,
    },
    connectionTimeout: 12000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
}

function createImapClient(config: UniversalEmailConfig) {
  return new ImapFlow({
    host: config.imapHost,
    port: config.imapPort,
    secure: true,
    auth: {
      user: config.email,
      pass: config.password,
    },
    logger: false,
    connectionTimeout: 12000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
}

export async function verifyUniversalEmailConnection(
  config: UniversalEmailConfig
): Promise<{ messagesTotal: number }> {
  await assertSafeMailHost(config.imapHost, config.imapPort, 'imap');
  await assertSafeMailHost(config.smtpHost, config.smtpPort, 'smtp');

  // 1. Verify SMTP (outgoing email)
  const transporter = createSmtpTransporter(config);
  try {
    await transporter.verify();
  } catch (err: any) {
    throw new Error(formatFriendlyEmailError(err, config.preset));
  } finally {
    transporter.close();
  }

  // 2. Verify IMAP (incoming inbox)
  const imap = createImapClient(config);
  let messagesTotal = 0;
  try {
    await imap.connect();
    const mailbox = await imap.mailboxOpen('INBOX', { readOnly: true });
    messagesTotal = typeof mailbox.exists === 'number' ? mailbox.exists : 0;
  } catch (err: any) {
    throw new Error(formatFriendlyEmailError(err, config.preset));
  } finally {
    try {
      await imap.logout();
    } catch {
      imap.close();
    }
  }

  return { messagesTotal };
}

function extractReadableSnippet(rawSource: string): string {
  if (!rawSource) return '';
  // Split headers from body
  const splitIdx = rawSource.search(/\r?\n\r?\n/);
  let body = splitIdx >= 0 ? rawSource.slice(splitIdx + 2) : rawSource;

  // Prefer plain text section if multipart
  const plainMatch = body.match(
    /Content-Type:\s*text\/plain[^\r\n]*(?:\r?\n[^\r\n]+)*\r?\n\r?\n([\s\S]*?)(?:\r?\n--|$)/i
  );
  if (plainMatch?.[1]) {
    body = plainMatch[1];
  }

  // Decode soft line breaks and common quoted-printable sequences
  body = body
    .replace(/=\r?\n/g, '')
    .replace(/=20/g, ' ')
    .replace(/=3D/gi, '=')
    .replace(/=E2=80=99/gi, "'")
    .replace(/=E2=80=9C|=E2=80=9D/gi, '"');

  // Strip HTML tags & style/script blocks if HTML-only email
  body = body
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"');

  // Remove obvious base64 blobs
  body = body.replace(/[A-Za-z0-9+/=]{80,}/g, ' ');

  return body.replace(/\s+/g, ' ').trim().slice(0, 260);
}

function formatAddressList(
  list?: Array<{ name?: string; address?: string }>
): string {
  if (!Array.isArray(list) || list.length === 0) return 'Unknown Sender';
  const first = list[0];
  const addr = (first?.address || '').trim();
  const name = (first?.name || '').trim();
  if (name && addr) return `${name} <${addr}>`;
  return addr || name || 'Unknown Sender';
}

export async function fetchUniversalInboxMessages(
  config: UniversalEmailConfig,
  options?: { query?: string; limit?: number }
): Promise<{ messages: UniversalInboxMessage[]; messagesTotal: number }> {
  await assertSafeMailHost(config.imapHost, config.imapPort, 'imap');

  const limit = Math.min(Math.max(Number(options?.limit) || 12, 1), 20);
  const query = String(options?.query || '').trim();

  const imap = createImapClient(config);
  const results: UniversalInboxMessage[] = [];
  let messagesTotal = 0;

  try {
    await imap.connect();
    const lock = await imap.getMailboxLock('INBOX', { readOnly: true });
    try {
      messagesTotal =
        typeof imap.mailbox === 'object' && imap.mailbox
          ? Number(imap.mailbox.exists || 0)
          : 0;

      if (messagesTotal === 0) {
        return { messages: [], messagesTotal: 0 };
      }

      let rangeOrSeqs: string | number[];
      if (query) {
        const matched = await imap.search({
          or: [{ subject: query }, { from: query }, { body: query }],
        });
        if (!Array.isArray(matched) || matched.length === 0) {
          return { messages: [], messagesTotal };
        }
        rangeOrSeqs = matched.slice(-limit);
      } else {
        const startSeq = Math.max(1, messagesTotal - limit + 1);
        rangeOrSeqs = `${startSeq}:${messagesTotal}`;
      }

      for await (const msg of imap.fetch(rangeOrSeqs, {
        uid: true,
        envelope: true,
        source: { start: 0, maxLength: 8192 },
      })) {
        const env = msg.envelope;
        const rawStr = msg.source ? msg.source.toString('utf8') : '';
        results.push({
          id: `imap_${msg.uid || msg.seq}`,
          subject: env?.subject || '(No Subject)',
          from: formatAddressList(env?.from),
          date: env?.date ? new Date(env.date).toISOString() : '',
          snippet: extractReadableSnippet(rawStr),
          messageId: env?.messageId || undefined,
        });
      }
    } finally {
      lock.release();
    }
  } catch (err: any) {
    throw new Error(formatFriendlyEmailError(err, config.preset));
  } finally {
    try {
      await imap.logout();
    } catch {
      imap.close();
    }
  }

  // Newest first
  results.reverse();
  return { messages: results, messagesTotal };
}

export async function sendUniversalEmailMessage(
  config: UniversalEmailConfig,
  payload: {
    to: string;
    subject: string;
    body: string;
    inReplyTo?: string;
  }
): Promise<{ id: string }> {
  await assertSafeMailHost(config.smtpHost, config.smtpPort, 'smtp');

  // Strip CR/LF to prevent SMTP header injection
  const cleanTo = String(payload.to || '').replace(/[\r\n]+/g, '').trim();
  const cleanSubject = String(payload.subject || '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  const cleanBody = String(payload.body || '').trim();

  if (!cleanTo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTo)) {
    throw new Error('Please enter a valid recipient email address.');
  }
  if (!cleanSubject || !cleanBody) {
    throw new Error('Subject and message body are required.');
  }

  const transporter = createSmtpTransporter(config);
  try {
    const info = await transporter.sendMail({
      from: config.email,
      to: cleanTo,
      subject: cleanSubject,
      text: cleanBody,
      ...(payload.inReplyTo
        ? {
            inReplyTo: String(payload.inReplyTo).replace(/[\r\n]+/g, '').trim(),
            references: String(payload.inReplyTo).replace(/[\r\n]+/g, '').trim(),
          }
        : {}),
    });
    return { id: info.messageId || `smtp_${Date.now()}` };
  } catch (err: any) {
    throw new Error(formatFriendlyEmailError(err, config.preset));
  } finally {
    transporter.close();
  }
}
