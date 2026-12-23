import fs from 'fs';
import path from 'path';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type WASocket,
} from '@whiskeysockets/baileys';

export type WhatsAppQrConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'qr_ready'
  | 'pairing_code_ready'
  | 'connected';

export interface IncomingWhatsAppQrMessage {
  tenantId: string;
  messageId: string;
  fromPhone: string;
  replyJid: string;
  senderName: string;
  textBody: string;
}

export interface WhatsAppQrPublicState {
  status: WhatsAppQrConnectionStatus;
  connected: boolean;
  qrDataUrl: string | null;
  qrUpdatedAt: string | null;
  pairingCode: string | null;
  phoneNumber: string;
  displayName: string;
  lastError: string | null;
}

interface TenantSession {
  tenantId: string;
  sock: WASocket | null;
  status: WhatsAppQrConnectionStatus;
  qrDataUrl: string | null;
  qrUpdatedAt: string | null;
  pairingCode: string | null;
  phoneNumber: string;
  displayName: string;
  lastError: string | null;
  reconnectAttempts: number;
  manualDisconnect: boolean;
  isPairingMode: 'qr' | 'code';
  pendingCredsSave: Promise<void>;
  onIncoming?: (msg: IncomingWhatsAppQrMessage) => Promise<void> | void;
  readyWaiters: Array<() => void>;
}

const sessions = new Map<string, TenantSession>();
const silentLogger = pino({ level: 'silent' });

function sanitizeTenantDir(tenantId: string): string {
  const clean = String(tenantId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  return clean || 'default';
}

function getAuthDir(tenantId: string): string {
  const dir = path.join(
    process.cwd(),
    '.atelier_tenants',
    sanitizeTenantDir(tenantId),
    'whatsapp_qr_auth'
  );
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function hasSavedCredentials(tenantId: string): boolean {
  const credsPath = path.join(
    process.cwd(),
    '.atelier_tenants',
    sanitizeTenantDir(tenantId),
    'whatsapp_qr_auth',
    'creds.json'
  );
  if (!fs.existsSync(credsPath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
    return Boolean(parsed?.registered || parsed?.me?.id);
  } catch {
    return false;
  }
}

function clearSavedCredentials(tenantId: string): void {
  const dir = path.join(
    process.cwd(),
    '.atelier_tenants',
    sanitizeTenantDir(tenantId),
    'whatsapp_qr_auth'
  );
  try {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // ignore cleanup errors
  }
}

function formatPhoneFromJid(jid: string | undefined): string {
  if (!jid) return '';
  const base = jid.split('@')[0].split(':')[0].replace(/[^\d]/g, '');
  return base ? `+${base}` : '';
}

function formatPairingCode(raw: string): string {
  const clean = String(raw || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

function extractMessageText(message: any): string {
  if (!message) return '';
  if (typeof message.conversation === 'string') return message.conversation;
  if (typeof message.extendedTextMessage?.text === 'string') {
    return message.extendedTextMessage.text;
  }
  if (typeof message.imageMessage?.caption === 'string') {
    return message.imageMessage.caption;
  }
  if (typeof message.videoMessage?.caption === 'string') {
    return message.videoMessage.caption;
  }
  if (typeof message.buttonsResponseMessage?.selectedDisplayText === 'string') {
    return message.buttonsResponseMessage.selectedDisplayText;
  }
  if (typeof message.listResponseMessage?.title === 'string') {
    return message.listResponseMessage.title;
  }
  return '';
}

function getOrCreateSessionRecord(tenantId: string): TenantSession {
  let rec = sessions.get(tenantId);
  if (!rec) {
    rec = {
      tenantId,
      sock: null,
      status: 'disconnected',
      qrDataUrl: null,
      qrUpdatedAt: null,
      pairingCode: null,
      phoneNumber: '',
      displayName: '',
      lastError: null,
      reconnectAttempts: 0,
      manualDisconnect: false,
      isPairingMode: 'qr',
      pendingCredsSave: Promise.resolve(),
      readyWaiters: [],
    };
    sessions.set(tenantId, rec);
  }
  return rec;
}

function resolveReadyWaiters(rec: TenantSession) {
  while (rec.readyWaiters.length > 0) {
    const fn = rec.readyWaiters.shift();
    if (fn) fn();
  }
}

export function getWhatsAppQrState(tenantId: string): WhatsAppQrPublicState {
  const rec = getOrCreateSessionRecord(tenantId);
  return {
    status: rec.status,
    connected: rec.status === 'connected',
    qrDataUrl: rec.status === 'qr_ready' ? rec.qrDataUrl : null,
    qrUpdatedAt: rec.qrUpdatedAt,
    pairingCode: rec.status === 'pairing_code_ready' ? rec.pairingCode : null,
    phoneNumber: rec.phoneNumber,
    displayName: rec.displayName,
    lastError: rec.lastError,
  };
}

async function fetchSafeWaVersion(): Promise<[number, number, number] | undefined> {
  try {
    const result = await Promise.race([
      fetchLatestBaileysVersion(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
    if (result && Array.isArray(result.version)) {
      return result.version;
    }
  } catch {
    // fall back to Baileys default version
  }
  return undefined;
}

function closeExistingSocket(rec: TenantSession) {
  if (rec.sock) {
    try {
      rec.sock.ev.removeAllListeners('connection.update');
      rec.sock.ev.removeAllListeners('creds.update');
      rec.sock.ev.removeAllListeners('messages.upsert');
      rec.sock.end(undefined);
    } catch {
      // ignore close errors
    }
    rec.sock = null;
  }
}

async function openSocketForTenant(
  rec: TenantSession,
  options?: { clearIfUnregistered?: boolean; mode?: 'qr' | 'code' }
): Promise<WASocket> {
  closeExistingSocket(rec);

  if (options?.clearIfUnregistered && !hasSavedCredentials(rec.tenantId)) {
    clearSavedCredentials(rec.tenantId);
  }

  rec.manualDisconnect = false;
  rec.status = 'connecting';
  rec.lastError = null;
  if (options?.mode) {
    rec.isPairingMode = options.mode;
  }
  if (rec.isPairingMode === 'qr') {
    rec.pairingCode = null;
  }

  const authDir = getAuthDir(rec.tenantId);
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  const version = await fetchSafeWaVersion();

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, silentLogger),
    },
    logger: silentLogger,
    browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    connectTimeoutMs: 30_000,
    defaultQueryTimeoutMs: 30_000,
    keepAliveIntervalMs: 25_000,
  });

  rec.sock = sock;

  // Serialize creds saves so post-scan restart (515) never races against disk writes
  sock.ev.on('creds.update', () => {
    rec.pendingCredsSave = rec.pendingCredsSave
      .then(() => saveCreds())
      .catch(() => {});
  });

  sock.ev.on('connection.update', async (update) => {
    // Ignore stale events from a previously closed socket
    if (rec.sock !== sock) return;

    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      if (rec.isPairingMode === 'qr') {
        try {
          rec.qrDataUrl = await QRCode.toDataURL(qr, {
            width: 280,
            margin: 2,
            color: { dark: '#0f172a', light: '#ffffff' },
          });
          rec.qrUpdatedAt = new Date().toISOString();
          rec.status = 'qr_ready';
          rec.lastError = null;
          resolveReadyWaiters(rec);
        } catch (err: any) {
          rec.lastError = err?.message || 'Could not render QR code image.';
          resolveReadyWaiters(rec);
        }
      } else {
        // In pairing-code mode, receiving the first QR signal means socket handshake is ready
        resolveReadyWaiters(rec);
      }
    }

    if (connection === 'open') {
      rec.status = 'connected';
      rec.qrDataUrl = null;
      rec.pairingCode = null;
      rec.lastError = null;
      rec.reconnectAttempts = 0;
      rec.phoneNumber = formatPhoneFromJid(sock.user?.id);
      rec.displayName = sock.user?.name || 'WhatsApp';
      console.log(
        `[WhatsApp QR] Connected tenant=${rec.tenantId} phone=${rec.phoneNumber}`
      );
      resolveReadyWaiters(rec);
      return;
    }

    if (connection === 'close') {
      if (rec.manualDisconnect) {
        rec.status = 'disconnected';
        rec.qrDataUrl = null;
        rec.pairingCode = null;
        rec.sock = null;
        resolveReadyWaiters(rec);
        return;
      }

      const errObj = lastDisconnect?.error as any;
      const statusCode = errObj?.output?.statusCode;

      // Wait for any in-flight creds.json write to finish before checking credentials or restarting
      await rec.pendingCredsSave;

      // 515 Restart Required is WhatsApp's normal post-pairing handshake step
      if (statusCode === DisconnectReason.restartRequired) {
        console.log(
          `[WhatsApp] Pairing accepted for tenant=${rec.tenantId}; completing connection handshake.`
        );
        rec.status = 'connecting';
        rec.qrDataUrl = null;
        rec.pairingCode = null;
        rec.lastError = null;
        rec.reconnectAttempts = 0;
        setTimeout(() => {
          if (!rec.manualDisconnect) {
            void openSocketForTenant(rec, { clearIfUnregistered: false });
          }
        }, 600);
        return;
      }

      console.log(
        `[WhatsApp] Session closed tenant=${rec.tenantId} code=${statusCode ?? 'unknown'}`
      );

      // Logged out or explicitly rejected
      if (
        statusCode === DisconnectReason.loggedOut ||
        statusCode === DisconnectReason.badSession ||
        statusCode === DisconnectReason.forbidden
      ) {
        clearSavedCredentials(rec.tenantId);
        rec.status = 'disconnected';
        rec.qrDataUrl = null;
        rec.pairingCode = null;
        rec.phoneNumber = '';
        rec.displayName = '';
        rec.sock = null;
        rec.lastError =
          statusCode === DisconnectReason.loggedOut
            ? 'WhatsApp declined the link attempt (code 401). Try "Link with Phone Code" instead—it works much more reliably on cloud servers.'
            : `WhatsApp session reset (code ${statusCode}). Try linking again with Phone Code or a fresh QR.`;
        resolveReadyWaiters(rec);
        return;
      }

      // Transient drop on a paired session -> retry up to 3 times
      if (hasSavedCredentials(rec.tenantId) && rec.reconnectAttempts < 3) {
        rec.status = 'connecting';
        rec.reconnectAttempts += 1;
        setTimeout(() => {
          if (!rec.manualDisconnect) {
            void openSocketForTenant(rec, { clearIfUnregistered: false });
          }
        }, 1500 * rec.reconnectAttempts);
        return;
      }

      rec.status = 'disconnected';
      rec.qrDataUrl = null;
      rec.pairingCode = null;
      rec.sock = null;
      rec.lastError =
        statusCode === DisconnectReason.timedOut
          ? 'Pairing timed out before completing on your phone. Generate a new code or QR and link within 45 seconds.'
          : `WhatsApp connection closed (code ${statusCode || 'network'}). Try "Link with Phone Code" or refresh the QR.`;
      resolveReadyWaiters(rec);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' || !Array.isArray(messages) || !rec.onIncoming) {
      return;
    }

    for (const msg of messages) {
      if (!msg?.key || msg.key.fromMe) continue;
      const remoteJid = String(msg.key.remoteJid || '');
      if (
        !remoteJid ||
        remoteJid.endsWith('@g.us') ||
        remoteJid === 'status@broadcast'
      ) {
        continue;
      }

      const phoneJid =
        remoteJid.endsWith('@lid') && (msg.key as any).remoteJidAlt
          ? String((msg.key as any).remoteJidAlt)
          : remoteJid;
      const fromPhone = formatPhoneFromJid(phoneJid);
      const textBody = extractMessageText(msg.message).trim();
      if (!fromPhone || !textBody) continue;

      const senderName = String(msg.pushName || '').trim() || `WhatsApp ${fromPhone}`;
      const messageId = String(msg.key.id || `wa_qr_${Date.now()}`);

      try {
        await rec.onIncoming({
          tenantId: rec.tenantId,
          messageId,
          fromPhone,
          replyJid: remoteJid,
          senderName,
          textBody,
        });
      } catch {
        // never crash socket loop on handler errors
      }
    }
  });

  return sock;
}

export async function startWhatsAppQrSession(
  tenantId: string,
  onIncoming: (msg: IncomingWhatsAppQrMessage) => Promise<void> | void,
  forceRestart = false
): Promise<WhatsAppQrPublicState> {
  const rec = getOrCreateSessionRecord(tenantId);
  rec.onIncoming = onIncoming;

  if (rec.status === 'connected' && !forceRestart) {
    return getWhatsAppQrState(tenantId);
  }

  if (
    rec.status === 'qr_ready' &&
    rec.qrDataUrl &&
    rec.qrUpdatedAt &&
    !forceRestart &&
    Date.now() - new Date(rec.qrUpdatedAt).getTime() < 40_000
  ) {
    return getWhatsAppQrState(tenantId);
  }

  const waitForReady = new Promise<void>((resolve) => {
    const timer = setTimeout(() => resolve(), 15_000);
    rec.readyWaiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
  });

  await openSocketForTenant(rec, {
    clearIfUnregistered: true,
    mode: 'qr',
  });

  await waitForReady;
  return getWhatsAppQrState(tenantId);
}

export async function requestWhatsAppPairingCode(
  tenantId: string,
  phoneNumberRaw: string,
  onIncoming: (msg: IncomingWhatsAppQrMessage) => Promise<void> | void
): Promise<WhatsAppQrPublicState & { ok: boolean; error?: string }> {
  const cleanDigits = String(phoneNumberRaw || '').replace(/[^\d]/g, '');
  if (cleanDigits.length < 8 || cleanDigits.length > 15) {
    return {
      ok: false,
      ...getWhatsAppQrState(tenantId),
      error:
        'Enter your full WhatsApp phone number with country code (digits only, e.g. 919876543210 or 13105550199).',
    };
  }

  const rec = getOrCreateSessionRecord(tenantId);
  rec.onIncoming = onIncoming;

  // Always start a clean unregistered pairing socket for pairing code
  clearSavedCredentials(tenantId);

  const waitForHandshake = new Promise<void>((resolve) => {
    const timer = setTimeout(() => resolve(), 6_000);
    rec.readyWaiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
  });

  const sock = await openSocketForTenant(rec, {
    clearIfUnregistered: true,
    mode: 'code',
  });

  await waitForHandshake;

  // Brief settle delay recommended by Baileys before calling requestPairingCode
  await new Promise((r) => setTimeout(r, 1000));

  try {
    const rawCode = await sock.requestPairingCode(cleanDigits);
    rec.pairingCode = formatPairingCode(rawCode);
    rec.status = 'pairing_code_ready';
    rec.lastError = null;
    return {
      ok: true,
      ...getWhatsAppQrState(tenantId),
    };
  } catch (err: any) {
    const msg =
      err?.message ||
      'WhatsApp did not issue a pairing code. Double-check the country code and try again.';
    rec.lastError = msg;
    rec.status = 'disconnected';
    closeExistingSocket(rec);
    return {
      ok: false,
      ...getWhatsAppQrState(tenantId),
      error: msg,
    };
  }
}

export function ensureRestoredIfPaired(
  tenantId: string,
  onIncoming: (msg: IncomingWhatsAppQrMessage) => Promise<void> | void
): void {
  const rec = getOrCreateSessionRecord(tenantId);
  rec.onIncoming = onIncoming;
  if (
    rec.status === 'disconnected' &&
    !rec.manualDisconnect &&
    hasSavedCredentials(tenantId)
  ) {
    void openSocketForTenant(rec, { clearIfUnregistered: false });
  }
}

export async function sendWhatsAppQrMessage(
  tenantId: string,
  toPhoneRaw: string,
  textBody: string,
  overrideJid?: string
): Promise<{ ok: boolean; messageId?: string; to: string; error?: string }> {
  const digits = String(toPhoneRaw || '').replace(/[^\d]/g, '');
  const hasExplicitJid = Boolean(overrideJid && overrideJid.includes('@'));
  if (!hasExplicitJid && digits.length < 7) {
    return {
      ok: false,
      to: toPhoneRaw,
      error: 'Enter a valid phone number with country code (e.g. +13105550199).',
    };
  }

  const rec = getOrCreateSessionRecord(tenantId);
  if (rec.status !== 'connected' || !rec.sock) {
    return {
      ok: false,
      to: digits ? `+${digits}` : toPhoneRaw,
      error: 'WhatsApp is not connected yet. Link your phone first.',
    };
  }

  try {
    const jid = hasExplicitJid ? overrideJid! : `${digits}@s.whatsapp.net`;
    const sent = await rec.sock.sendMessage(jid, {
      text: String(textBody || '').trim().slice(0, 3500),
    });
    return {
      ok: true,
      messageId: sent?.key?.id || `wa_qr_${Date.now()}`,
      to: digits ? `+${digits}` : toPhoneRaw,
    };
  } catch (err: any) {
    return {
      ok: false,
      to: digits ? `+${digits}` : toPhoneRaw,
      error: err?.message || 'Failed to deliver WhatsApp message.',
    };
  }
}

function isSafeExternalMediaUrl(rawUrl: string): boolean {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host === '::1'
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function sendWhatsAppQrMediaMessages(params: {
  tenantId: string;
  toPhoneRaw: string;
  overrideJid?: string;
  images?: Array<{ url: string; caption?: string }>;
  videos?: Array<{ url: string; caption?: string }>;
}): Promise<{
  imagesSent: number;
  videosSent: number;
  fallbackLinks: string[];
}> {
  const digits = String(params.toPhoneRaw || '').replace(/[^\d]/g, '');
  const hasExplicitJid = Boolean(
    params.overrideJid && params.overrideJid.includes('@')
  );
  if (!hasExplicitJid && digits.length < 7) {
    return { imagesSent: 0, videosSent: 0, fallbackLinks: [] };
  }

  const rec = getOrCreateSessionRecord(params.tenantId);
  if (rec.status !== 'connected' || !rec.sock) {
    return { imagesSent: 0, videosSent: 0, fallbackLinks: [] };
  }

  const jid = hasExplicitJid ? params.overrideJid! : `${digits}@s.whatsapp.net`;
  let imagesSent = 0;
  let videosSent = 0;
  const fallbackLinks: string[] = [];

  const images = Array.isArray(params.images) ? params.images.slice(0, 4) : [];
  for (const img of images) {
    if (!img?.url || !isSafeExternalMediaUrl(img.url)) continue;
    try {
      const resp = await fetch(img.url, { signal: AbortSignal.timeout(12_000) });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const arr = await resp.arrayBuffer();
      if (arr.byteLength === 0 || arr.byteLength > 10 * 1024 * 1024) {
        throw new Error('Image exceeds WhatsApp attachment limit');
      }
      const mime = resp.headers.get('content-type')?.split(';')[0] || 'image/jpeg';
      await rec.sock.sendMessage(jid, {
        image: Buffer.from(arr),
        mimetype: mime,
        caption: img.caption ? img.caption.slice(0, 1000) : undefined,
      });
      imagesSent += 1;
    } catch {
      fallbackLinks.push(
        `${img.caption ? `${img.caption}: ` : ''}${img.url}`
      );
    }
  }

  const videos = Array.isArray(params.videos) ? params.videos.slice(0, 2) : [];
  for (const vid of videos) {
    if (!vid?.url || !isSafeExternalMediaUrl(vid.url)) continue;
    try {
      const resp = await fetch(vid.url, { signal: AbortSignal.timeout(20_000) });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const arr = await resp.arrayBuffer();
      if (arr.byteLength === 0 || arr.byteLength > 24 * 1024 * 1024) {
        fallbackLinks.push(
          `${vid.caption ? `${vid.caption}: ` : ''}${vid.url}`
        );
        continue;
      }
      const mime = resp.headers.get('content-type')?.split(';')[0] || 'video/mp4';
      await rec.sock.sendMessage(jid, {
        video: Buffer.from(arr),
        mimetype: mime,
        caption: vid.caption ? vid.caption.slice(0, 1000) : undefined,
      });
      videosSent += 1;
    } catch {
      fallbackLinks.push(
        `${vid.caption ? `${vid.caption}: ` : ''}${vid.url}`
      );
    }
  }

  if (fallbackLinks.length > 0 && rec.sock) {
    try {
      await rec.sock.sendMessage(jid, {
        text: `Property Media Links:\n${fallbackLinks.join('\n')}`.slice(0, 3500),
      });
    } catch {
      // ignore
    }
  }

  return { imagesSent, videosSent, fallbackLinks };
}

export async function disconnectWhatsAppQrSession(
  tenantId: string
): Promise<WhatsAppQrPublicState> {
  const rec = getOrCreateSessionRecord(tenantId);
  rec.manualDisconnect = true;

  if (rec.sock) {
    try {
      await rec.sock.logout();
    } catch {
      // ignore if already closed
    }
    closeExistingSocket(rec);
  }

  clearSavedCredentials(tenantId);
  rec.status = 'disconnected';
  rec.qrDataUrl = null;
  rec.qrUpdatedAt = null;
  rec.pairingCode = null;
  rec.phoneNumber = '';
  rec.displayName = '';
  rec.lastError = null;
  rec.reconnectAttempts = 0;

  return getWhatsAppQrState(tenantId);
}
