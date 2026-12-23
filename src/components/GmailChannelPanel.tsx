import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Mail,
  RefreshCw,
  Search,
  Sparkles,
  Send,
  UserPlus,
  Reply,
  CheckCircle2,
  AlertCircle,
  LogOut,
  Loader2,
  X,
  Inbox,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
} from 'lucide-react';
import { launchNangoConnectFlow } from '../services/nangoClient';
import { ClientLead, PropertyListing } from '../types/brokerage';
import { LlmProviderSettings } from './GuidedOnboardingModal';
import {
  fetchLiveGmailMessages,
  sendGmailMessage,
  LiveGmailMessageSummary,
  getStoredWorkspaceAuth,
} from '../services/googleWorkspace';

type EmailPreset = 'gmail' | 'outlook' | 'zoho' | 'icloud' | 'custom';

interface UniversalEmailStatus {
  connected: boolean;
  email: string;
  preset: EmailPreset;
  messagesTotal: number | null;
}

export type InboxClassCategory = 'LEAD' | 'NORMAL' | 'PROMOTIONAL';

export interface InboxMessageClassification {
  category: InboxClassCategory;
  confidence: number;
  reason: string;
  method?: 'ai' | 'rules';
}

interface UnifiedInboxItem extends LiveGmailMessageSummary {
  messageId?: string;
  classification?: InboxMessageClassification;
}

interface GmailChannelPanelProps {
  googleEmail: string | null;
  googleToken: string | null;
  leads: ClientLead[];
  properties: PropertyListing[];
  llmSettings: LlmProviderSettings;
  onConnectGoogle: () => Promise<void>;
  onDisconnectGoogle: () => Promise<void>;
  onUniversalStatusChange?: (connected: boolean) => void;
  onLeadCaptured: (lead: ClientLead) => void;
  onLogActivity: (entry: {
    title: string;
    detail: string;
    category: 'WEBSITE_LEAD' | 'CHANNEL_DISPATCH' | 'AI_TASK' | 'SYSTEM';
    channelOrTool: string;
  }) => void;
  prefillDraft?: {
    to: string;
    recipientName: string;
    subject: string;
    body: string;
  } | null;
  onClearPrefillDraft?: () => void;
}

const PRESET_OPTIONS: Array<{ id: EmailPreset; label: string }> = [
  { id: 'gmail', label: 'Gmail' },
  { id: 'outlook', label: 'Outlook / 365' },
  { id: 'zoho', label: 'Zoho' },
  { id: 'icloud', label: 'iCloud' },
  { id: 'custom', label: 'Custom Domain' },
];

function getTenantSessionHeaders(): Record<string, string> {
  const token =
    typeof window !== 'undefined'
      ? localStorage.getItem('atelier_license_token_v1') || ''
      : '';
  return token ? { 'X-Tenant-Session': token } : {};
}

function parseFromDisplay(fromHeader: string): { name: string; email: string } {
  const raw = (fromHeader || '').trim();
  const angleMatch = raw.match(/^(.*?)<([^>]+)>$/);
  if (angleMatch) {
    const name = angleMatch[1].replace(/^["'\s]+|["'\s]+$/g, '').trim();
    const email = angleMatch[2].trim();
    return { name: name || email, email };
  }
  const emailMatch = raw.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const email = emailMatch ? emailMatch[0] : '';
  return { name: email ? email.split('@')[0] : raw || 'Unknown', email };
}

function formatShortDate(dateHeader: string): string {
  if (!dateHeader) return '';
  const parsed = new Date(dateHeader);
  if (Number.isNaN(parsed.getTime())) return '';
  const now = new Date();
  const sameDay =
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate();
  return sameDay
    ? parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : parsed.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export const GmailChannelPanel: React.FC<GmailChannelPanelProps> = ({
  googleEmail,
  googleToken,
  leads,
  properties,
  llmSettings,
  onConnectGoogle,
  onDisconnectGoogle,
  onUniversalStatusChange,
  onLeadCaptured,
  onLogActivity,
  prefillDraft,
  onClearPrefillDraft,
}) => {
  const [connectMethod, setConnectMethod] = useState<'google' | 'universal'>(
    'google'
  );

  // Universal Email (IMAP + SMTP) state
  const [universalStatus, setUniversalStatus] =
    useState<UniversalEmailStatus | null>(null);
  const [loadingUniversalStatus, setLoadingUniversalStatus] = useState(true);
  const [preset, setPreset] = useState<EmailPreset>('gmail');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [imapHostInput, setImapHostInput] = useState('');
  const [imapPortInput, setImapPortInput] = useState('993');
  const [smtpHostInput, setSmtpHostInput] = useState('');
  const [smtpPortInput, setSmtpPortInput] = useState('465');
  const [connectingUniversal, setConnectingUniversal] = useState(false);

  // Google OAuth state
  const [connectingGoogle, setConnectingGoogle] = useState(false);
  const [connectingNangoEmail, setConnectingNangoEmail] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSuccess, setAuthSuccess] = useState<string | null>(null);

  // Live inbox state (shared across Universal IMAP & Google OAuth)
  const [messages, setMessages] = useState<UnifiedInboxItem[]>([]);
  const messagesCountRef = useRef(0);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [loadingInbox, setLoadingInbox] = useState(false);
  const [loadingMoreInbox, setLoadingMoreInbox] = useState(false);
  const [inboxError, setInboxError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<
    'ALL' | InboxClassCategory
  >('ALL');
  const [importingId, setImportingId] = useState<string | null>(null);
  const [importedIds, setImportedIds] = useState<Record<string, string>>({});

  // Compose & AI Reply state
  const [toEmail, setToEmail] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [replyThreadId, setReplyThreadId] = useState<string | undefined>(
    undefined
  );
  const [replyMessageId, setReplyMessageId] = useState<string | undefined>(
    undefined
  );
  const [replyContext, setReplyContext] = useState<{
    originalSubject: string;
    originalBody: string;
  } | null>(null);
  const [draftingAi, setDraftingAi] = useState(false);
  const [aiModelLabel, setAiModelLabel] = useState<string | null>(null);

  // Email 24/7 Auto-Reply state
  const [emailAutoReply, setEmailAutoReply] = useState(true);
  const [emailAssistantPrompt, setEmailAssistantPrompt] = useState('');
  const [savingEmailSettings, setSavingEmailSettings] = useState(false);

  // Explicit Confirmation Modal state (required before sending any email)
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [sendNotice, setSendNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const isGoogleConnected = Boolean(googleToken && googleEmail);
  const isUniversalConnected = Boolean(
    universalStatus?.connected && universalStatus?.email
  );
  const activeMode: 'google' | 'universal' | null = isUniversalConnected
    ? 'universal'
    : isGoogleConnected
    ? 'google'
    : null;
  const activeEmail =
    activeMode === 'universal'
      ? universalStatus?.email || ''
      : activeMode === 'google'
      ? googleEmail || ''
      : '';
  const storedGoogleAuth = getStoredWorkspaceAuth();
  const activeMessagesTotal =
    activeMode === 'universal'
      ? universalStatus?.messagesTotal
      : typeof storedGoogleAuth?.messagesTotal === 'number'
      ? storedGoogleAuth.messagesTotal
      : null;

  const fetchUniversalStatus = useCallback(async () => {
    setLoadingUniversalStatus(true);
    try {
      const res = await fetch('/api/universal-email/status', {
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        const next: UniversalEmailStatus = {
          connected: Boolean(data.connected),
          email: data.email || '',
          preset: (data.preset as EmailPreset) || 'gmail',
          messagesTotal:
            typeof data.messagesTotal === 'number' ? data.messagesTotal : null,
        };
        setUniversalStatus(next);
        if (typeof data.autoReplyEnabled === 'boolean') {
          setEmailAutoReply(data.autoReplyEnabled);
        }
        if (typeof data.assistantPrompt === 'string') {
          setEmailAssistantPrompt(data.assistantPrompt);
        }
        onUniversalStatusChange?.(next.connected);
      }
    } catch {
      // keep previous state
    } finally {
      setLoadingUniversalStatus(false);
    }
  }, [onUniversalStatusChange]);

  useEffect(() => {
    void fetchUniversalStatus();
    const handleNangoUpdate = () => {
      void fetchUniversalStatus();
    };
    window.addEventListener('atelier:nango-connections-updated', handleNangoUpdate);
    return () => {
      window.removeEventListener('atelier:nango-connections-updated', handleNangoUpdate);
    };
  }, [fetchUniversalStatus]);

  // Apply prefilled draft when navigating from Website Lead Form match result
  useEffect(() => {
    if (!prefillDraft) return;
    setToEmail(prefillDraft.to);
    setRecipientName(prefillDraft.recipientName);
    setSubject(prefillDraft.subject);
    setBody(prefillDraft.body);
    setReplyThreadId(undefined);
    setReplyMessageId(undefined);
    setReplyContext(null);
    setSendNotice(null);
    onClearPrefillDraft?.();
  }, [prefillDraft, onClearPrefillDraft]);

  const loadInbox = useCallback(
    async (customQuery?: string, options?: { silent?: boolean; forceRefresh?: boolean }) => {
      if (!activeMode) return;
      const isSilent = Boolean(options?.silent);
      if (!isSilent) {
        setLoadingInbox(true);
        setInboxError(null);
      }
      try {
        const q = (customQuery ?? searchQuery).trim();
        if (activeMode === 'universal') {
          const params = new URLSearchParams({ limit: '35' });
          if (q) params.set('q', q);
          if (options?.forceRefresh) params.set('refresh', '1');
          const res = await fetch(`/api/universal-email/inbox?${params.toString()}`, {
            credentials: 'include',
            headers: getTenantSessionHeaders(),
          });
          const data = await res.json();
          if (!res.ok || !data.ok) {
            throw new Error(data.error || 'Could not load inbox messages.');
          }
          const list = Array.isArray(data.messages) ? data.messages : [];
          messagesCountRef.current = list.length;
          setMessages(list);
          setNextPageToken(data.nextPageToken ? String(data.nextPageToken) : null);
          if (data.rateLimited && data.retryAfterSec) {
            setInboxError(
              `Showing cached emails while Gmail rate limit resets (${data.retryAfterSec}s).`
            );
          } else {
            setInboxError(null);
          }
          if (typeof data.messagesTotal === 'number') {
            setUniversalStatus((prev) =>
              prev ? { ...prev, messagesTotal: data.messagesTotal } : prev
            );
          }
        } else if (googleToken) {
          const items = await fetchLiveGmailMessages(
            googleToken,
            35,
            q || 'in:inbox'
          );
          let enriched: UnifiedInboxItem[] = items;
          try {
            const clsResp = await fetch('/api/ai/classify-messages', {
              method: 'POST',
              credentials: 'include',
              headers: {
                'Content-Type': 'application/json',
                'X-LLM-Provider': llmSettings.provider || '',
                'X-LLM-Model': llmSettings.model || '',
                'X-LLM-API-Key': llmSettings.apiKey || '',
                'X-LLM-Base-Url': llmSettings.baseUrl || '',
                ...getTenantSessionHeaders(),
              },
              body: JSON.stringify({
                items: items.map((m) => ({
                  id: m.id,
                  channel: 'email',
                  from: m.from,
                  subject: m.subject,
                  body: m.snippet,
                })),
              }),
            });
            const clsData = await clsResp.json().catch(() => null);
            if (clsResp.ok && clsData?.ok && Array.isArray(clsData.classifications)) {
              enriched = items.map((m, idx) => ({
                ...m,
                classification: clsData.classifications[idx],
              }));
            }
          } catch {
            // non-fatal if classification endpoint is temporarily unavailable
          }
          messagesCountRef.current = enriched.length;
          setMessages(enriched);
          setNextPageToken(null);
          setInboxError(null);
        }
      } catch (err: any) {
        if (!isSilent || messagesCountRef.current === 0) {
          setInboxError(
            err?.message || 'Could not load inbox messages. Try refreshing.'
          );
        }
      } finally {
        if (!isSilent) {
          setLoadingInbox(false);
        }
      }
    },
    [
      activeMode,
      googleToken,
      searchQuery,
      llmSettings.provider,
      llmSettings.model,
      llmSettings.apiKey,
      llmSettings.baseUrl,
    ]
  );

  const loadMoreInbox = useCallback(async () => {
    if (activeMode !== 'universal' || !nextPageToken || loadingMoreInbox) return;
    setLoadingMoreInbox(true);
    try {
      const q = searchQuery.trim();
      const params = new URLSearchParams({
        limit: '35',
        pageToken: nextPageToken,
      });
      if (q) params.set('q', q);
      const res = await fetch(`/api/universal-email/inbox?${params.toString()}`, {
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      const data = await res.json();
      if (res.ok && data.ok && Array.isArray(data.messages)) {
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const extra = data.messages.filter((m: UnifiedInboxItem) => !existingIds.has(m.id));
          return [...prev, ...extra];
        });
        setNextPageToken(data.nextPageToken ? String(data.nextPageToken) : null);
      }
    } catch {
      // ignore transient pagination error
    } finally {
      setLoadingMoreInbox(false);
    }
  }, [activeMode, nextPageToken, loadingMoreInbox, searchQuery]);

  useEffect(() => {
    if (activeMode) {
      void loadInbox('');
      const handleAutopilotSync = () => {
        void loadInbox(undefined, { silent: true });
      };
      const timer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        void loadInbox(undefined, { silent: true });
      }, 20000);
      window.addEventListener('atelier:autopilot-synced', handleAutopilotSync);
      return () => {
        clearInterval(timer);
        window.removeEventListener('atelier:autopilot-synced', handleAutopilotSync);
      };
    } else {
      setMessages([]);
      setNextPageToken(null);
    }
  }, [activeMode, loadInbox]);

  const saveEmailAutomationSettings = async (
    nextAutoReply: boolean,
    nextPrompt?: string
  ) => {
    setSavingEmailSettings(true);
    try {
      const res = await fetch('/api/universal-email/settings', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          autoReplyEnabled: nextAutoReply,
          assistantPrompt:
            typeof nextPrompt === 'string' ? nextPrompt : emailAssistantPrompt,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setEmailAutoReply(Boolean(data.autoReplyEnabled));
      }
    } catch {
      // ignore transient error
    } finally {
      setSavingEmailSettings(false);
    }
  };

  const handleConnectUniversalEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnectingUniversal(true);
    setAuthError(null);
    setAuthSuccess(null);
    try {
      const res = await fetch('/api/universal-email/connect', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          preset,
          email: emailInput.trim(),
          password: passwordInput,
          ...(preset === 'custom'
            ? {
                imapHost: imapHostInput.trim(),
                imapPort: Number(imapPortInput) || 993,
                smtpHost: smtpHostInput.trim(),
                smtpPort: Number(smtpPortInput) || 465,
              }
            : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not connect mailbox.');
      }

      setPasswordInput('');
      setUniversalStatus({
        connected: true,
        email: data.email,
        preset: (data.preset as EmailPreset) || preset,
        messagesTotal:
          typeof data.messagesTotal === 'number' ? data.messagesTotal : null,
      });
      onUniversalStatusChange?.(true);
      setAuthSuccess(`Connected ${data.email} via encrypted IMAP & SMTP.`);
      onLogActivity({
        title: `Email Connected: ${data.email}`,
        detail: `Verified live inbox (${data.messagesTotal ?? 0} messages) and outgoing SMTP.`,
        category: 'SYSTEM',
        channelOrTool: 'Email (IMAP/SMTP)',
      });
    } catch (err: any) {
      setAuthError(
        err?.message || 'Could not verify email settings. Please try again.'
      );
    } finally {
      setConnectingUniversal(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setConnectingGoogle(true);
    setAuthError(null);
    setAuthSuccess(null);
    try {
      await onConnectGoogle();
    } catch (err: any) {
      setAuthError(
        err?.message ||
          'Google Sign-In was cancelled or could not complete. Please try again.'
      );
    } finally {
      setConnectingGoogle(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setAuthError(null);
    setAuthSuccess(null);
    try {
      if (activeMode === 'universal') {
        await fetch('/api/universal-email/disconnect', {
          method: 'POST',
          credentials: 'include',
          headers: getTenantSessionHeaders(),
        });
        setUniversalStatus({
          connected: false,
          email: '',
          preset: 'gmail',
          messagesTotal: null,
        });
        onUniversalStatusChange?.(false);
      } else if (activeMode === 'google') {
        await onDisconnectGoogle();
      }
      window.dispatchEvent(new CustomEvent('atelier:nango-connections-updated'));
      setMessages([]);
    } finally {
      setDisconnecting(false);
    }
  };

  const handleImportEmailAsLead = async (msg: UnifiedInboxItem) => {
    setImportingId(msg.id);
    setInboxError(null);
    try {
      const res = await fetch('/api/gmail/import-lead', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-LLM-Provider': llmSettings.provider || '',
          'X-LLM-Model': llmSettings.model || '',
          'X-LLM-API-Key': llmSettings.apiKey || '',
          'X-LLM-Base-Url': llmSettings.baseUrl || '',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          from: msg.from,
          subject: msg.subject,
          snippet: msg.snippet,
          properties,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not import email as CRM lead.');
      }
      if (data.lead) {
        onLeadCaptured(data.lead as ClientLead);
      }
      const label = data.alreadyExisted
        ? `Updated (${data.qualification?.score ?? 0}/100)`
        : `Added to Leads (${data.qualification?.score ?? 0}/100)`;
      setImportedIds((prev) => ({ ...prev, [msg.id]: label }));
      onLogActivity({
        title: `Email Lead Captured: ${data.lead?.name || msg.from}`,
        detail: `${msg.subject} · Matched ${
          data.qualification?.matchedProperties?.length || 0
        } properties.`,
        category: 'WEBSITE_LEAD',
        channelOrTool: 'Email',
      });
    } catch (err: any) {
      setInboxError(err?.message || 'Failed to import lead from email.');
    } finally {
      setImportingId(null);
    }
  };

  const generateAiEmailDraft = async (params: {
    to: string;
    name: string;
    originalSubject: string;
    originalBody: string;
    promptNote?: string;
  }) => {
    setDraftingAi(true);
    setSendNotice(null);
    setAiModelLabel(null);
    try {
      const res = await fetch('/api/gmail/draft-reply', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-LLM-Provider': llmSettings.provider || '',
          'X-LLM-Model': llmSettings.model || '',
          'X-LLM-API-Key': llmSettings.apiKey || '',
          'X-LLM-Base-Url': llmSettings.baseUrl || '',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          recipientEmail: params.to,
          recipientName: params.name,
          originalSubject: params.originalSubject,
          originalBody: params.originalBody,
          promptNote: params.promptNote || '',
          properties,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not generate AI email draft.');
      }
      if (data.subject) setSubject(data.subject);
      if (data.body) setBody(data.body);
      if (data.usedAiModel) setAiModelLabel(data.usedAiModel);
    } catch (err: any) {
      setSendNotice({
        type: 'error',
        text: err?.message || 'Could not draft reply right now.',
      });
    } finally {
      setDraftingAi(false);
    }
  };

  const handleReplyToEmailWithAi = (msg: UnifiedInboxItem) => {
    const sender = parseFromDisplay(msg.from);
    setToEmail(sender.email);
    setRecipientName(sender.name);
    setReplyThreadId(msg.threadId);
    setReplyMessageId(msg.messageId);
    setReplyContext({
      originalSubject: msg.subject,
      originalBody: msg.snippet,
    });
    const nextSubject = msg.subject.toLowerCase().startsWith('re:')
      ? msg.subject
      : `Re: ${msg.subject}`;
    setSubject(nextSubject);
    void generateAiEmailDraft({
      to: sender.email,
      name: sender.name,
      originalSubject: msg.subject,
      originalBody: msg.snippet,
    });
  };

  const handleDraftComposeWithAi = () => {
    const matchedLead = leads.find(
      (l) =>
        toEmail.trim() &&
        l.email.trim().toLowerCase() === toEmail.trim().toLowerCase()
    );
    void generateAiEmailDraft({
      to: toEmail.trim(),
      name: recipientName || matchedLead?.name || '',
      originalSubject: replyContext?.originalSubject || subject.trim(),
      originalBody:
        replyContext?.originalBody ||
        (matchedLead
          ? `Budget: ${matchedLead.budget}. Interest: ${matchedLead.propertyInterest}. Timeline: ${matchedLead.timeline}.`
          : ''),
      promptNote: body.trim(),
    });
  };

  const handleReviewBeforeSend = (e: React.FormEvent) => {
    e.preventDefault();
    setSendNotice(null);
    if (!activeMode) {
      setSendNotice({
        type: 'error',
        text: 'Connect an email account first before sending.',
      });
      return;
    }
    if (!toEmail.trim() || !toEmail.includes('@')) {
      setSendNotice({
        type: 'error',
        text: 'Enter a valid recipient email address.',
      });
      return;
    }
    if (!subject.trim() || !body.trim()) {
      setSendNotice({
        type: 'error',
        text: 'Both subject and message body are required.',
      });
      return;
    }
    setConfirmOpen(true);
  };

  const handleConfirmAndSendEmail = async () => {
    if (!activeMode) return;
    setSendingEmail(true);
    setSendNotice(null);
    try {
      let sentId = '';
      if (activeMode === 'universal') {
        const res = await fetch('/api/universal-email/send', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...getTenantSessionHeaders(),
          },
          body: JSON.stringify({
            to: toEmail.trim(),
            subject: subject.trim(),
            body: body.trim(),
            inReplyTo: replyMessageId,
            threadId: replyThreadId,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || 'Could not send email.');
        }
        sentId = data.id || 'sent';
      } else if (googleToken) {
        const sent = await sendGmailMessage({
          accessToken: googleToken,
          to: toEmail.trim(),
          subject: subject.trim(),
          body: body.trim(),
          threadId: replyThreadId,
        });
        sentId = sent.id;
      }

      setConfirmOpen(false);
      setSendNotice({
        type: 'success',
        text: `Sent to ${toEmail.trim()} from ${activeEmail} (ID: ${sentId}).`,
      });
      onLogActivity({
        title: `Email Sent to ${toEmail.trim()}`,
        detail: `Subject: "${subject.trim()}" via ${activeEmail}`,
        category: 'CHANNEL_DISPATCH',
        channelOrTool: activeMode === 'universal' ? 'Email (SMTP)' : 'Gmail',
      });
      setBody('');
      setReplyThreadId(undefined);
      setReplyMessageId(undefined);
      setReplyContext(null);
    } catch (err: any) {
      setConfirmOpen(false);
      setSendNotice({
        type: 'error',
        text: err?.message || 'Failed to send email.',
      });
    } finally {
      setSendingEmail(false);
    }
  };

  const leadsWithEmail = leads.filter(
    (l) => l.email && l.email.includes('@') && l.email !== 'Not provided'
  );

  return (
    <div className="space-y-6">
      {/* Connection Card */}
      <div className="bg-white border border-zinc-200/80 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-zinc-950">
              Connect Email &amp; Gmail
            </h2>
            <p className="text-xs text-zinc-500">
              Connect any Gmail, Outlook, Zoho, iCloud, or brokerage email
              immediately—read buyer inquiries, import CRM leads, and send AI
              replies.
            </p>
          </div>

          {activeMode ? (
            <div className="flex flex-wrap items-center gap-3 self-start sm:self-auto">
              <div className="text-right">
                <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{activeEmail}</span>
                </div>
                <div className="text-[11px] text-zinc-500 tabular-nums">
                  {activeMode === 'universal'
                    ? 'IMAP & SMTP'
                    : 'Google Sign-In'}
                  {typeof activeMessagesTotal === 'number'
                    ? ` · ${activeMessagesTotal.toLocaleString()} inbox messages`
                    : ''}
                </div>
              </div>
              <button
                type="button"
                disabled={disconnecting}
                onClick={handleDisconnect}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:text-rose-700 hover:border-rose-200 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                {disconnecting ? 'Disconnecting...' : 'Disconnect'}
              </button>
            </div>
          ) : loadingUniversalStatus ? (
            <span className="text-xs text-zinc-500">Checking mailbox...</span>
          ) : (
            <div className="inline-flex rounded-lg bg-zinc-100 p-1 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => {
                  setConnectMethod('google');
                  setAuthError(null);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  connectMethod === 'google'
                    ? 'bg-white text-zinc-950 border border-zinc-200/70'
                    : 'text-zinc-600 hover:text-zinc-950'
                }`}
              >
                1-Click Gmail (Nango)
              </button>
              <button
                type="button"
                onClick={() => {
                  setConnectMethod('universal');
                  setAuthError(null);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  connectMethod === 'universal'
                    ? 'bg-white text-zinc-950 border border-zinc-200/70'
                    : 'text-zinc-600 hover:text-zinc-950'
                }`}
              >
                Email Password / IMAP
              </button>
            </div>
          )}
        </div>

        {/* Disconnected Setup Body */}
        {!activeMode && !loadingUniversalStatus && (
          <div className="border-t border-zinc-100 pt-5">
            {connectMethod === 'universal' ? (
              <form
                onSubmit={handleConnectUniversalEmail}
                className="space-y-4"
              >
                {/* Provider Preset Selector */}
                <div className="flex flex-wrap items-center gap-2">
                  {PRESET_OPTIONS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setPreset(item.id);
                        setAuthError(null);
                      }}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        preset === item.id
                          ? 'border-zinc-950 bg-zinc-950 text-white'
                          : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {/* Email & Password Row */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Email Address
                    </label>
                    <input
                      type="email"
                      required
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      placeholder={
                        preset === 'gmail'
                          ? 'yourname@gmail.com'
                          : 'agent@yourbrokerage.com'
                      }
                      className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      {preset === 'gmail'
                        ? '16-Digit Gmail App Password'
                        : 'Email Password or App Password'}
                    </label>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        value={passwordInput}
                        onChange={(e) => setPasswordInput(e.target.value)}
                        placeholder={
                          preset === 'gmail'
                            ? 'xxxx xxxx xxxx xxxx'
                            : 'Enter password or app password'
                        }
                        className="w-full rounded-xl border border-slate-300 bg-white pl-3.5 pr-9 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                        aria-label={
                          showPassword ? 'Hide password' : 'Show password'
                        }
                      >
                        {showPassword ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Custom Domain IMAP/SMTP Fields */}
                {preset === 'custom' && (
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-1">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        IMAP Server (Incoming)
                      </label>
                      <input
                        type="text"
                        required
                        value={imapHostInput}
                        onChange={(e) => setImapHostInput(e.target.value)}
                        placeholder="imap.yourbrokerage.com"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        IMAP Port (TLS)
                      </label>
                      <input
                        type="number"
                        required
                        value={imapPortInput}
                        onChange={(e) => setImapPortInput(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                    <div className="hidden sm:block" />

                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        SMTP Server (Outgoing)
                      </label>
                      <input
                        type="text"
                        required
                        value={smtpHostInput}
                        onChange={(e) => setSmtpHostInput(e.target.value)}
                        placeholder="smtp.yourbrokerage.com"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        SMTP Port
                      </label>
                      <select
                        value={smtpPortInput}
                        onChange={(e) => setSmtpPortInput(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      >
                        <option value="465">465 (SSL/TLS)</option>
                        <option value="587">587 (STARTTLS)</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* Help + Submit Row */}
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1">
                  <p className="text-xs text-slate-500">
                    {preset === 'gmail'
                      ? 'Use your Gmail address and a 16-digit Gmail App Password to connect your mailbox.'
                      : 'Credentials are verified live and encrypted per workspace.'}
                  </p>

                  <button
                    type="submit"
                    disabled={connectingUniversal}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {connectingUniversal ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Verifying Mailbox...
                      </>
                    ) : (
                      <>
                        <KeyRound className="w-3.5 h-3.5" />
                        Verify &amp; Connect Mailbox
                      </>
                    )}
                  </button>
                </div>
              </form>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <p className="text-xs text-zinc-500 max-w-xl leading-relaxed">
                  Sign in once with your Gmail account via Nango to read buyer
                  inquiries, import CRM leads, and send AI replies.
                </p>
                <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto shrink-0">
                  <button
                    type="button"
                    disabled={connectingNangoEmail || connectingGoogle}
                    onClick={async () => {
                      setConnectingNangoEmail(true);
                      setAuthError(null);
                      setAuthSuccess(null);
                      try {
                        const res = await launchNangoConnectFlow({
                          purpose: 'channel',
                          providerConfigKey: 'google-mail',
                        });
                        setAuthSuccess(
                          `Connected ${res?.connection?.accountHandle || 'Gmail'} via Nango.`
                        );
                        await fetchUniversalStatus();
                        onUniversalStatusChange?.(true);
                        window.dispatchEvent(
                          new CustomEvent('atelier:nango-connections-updated')
                        );
                        onLogActivity({
                          title: 'Gmail Connected via Nango',
                          detail: `Authorized ${res?.connection?.accountHandle || 'mailbox'} via Nango.`,
                          category: 'SYSTEM',
                          channelOrTool: 'Gmail',
                        });
                      } catch (err: any) {
                        setAuthError(
                          err?.message || 'Gmail connection failed.'
                        );
                      } finally {
                        setConnectingNangoEmail(false);
                      }
                    }}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {connectingNangoEmail ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Link2 className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {connectingNangoEmail
                        ? 'Connecting Gmail...'
                        : 'Connect Gmail via Nango'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={connectingGoogle || connectingNangoEmail}
                    onClick={handleGoogleSignIn}
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {connectingGoogle ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Mail className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {connectingGoogle
                        ? 'Signing in...'
                        : 'Google Sign-In'}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {activeMode && (
          <div className="pt-4 border-t border-zinc-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2.5 text-xs text-zinc-700 cursor-pointer">
              <input
                type="checkbox"
                checked={emailAutoReply}
                disabled={savingEmailSettings}
                onChange={(e) => {
                  const v = e.target.checked;
                  setEmailAutoReply(v);
                  void saveEmailAutomationSettings(v);
                }}
                className="h-4 w-4 rounded border-zinc-300 accent-zinc-950"
              />
              <span>
                <strong className="font-medium text-zinc-900">
                  24/7 Email Auto-Reply
                </strong>{' '}
                — automatically capture buyer emails into CRM &amp; send AI replies
              </span>
            </label>
            <div className="flex items-center gap-2 flex-1 sm:max-w-sm">
              <input
                type="text"
                value={emailAssistantPrompt}
                onChange={(e) => setEmailAssistantPrompt(e.target.value)}
                placeholder="Optional reply instructions (e.g. offer tour times)..."
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-2.5 py-1.5 text-xs text-zinc-800 placeholder:text-zinc-400 focus:bg-white focus:border-zinc-900 focus:outline-none"
              />
              <button
                type="button"
                disabled={savingEmailSettings}
                onClick={() =>
                  void saveEmailAutomationSettings(
                    emailAutoReply,
                    emailAssistantPrompt
                  )
                }
                className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {savingEmailSettings ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        )}

        {authError && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{authError}</span>
          </div>
        )}

        {authSuccess && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-700 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{authSuccess}</span>
          </div>
        )}
      </div>

      {/* Main Split: Inbox (Left 7) + Compose / AI Reply (Right 5) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Live Inbox */}
        <div className="lg:col-span-7 bg-white border border-zinc-200/80 rounded-xl p-6 flex flex-col space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 pb-4">
            <div>
              <h3 className="text-base font-semibold text-zinc-950">
                Live Inbox
              </h3>
              <p className="text-xs text-zinc-500 mt-0.5">
                Turn any buyer email into a CRM lead or draft an AI property
                reply in one click.
              </p>
            </div>
            {activeMode && (
              <button
                type="button"
                disabled={loadingInbox}
                onClick={() => void loadInbox(undefined, { forceRefresh: true })}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loadingInbox ? 'animate-spin' : ''}`}
                />
                Refresh
              </button>
            )}
          </div>

          {activeMode && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadInbox(searchQuery, { forceRefresh: true });
              }}
              className="flex items-center gap-2"
            >
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter inbox (e.g. property, viewing, villa, inquiry)..."
                  className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] pl-8 pr-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 focus:bg-white focus:border-zinc-900 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={loadingInbox}
                className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Search
              </button>
            </form>
          )}

          {activeMode && messages.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-100 pb-3">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'LEAD', label: 'Leads' },
                  { id: 'NORMAL', label: 'Daily Messages' },
                  { id: 'PROMOTIONAL', label: 'Promotional' },
                ] as const
              ).map((tab) => {
                const count =
                  tab.id === 'ALL'
                    ? messages.length
                    : messages.filter(
                        (m) => m.classification?.category === tab.id
                      ).length;
                const active = categoryFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCategoryFilter(tab.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'border-zinc-950 bg-zinc-950 text-white'
                        : 'border-zinc-200 bg-[#FAF9F7] text-zinc-700 hover:bg-zinc-100'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`font-mono text-[10px] tabular-nums ${
                        active ? 'text-zinc-300' : 'text-zinc-500'
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {inboxError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 flex items-center gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{inboxError}</span>
            </div>
          )}

          {!activeMode ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4">
              <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mb-3">
                <Mail className="w-5 h-5" />
              </div>
              <p className="text-sm font-medium text-slate-800">
                No email account connected yet
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-sm">
                Connect any Gmail, Outlook, or brokerage mailbox above to read
                buyer inquiries, import leads, and send AI replies.
              </p>
            </div>
          ) : loadingInbox && messages.length === 0 ? (
            <div className="flex-1 flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading your live inbox...</span>
            </div>
          ) : messages.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4">
              <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mb-3">
                <Inbox className="w-5 h-5" />
              </div>
              <p className="text-sm font-medium text-slate-800">
                No matching emails found
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Try clearing your search filter or click Refresh.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[540px] overflow-y-auto pr-1">
              {(() => {
                const filteredMessages =
                  categoryFilter === 'ALL'
                    ? messages
                    : messages.filter(
                        (m) => m.classification?.category === categoryFilter
                      );
                if (filteredMessages.length === 0) {
                  return (
                    <div className="py-10 text-center text-xs text-zinc-500">
                      No{' '}
                      {categoryFilter === 'LEAD'
                        ? 'lead emails'
                        : categoryFilter === 'NORMAL'
                        ? 'daily messages'
                        : 'promotional emails'}{' '}
                      in this inbox view.
                    </div>
                  );
                }
                return filteredMessages.map((msg) => {
                  const sender = parseFromDisplay(msg.from);
                  const importedLabel = importedIds[msg.id];
                  const isImporting = importingId === msg.id;
                  const cls = msg.classification;
                  const clsLabel =
                    cls?.category === 'LEAD'
                      ? 'Lead'
                      : cls?.category === 'PROMOTIONAL'
                      ? 'Promotional'
                      : cls?.category === 'NORMAL'
                      ? 'Daily Message'
                      : null;
                  const clsBadgeStyle =
                    cls?.category === 'LEAD'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : cls?.category === 'PROMOTIONAL'
                      ? 'border-amber-200 bg-amber-50 text-amber-800'
                      : 'border-zinc-200 bg-zinc-100 text-zinc-600';

                  return (
                    <div
                      key={msg.id}
                      className="rounded-lg border border-zinc-200/80 p-3.5 hover:border-zinc-300 transition-colors space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-zinc-950 truncate">
                              {sender.name}
                            </span>
                            {clsLabel && (
                              <span
                                title={cls?.reason || ''}
                                className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider shrink-0 ${clsBadgeStyle}`}
                              >
                                {clsLabel}
                              </span>
                            )}
                            {sender.email && sender.email !== sender.name && (
                              <span className="text-[11px] text-zinc-500 truncate">
                                {sender.email}
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-medium text-zinc-800 mt-0.5 truncate">
                            {msg.subject}
                          </div>
                        </div>
                        <span className="text-[11px] font-mono text-zinc-400 tabular-nums shrink-0">
                          {formatShortDate(msg.date)}
                        </span>
                      </div>

                      {msg.snippet && (
                        <p className="text-xs text-zinc-600 line-clamp-2 leading-relaxed">
                          {msg.snippet}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={isImporting}
                          onClick={() => void handleImportEmailAsLead(msg)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                        >
                          {isImporting ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : importedLabel ? (
                            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <UserPlus className="w-3 h-3" />
                          )}
                          {importedLabel || 'Import as Lead'}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleReplyToEmailWithAi(msg)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-950 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-zinc-800 whitespace-nowrap cursor-pointer"
                        >
                          <Reply className="w-3 h-3" />
                          Reply with AI
                        </button>
                      </div>
                    </div>
                  );
                });
              })()}

              {nextPageToken && activeMode === 'universal' && (
                <div className="pt-1 flex justify-center">
                  <button
                    type="button"
                    disabled={loadingMoreInbox}
                    onClick={() => void loadMoreInbox()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    {loadingMoreInbox ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : null}
                    {loadingMoreInbox ? 'Loading more...' : 'Load More Messages'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: Compose & AI Reply */}
        <form
          onSubmit={handleReviewBeforeSend}
          className="lg:col-span-5 bg-white border border-zinc-200/80 rounded-xl p-6 flex flex-col justify-between gap-4"
        >
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2 border-b border-zinc-100 pb-4">
              <div>
                <h3 className="text-base font-semibold text-zinc-950">
                  Compose &amp; Reply
                </h3>
                <p className="text-xs text-zinc-500 mt-0.5">
                  Draft with AI using your live listings, then confirm before
                  sending.
                </p>
              </div>
              {aiModelLabel && (
                <span className="text-[11px] text-zinc-500 shrink-0">
                  {aiModelLabel}
                </span>
              )}
            </div>

            {leadsWithEmail.length > 0 && (
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                  Quick Fill from CRM Lead (optional)
                </label>
                <select
                  defaultValue=""
                  onChange={(e) => {
                    const lead = leadsWithEmail.find(
                      (l) => l.id === e.target.value
                    );
                    if (!lead) return;
                    setToEmail(lead.email);
                    setRecipientName(lead.name);
                    setReplyThreadId(undefined);
                    setReplyMessageId(undefined);
                    setReplyContext(null);
                    setSubject(
                      `Property Options for ${
                        lead.propertyInterest || 'Your Search'
                      }`
                    );
                  }}
                  className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-800 focus:bg-white focus:border-zinc-900 focus:outline-none"
                >
                  <option value="">Select a lead...</option>
                  {leadsWithEmail.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.email})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                To
              </label>
              <input
                type="email"
                required
                value={toEmail}
                onChange={(e) => setToEmail(e.target.value)}
                placeholder="buyer@example.com"
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3.5 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 focus:bg-white focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                Subject
              </label>
              <input
                type="text"
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Re: Private Viewing & Shortlisted Homes"
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3.5 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 focus:bg-white focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-medium text-zinc-700">
                  Message
                </label>
                <button
                  type="button"
                  disabled={draftingAi}
                  onClick={handleDraftComposeWithAi}
                  className="inline-flex items-center gap-1 text-xs font-medium text-zinc-700 hover:text-zinc-950 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {draftingAi ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  {draftingAi ? 'Drafting...' : 'AI Draft'}
                </button>
              </div>
              <textarea
                rows={8}
                required
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Write your email, or type a quick note (e.g. 'suggest 2 villas and offer Saturday tour') and click AI Draft..."
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] p-3 text-xs text-zinc-900 leading-relaxed placeholder:text-zinc-400 focus:bg-white focus:border-zinc-900 focus:outline-none resize-y"
              />
            </div>
          </div>

          <div className="space-y-3">
            {sendNotice && (
              <div
                className={`rounded-lg px-3 py-2 text-xs flex items-center gap-2 ${
                  sendNotice.type === 'success'
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                }`}
              >
                {sendNotice.type === 'success' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{sendNotice.text}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={!activeMode || sendingEmail}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              {activeMode ? 'Review & Send Email' : 'Connect Email First'}
            </button>
          </div>
        </form>
      </div>

      {/* Explicit Confirmation Modal (Mandatory before sending any email) */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 bg-zinc-950/60 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="email-confirm-title"
        >
          <div className="w-full max-w-lg rounded-xl bg-white border border-zinc-200/80 shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-200/80">
              <h3
                id="email-confirm-title"
                className="font-serif text-lg font-medium text-zinc-950"
              >
                Confirm Email Delivery
              </h3>
              <button
                type="button"
                disabled={sendingEmail}
                onClick={() => setConfirmOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                aria-label="Close confirmation dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-6 py-5 space-y-4">
              <p className="text-xs text-zinc-600">
                Please verify the email details below before sending from your
                connected mailbox.
              </p>

              <div className="rounded-xl border border-zinc-200/80 bg-[#FAF9F7] p-4 space-y-2 text-xs">
                <div className="flex gap-2">
                  <span className="font-medium text-zinc-500 w-16 shrink-0">
                    From:
                  </span>
                  <span className="text-zinc-950 font-medium break-all">
                    {activeEmail}
                  </span>
                </div>
                <div className="flex gap-2">
                  <span className="font-medium text-zinc-500 w-16 shrink-0">
                    To:
                  </span>
                  <span className="text-zinc-950 font-medium break-all">
                    {toEmail.trim()}
                  </span>
                </div>
                <div className="flex gap-2">
                  <span className="font-medium text-zinc-500 w-16 shrink-0">
                    Subject:
                  </span>
                  <span className="text-zinc-950 break-words">
                    {subject.trim()}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200/80 bg-white p-3.5 max-h-56 overflow-y-auto">
                <p className="text-xs text-zinc-800 whitespace-pre-wrap leading-relaxed">
                  {body.trim()}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 px-6 py-4 border-t border-zinc-200/80 bg-[#FAF9F7]">
              <button
                type="button"
                disabled={sendingEmail}
                onClick={() => setConfirmOpen(false)}
                className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={sendingEmail}
                onClick={() => void handleConfirmAndSendEmail()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-950 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
              >
                {sendingEmail ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Sending...
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    Confirm &amp; Send Email
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
