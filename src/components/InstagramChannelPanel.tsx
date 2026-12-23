import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Instagram,
  RefreshCw,
  Send,
  Sparkles,
  UserPlus,
  Reply,
  CheckCircle2,
  AlertCircle,
  LogOut,
  Loader2,
  Copy,
  Check,
  ExternalLink,
  MessageSquare,
  Film,
  KeyRound,
  Link2,
} from 'lucide-react';
import { ClientLead, PropertyListing } from '../types/brokerage';
import { LlmProviderSettings } from './GuidedOnboardingModal';
import {
  launchNangoConnectFlow,
  safeReadJsonResponse,
} from '../services/nangoClient';

interface InstagramStatusData {
  connected: boolean;
  accountHandle: string;
  igAccountId: string;
  pageId: string;
  authMethod: string | null;
  verifiedDetail: string;
  nangoConfigured?: boolean;
  metaOAuthConfigured: boolean;
  callbackUrl: string;
  webhookUrl: string;
  webhookVerifyToken: string;
  autoReplyEnabled: boolean;
  autoReplyComments: boolean;
  assistantPrompt: string;
}

interface PendingMetaAsset {
  assetId: string;
  channelId: string;
  displayName: string;
  accountHandle: string;
  pageId?: string;
}

interface IgConversationMessage {
  id: string;
  text: string;
  fromName: string;
  fromId: string;
  isFromMe: boolean;
  createdTime: string;
}

interface IgConversation {
  conversationId: string;
  participantId: string;
  participantName: string;
  participantUsername: string;
  updatedTime: string;
  latestMessage: string;
  messages: IgConversationMessage[];
  classification?: {
    category: 'LEAD' | 'NORMAL' | 'PROMOTIONAL';
    confidence: number;
    reason: string;
  };
}

interface IgComment {
  id: string;
  text: string;
  username: string;
  timestamp: string;
}

interface IgMediaItem {
  id: string;
  caption: string;
  mediaType: string;
  permalink: string;
  timestamp: string;
  likeCount: number;
  commentsCount: number;
  comments: IgComment[];
}

interface InstagramChannelPanelProps {
  properties: PropertyListing[];
  llmSettings: LlmProviderSettings;
  leadFormUrl: string;
  onConnectionChange?: (connected: boolean) => void;
  onLeadCaptured: (lead: ClientLead) => void;
  onLogActivity: (entry: {
    title: string;
    detail: string;
    category: 'WEBSITE_LEAD' | 'CHANNEL_DISPATCH' | 'AI_TASK' | 'SYSTEM';
    channelOrTool: string;
  }) => void;
}

function getTenantSessionHeaders(): Record<string, string> {
  const token =
    typeof window !== 'undefined'
      ? localStorage.getItem('atelier_license_token_v1') || ''
      : '';
  return token ? { 'X-Tenant-Session': token } : {};
}

function formatShortTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  return sameDay
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export const InstagramChannelPanel: React.FC<InstagramChannelPanelProps> = ({
  properties,
  llmSettings,
  leadFormUrl,
  onConnectionChange,
  onLeadCaptured,
  onLogActivity,
}) => {
  const [status, setStatus] = useState<InstagramStatusData | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [connectTab, setConnectTab] = useState<'oauth' | 'token'>('oauth');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Meta OAuth Popup state
  const [connectingOAuth, setConnectingOAuth] = useState(false);
  const [connectingNango, setConnectingNango] = useState(false);
  const [pendingSelectionId, setPendingSelectionId] = useState<string | null>(
    null
  );
  const [pendingAssets, setPendingAssets] = useState<PendingMetaAsset[]>([]);
  const [bindingAssetId, setBindingAssetId] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  // Direct Meta Token connect state
  const [tokenInput, setTokenInput] = useState('');
  const [igIdInput, setIgIdInput] = useState('');
  const [connectingToken, setConnectingToken] = useState(false);

  // Automation settings state
  const [autoReplyDm, setAutoReplyDm] = useState(false);
  const [autoReplyComments, setAutoReplyComments] = useState(false);
  const [assistantPrompt, setAssistantPrompt] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Live Inbox & Reels Comments state
  const [feedMode, setFeedMode] = useState<'dms' | 'reels'>('dms');
  const [dmCategoryFilter, setDmCategoryFilter] = useState<
    'ALL' | 'LEAD' | 'NORMAL' | 'PROMOTIONAL'
  >('ALL');
  const [conversations, setConversations] = useState<IgConversation[]>([]);
  const [mediaItems, setMediaItems] = useState<IgMediaItem[]>([]);
  const [loadingFeed, setLoadingFeed] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [importedLabels, setImportedLabels] = useState<Record<string, string>>(
    {}
  );

  // Reply Composer state (handles both DM reply and Reel comment reply)
  const [replyTarget, setReplyTarget] = useState<{
    kind: 'dm' | 'comment';
    id: string; // participantId for DM, commentId for comment
    label: string;
    incomingText: string;
  } | null>(null);
  const [manualRecipientId, setManualRecipientId] = useState('');
  const [replyText, setReplyText] = useState('');
  const [draftingAi, setDraftingAi] = useState(false);
  const [aiModelLabel, setAiModelLabel] = useState<string | null>(null);
  const [sendingReply, setSendingReply] = useState(false);
  const [sendNotice, setSendNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const stopPopupPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const fetchStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await fetch('/api/instagram/status', {
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      const data = await safeReadJsonResponse<any>(
        res,
        'Could not load Instagram status.'
      );
      if (res.ok && data.ok) {
        setStatus(data);
        setAutoReplyDm(Boolean(data.autoReplyEnabled));
        setAutoReplyComments(Boolean(data.autoReplyComments));
        setAssistantPrompt(data.assistantPrompt || '');
        onConnectionChange?.(Boolean(data.connected));
      }
    } catch {
      // keep previous state
    } finally {
      setLoadingStatus(false);
    }
  }, [onConnectionChange]);

  useEffect(() => {
    void fetchStatus();
    const handleNangoUpdate = () => {
      void fetchStatus();
    };
    window.addEventListener('atelier:nango-connections-updated', handleNangoUpdate);
    return () => {
      window.removeEventListener('atelier:nango-connections-updated', handleNangoUpdate);
    };
  }, [fetchStatus]);

  const loadFeed = useCallback(
    async (mode: 'dms' | 'reels') => {
      if (!status?.connected) return;
      setLoadingFeed(true);
      setFeedError(null);
      try {
        const endpoint =
          mode === 'dms' ? '/api/instagram/conversations' : '/api/instagram/media';
        const res = await fetch(endpoint, {
          credentials: 'include',
          headers: getTenantSessionHeaders(),
        });
        const data = await safeReadJsonResponse<any>(
          res,
          'Could not load Instagram feed.'
        );
        if (!res.ok || !data.ok) {
          throw new Error(data.error || 'Could not load Instagram feed.');
        }
        if (mode === 'dms') {
          setConversations(
            Array.isArray(data.conversations) ? data.conversations : []
          );
        } else {
          setMediaItems(Array.isArray(data.media) ? data.media : []);
        }
      } catch (err: any) {
        setFeedError(err?.message || 'Could not refresh Instagram data.');
      } finally {
        setLoadingFeed(false);
      }
    },
    [status?.connected]
  );

  useEffect(() => {
    if (status?.connected) {
      void loadFeed(feedMode);
      const handleAutopilotSync = () => {
        void loadFeed(feedMode);
      };
      const timer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        void loadFeed(feedMode);
      }, 20000);
      window.addEventListener('atelier:autopilot-synced', handleAutopilotSync);
      return () => {
        clearInterval(timer);
        window.removeEventListener('atelier:autopilot-synced', handleAutopilotSync);
      };
    } else {
      setConversations([]);
      setMediaItems([]);
    }
  }, [status?.connected, feedMode, loadFeed]);

  // Listen for strict same-origin Meta OAuth popup callback messages
  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;

      if (event.data?.type === 'META_OAUTH_SUCCESS' && event.data?.selectionId) {
        stopPopupPolling();
        popupRef.current = null;
        setConnectingOAuth(false);
        const selId = String(event.data.selectionId);
        try {
          const pendingRes = await fetch(
            `/api/oauth/meta/pending/${encodeURIComponent(selId)}`,
            {
              credentials: 'include',
              headers: getTenantSessionHeaders(),
            }
          );
          const pendingData = await safeReadJsonResponse<any>(
            pendingRes,
            'Could not load authorized Instagram accounts.'
          );
          if (!pendingRes.ok || !pendingData.ok) {
            throw new Error(
              pendingData.error || 'Could not load authorized Instagram accounts.'
            );
          }
          const assets: PendingMetaAsset[] = Array.isArray(pendingData.assets)
            ? pendingData.assets
            : [];
          if (assets.length === 0) {
            setNotice({
              type: 'error',
              text: 'Signed in with Meta, but no Instagram Business account linked to a Facebook Page was found.',
            });
            return;
          }
          if (assets.length === 1) {
            // Auto-bind single discovered Instagram account immediately
            await bindMetaAsset(selId, assets[0].assetId);
          } else {
            setPendingSelectionId(selId);
            setPendingAssets(assets);
          }
        } catch (err: any) {
          setNotice({
            type: 'error',
            text: err?.message || 'Could not finish Meta authorization.',
          });
        }
      } else if (event.data?.type === 'META_OAUTH_ERROR') {
        stopPopupPolling();
        popupRef.current = null;
        setConnectingOAuth(false);
        setNotice({
          type: 'error',
          text: event.data.error || 'Meta authorization was cancelled.',
        });
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPopupPolling();
    };
  }, []);

  const bindMetaAsset = async (selectionId: string, assetId: string) => {
    setBindingAssetId(assetId);
    setNotice(null);
    try {
      const res = await fetch('/api/oauth/meta/bind-asset', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({ selectionId, assetId }),
      });
      const data = await safeReadJsonResponse<any>(
        res,
        'Could not bind Instagram account.'
      );
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not bind Instagram account.');
      }
      setPendingSelectionId(null);
      setPendingAssets([]);
      setNotice({
        type: 'success',
        text: `Connected Instagram ${data.accountHandle} via Meta OAuth.`,
      });
      onLogActivity({
        title: `Instagram Connected: ${data.accountHandle}`,
        detail: data.verifiedDetail || 'Connected via Meta OAuth.',
        category: 'SYSTEM',
        channelOrTool: 'Instagram',
      });
      await fetchStatus();
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Could not bind Instagram account.',
      });
    } finally {
      setBindingAssetId(null);
    }
  };

  const handleStartMetaOAuth = async () => {
    setConnectingOAuth(true);
    setNotice(null);
    try {
      const res = await fetch('/api/oauth/meta/url?channel=instagram', {
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      const data = await safeReadJsonResponse<any>(
        res,
        'Could not start Meta login.'
      );
      if (!res.ok || !data.ok || !data.url) {
        throw new Error(
          data.error ||
            'Direct Instagram login is currently unavailable. Please connect via Nango.'
        );
      }

      const popup = window.open(
        data.url,
        'meta_instagram_oauth',
        'width=620,height=720'
      );
      if (!popup) {
        setConnectingOAuth(false);
        setNotice({
          type: 'error',
          text: 'Please allow popups for this site to connect Instagram with Meta.',
        });
        return;
      }

      popupRef.current = popup;
      stopPopupPolling();
      pollTimerRef.current = window.setInterval(() => {
        if (!popup.closed) return;
        stopPopupPolling();
        popupRef.current = null;
        setConnectingOAuth(false);
        void fetchStatus();
      }, 500);
    } catch (err: any) {
      setConnectingOAuth(false);
      setNotice({
        type: 'error',
        text: err?.message || 'Could not start Meta login.',
      });
    }
  };

  const handleConnectToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnectingToken(true);
    setNotice(null);
    try {
      const res = await fetch('/api/instagram/connect-token', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          accessToken: tokenInput.trim(),
          igAccountId: igIdInput.trim() || undefined,
        }),
      });
      const data = await safeReadJsonResponse<any>(
        res,
        'Could not verify Instagram token.'
      );
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not verify Instagram token.');
      }
      setTokenInput('');
      setIgIdInput('');
      setNotice({
        type: 'success',
        text: `Connected Instagram ${data.accountHandle} (${data.igAccountId}).`,
      });
      onLogActivity({
        title: `Instagram Connected: ${data.accountHandle}`,
        detail: data.verifiedDetail || 'Verified via Meta Graph API.',
        category: 'SYSTEM',
        channelOrTool: 'Instagram',
      });
      await fetchStatus();
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Could not connect Instagram account.',
      });
    } finally {
      setConnectingToken(false);
    }
  };

  const handleSaveSettings = async (overrides?: {
    autoReplyEnabled?: boolean;
    autoReplyComments?: boolean;
  }) => {
    const nextDm = overrides?.autoReplyEnabled ?? autoReplyDm;
    const nextComments = overrides?.autoReplyComments ?? autoReplyComments;
    setSavingSettings(true);
    setNotice(null);
    try {
      const res = await fetch('/api/instagram/settings', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          autoReplyEnabled: nextDm,
          autoReplyComments: nextComments,
          assistantPrompt: assistantPrompt.trim(),
        }),
      });
      const data = await safeReadJsonResponse<any>(
        res,
        'Could not save Instagram settings.'
      );
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not save Instagram settings.');
      }
      setNotice({
        type: 'success',
        text: 'Instagram assistant settings saved.',
      });
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Failed to save settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setNotice(null);
    try {
      const res = await fetch('/api/instagram/disconnect', {
        method: 'POST',
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      if (res.ok) {
        setConversations([]);
        setMediaItems([]);
        setReplyTarget(null);
        setNotice({ type: 'success', text: 'Instagram disconnected cleanly.' });
        window.dispatchEvent(new CustomEvent('atelier:nango-connections-updated'));
        await fetchStatus();
      }
    } finally {
      setDisconnecting(false);
    }
  };

  const handleImportLead = async (params: {
    key: string;
    name: string;
    username: string;
    participantId?: string;
    messageText: string;
    kind: 'dm' | 'comment';
  }) => {
    setImportingId(params.key);
    setFeedError(null);
    try {
      const res = await fetch('/api/instagram/import-lead', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          name: params.name,
          username: params.username,
          participantId: params.participantId,
          messageText: params.messageText,
          kind: params.kind,
          properties,
        }),
      });
      const data = await safeReadJsonResponse<any>(
        res,
        'Could not import Instagram lead.'
      );
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not import Instagram lead.');
      }
      if (data.lead) {
        onLeadCaptured(data.lead as ClientLead);
      }
      setImportedLabels((prev) => ({
        ...prev,
        [params.key]: data.alreadyExisted
          ? `Updated (${data.score}/100)`
          : `Added to Leads (${data.score}/100)`,
      }));
      onLogActivity({
        title: `Instagram Lead Captured: ${data.lead?.name || params.name}`,
        detail: `${
          params.kind === 'comment' ? 'Reel Comment' : 'DM'
        }: "${params.messageText.slice(0, 100)}"`,
        category: 'WEBSITE_LEAD',
        channelOrTool: 'Instagram',
      });
    } catch (err: any) {
      setFeedError(err?.message || 'Failed to import lead.');
    } finally {
      setImportingId(null);
    }
  };

  const generateAiDraft = async (params: {
    recipientName: string;
    incomingText: string;
    kind: 'dm' | 'comment';
    promptNote?: string;
  }) => {
    setDraftingAi(true);
    setSendNotice(null);
    setAiModelLabel(null);
    try {
      const res = await fetch('/api/instagram/draft-reply', {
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
          recipientName: params.recipientName,
          incomingText: params.incomingText,
          promptNote: params.promptNote || '',
          kind: params.kind,
          properties,
        }),
      });
      const data = await safeReadJsonResponse<any>(
        res,
        'Could not draft Instagram reply.'
      );
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not draft Instagram reply.');
      }
      setReplyText(data.draft || '');
      if (data.usedAiModel) setAiModelLabel(data.usedAiModel);
    } catch (err: any) {
      setSendNotice({
        type: 'error',
        text: err?.message || 'Could not generate AI reply.',
      });
    } finally {
      setDraftingAi(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!status?.connected) return;
    setSendingReply(true);
    setSendNotice(null);
    try {
      const isComment = replyTarget?.kind === 'comment';
      const targetId = replyTarget?.id || manualRecipientId.trim();
      if (!targetId) {
        throw new Error(
          'Select a DM conversation or comment on the left, or enter an Instagram recipient ID.'
        );
      }

      const endpoint = isComment
        ? '/api/instagram/reply-comment'
        : '/api/instagram/send-dm';
      const payload = isComment
        ? {
            commentId: targetId,
            recipientLabel: replyTarget?.label || 'Commenter',
            message: replyText.trim(),
          }
        : {
            recipientId: targetId,
            recipientLabel: replyTarget?.label || targetId,
            message: replyText.trim(),
          };

      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify(payload),
      });
      const data = await safeReadJsonResponse<any>(
        res,
        'Could not send Instagram reply.'
      );
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not send Instagram reply.');
      }

      setSendNotice({
        type: 'success',
        text: isComment
          ? `Replied to comment by ${data.recipient}.`
          : `Sent Instagram DM to ${data.recipient}.`,
      });
      onLogActivity({
        title: isComment
          ? `Instagram Comment Reply to ${data.recipient}`
          : `Instagram DM Sent to ${data.recipient}`,
        detail: replyText.trim().slice(0, 120),
        category: 'CHANNEL_DISPATCH',
        channelOrTool: 'Instagram',
      });
      setReplyText('');
      void loadFeed(feedMode);
    } catch (err: any) {
      setSendNotice({
        type: 'error',
        text: err?.message || 'Reply failed to send.',
      });
    } finally {
      setSendingReply(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Connection & Automation Card */}
      <div className="bg-white border border-zinc-200/80 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-zinc-950">
              Connect Instagram Business
            </h2>
            <p className="text-xs text-zinc-500">
              Read Instagram DMs and Reel comments, capture buyer leads into
              your CRM, and reply with AI-matched property details.
            </p>
          </div>

          {status?.connected ? (
            <div className="flex flex-wrap items-center gap-3 self-start sm:self-auto">
              <div className="text-right">
                <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{status.accountHandle}</span>
                </div>
                <div className="text-[11px] text-zinc-500 font-mono tabular-nums">
                  ID: {status.igAccountId}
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
          ) : loadingStatus ? (
            <span className="text-xs text-zinc-500">Checking Instagram...</span>
          ) : (
            <div className="inline-flex rounded-lg bg-zinc-100 p-1 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => {
                  setConnectTab('oauth');
                  setNotice(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  connectTab === 'oauth'
                    ? 'bg-white text-zinc-950 border border-zinc-200/70'
                    : 'text-zinc-600 hover:text-zinc-950'
                }`}
              >
                <Link2 className="w-3.5 h-3.5" />
                1-Click Instagram (Nango)
              </button>
              <button
                type="button"
                onClick={() => {
                  setConnectTab('token');
                  setNotice(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  connectTab === 'token'
                    ? 'bg-white text-zinc-950 border border-zinc-200/70'
                    : 'text-zinc-600 hover:text-zinc-950'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" />
                Direct Access Token
              </button>
            </div>
          )}
        </div>

        {/* Disconnected Setup Body */}
        {!status?.connected && !loadingStatus && (
          <div className="border-t border-slate-100 pt-5 space-y-4">
            {pendingSelectionId && pendingAssets.length > 0 ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <p className="text-xs font-semibold text-slate-900">
                  Select the Instagram Business account to connect:
                </p>
                <div className="space-y-2">
                  {pendingAssets.map((asset) => (
                    <div
                      key={asset.assetId}
                      className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 truncate">
                          {asset.accountHandle}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {asset.displayName}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={bindingAssetId === asset.assetId}
                        onClick={() =>
                          void bindMetaAsset(pendingSelectionId, asset.assetId)
                        }
                        className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        {bindingAssetId === asset.assetId
                          ? 'Connecting...'
                          : 'Connect'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : connectTab === 'oauth' ? (
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border border-slate-200 rounded-xl p-4">
                <p className="text-xs text-slate-600 max-w-xl leading-relaxed">
                  Connect your Instagram Business account via Nango in one click
                  to sync DMs, Reel comments, and buyer leads.
                </p>

                <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto shrink-0">
                  <button
                    type="button"
                    disabled={connectingNango || connectingOAuth}
                    onClick={async () => {
                      setConnectingNango(true);
                      setNotice(null);
                      try {
                        const res = await launchNangoConnectFlow({
                          purpose: 'channel',
                          providerConfigKey: 'instagram',
                        });
                        setNotice({
                          type: 'success',
                          text: `Connected Instagram (${res?.connection?.accountHandle || 'via Nango'}).`,
                        });
                        await fetchStatus();
                        onConnectionChange?.(true);
                        window.dispatchEvent(
                          new CustomEvent('atelier:nango-connections-updated')
                        );
                        onLogActivity({
                          title: 'Instagram Connected via Nango',
                          detail: `Authorized ${res?.connection?.accountHandle || 'Instagram'} via Nango.`,
                          category: 'SYSTEM',
                          channelOrTool: 'Instagram',
                        });
                      } catch (err: any) {
                        setNotice({
                          type: 'error',
                          text:
                            err?.message ||
                            'Could not connect Instagram via Nango.',
                        });
                      } finally {
                        setConnectingNango(false);
                      }
                    }}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {connectingNango ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Connecting Instagram...
                      </>
                    ) : (
                      <>
                        <Link2 className="w-3.5 h-3.5" />
                        Connect Instagram via Nango
                      </>
                    )}
                  </button>

                  {!status?.nangoConfigured && status?.metaOAuthConfigured && (
                    <button
                      type="button"
                      disabled={connectingOAuth || connectingNango}
                      onClick={() => void handleStartMetaOAuth()}
                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {connectingOAuth ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Waiting for Meta...
                        </>
                      ) : (
                        <>
                          <Instagram className="w-3.5 h-3.5" />
                          Direct Meta Login
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <form onSubmit={handleConnectToken} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-8">
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Instagram Graph Access Token
                    </label>
                    <input
                      type="password"
                      required
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      placeholder="EAA..."
                      className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Instagram Account ID (optional)
                    </label>
                    <input
                      type="text"
                      value={igIdInput}
                      onChange={(e) => setIgIdInput(e.target.value)}
                      placeholder="Auto-detected if blank"
                      className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <p className="text-xs text-slate-500">
                    Encrypted and stored securely on the server for your
                    workspace.
                  </p>
                  <button
                    type="submit"
                    disabled={connectingToken}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {connectingToken ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Verifying Token...
                      </>
                    ) : (
                      <>
                        <KeyRound className="w-3.5 h-3.5" />
                        Verify &amp; Connect Instagram
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {/* Connected Settings: AI Instructions + Bio Link */}
        {status?.connected && (
          <div className="border-t border-slate-100 pt-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoReplyDm}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setAutoReplyDm(next);
                    void handleSaveSettings({ autoReplyEnabled: next });
                  }}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  <strong className="block text-slate-900 font-medium">
                    Auto-qualify incoming Instagram DMs
                  </strong>
                  Capture buyer DMs directly into CRM Leads via Meta webhooks.
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoReplyComments}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setAutoReplyComments(next);
                    void handleSaveSettings({ autoReplyComments: next });
                  }}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  <strong className="block text-slate-900 font-medium">
                    Track Reel &amp; Post comment leads
                  </strong>
                  Spot buyers asking for price or details on your property reels.
                </span>
              </label>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                type="text"
                value={assistantPrompt}
                onChange={(e) => setAssistantPrompt(e.target.value)}
                placeholder="AI tone & instructions (e.g. 'Keep replies friendly and invite buyers for weekend tours')"
                className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleSaveSettings()}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {savingSettings ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        )}

        {notice && (
          <div
            className={`rounded-xl px-3.5 py-2.5 text-xs flex items-center gap-2 ${
              notice.type === 'success'
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : 'bg-rose-50 text-rose-700 border border-rose-200'
            }`}
          >
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
        )}
      </div>

      {/* Bio Link Capture Strip (Always Ready — Even Before Meta OAuth) */}
      {leadFormUrl && (
        <div className="bg-white border border-zinc-200/80 rounded-xl px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[#FAF9F7] border border-zinc-200/80 text-zinc-700 flex items-center justify-center shrink-0">
              <Link2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-zinc-950">
                Instagram Bio &amp; Story Inquiry Link
              </div>
              <div className="text-xs text-zinc-500 truncate mt-0.5">
                Put this link in your Instagram bio—every buyer inquiry
                auto-matches your listings and saves to CRM Leads.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => copyText('bio_link', leadFormUrl)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap shrink-0 self-start sm:self-auto cursor-pointer"
          >
            {copiedKey === 'bio_link' ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                Copied Bio Link
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy Bio Link
              </>
            )}
          </button>
        </div>
      )}

      {/* Main Split: Live DM Inbox & Reels Comments (Left 7) + AI Reply Composer (Right 5) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: DM Inbox / Reels & Comments */}
        <div className="lg:col-span-7 bg-white border border-zinc-200/80 rounded-xl p-6 flex flex-col space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 pb-4">
            <div className="inline-flex rounded-lg bg-zinc-100 p-1">
              <button
                type="button"
                onClick={() => setFeedMode('dms')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  feedMode === 'dms'
                    ? 'bg-white text-zinc-950 border border-zinc-200/70'
                    : 'text-zinc-600 hover:text-zinc-950'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                DM Inbox
              </button>
              <button
                type="button"
                onClick={() => setFeedMode('reels')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  feedMode === 'reels'
                    ? 'bg-white text-zinc-950 border border-zinc-200/70'
                    : 'text-zinc-600 hover:text-zinc-950'
                }`}
              >
                <Film className="w-3.5 h-3.5" />
                Reels &amp; Comments
              </button>
            </div>

            {status?.connected && (
              <button
                type="button"
                disabled={loadingFeed}
                onClick={() => void loadFeed(feedMode)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loadingFeed ? 'animate-spin' : ''}`}
                />
                Refresh
              </button>
            )}
          </div>

          {feedError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 flex items-center gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{feedError}</span>
            </div>
          )}

          {!status?.connected ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4">
              <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mb-3">
                <Instagram className="w-5 h-5" />
              </div>
              <p className="text-sm font-medium text-slate-800">
                Instagram is not connected yet
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-sm">
                Connect your Instagram Business account above to view live DMs,
                import buyer comments on your property reels, and send AI
                replies.
              </p>
            </div>
          ) : loadingFeed &&
            ((feedMode === 'dms' && conversations.length === 0) ||
              (feedMode === 'reels' && mediaItems.length === 0)) ? (
            <div className="flex-1 flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>
                Loading{' '}
                {feedMode === 'dms'
                  ? 'Instagram DMs...'
                  : 'Reels & comments...'}
              </span>
            </div>
          ) : feedMode === 'dms' ? (
            conversations.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4">
                <p className="text-sm font-medium text-slate-800">
                  No Instagram DMs found
                </p>
                <p className="text-xs text-slate-500 mt-1 max-w-sm">
                  When buyers message {status.accountHandle}, conversations will
                  appear here ready to import or reply with AI.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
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
                        ? conversations.length
                        : conversations.filter(
                            (c) => c.classification?.category === tab.id
                          ).length;
                    const active = dmCategoryFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setDmCategoryFilter(tab.id)}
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

                <div className="space-y-2.5 max-h-[520px] overflow-y-auto pr-1">
                  {(() => {
                    const filteredConvos =
                      dmCategoryFilter === 'ALL'
                        ? conversations
                        : conversations.filter(
                            (c) => c.classification?.category === dmCategoryFilter
                          );
                    if (filteredConvos.length === 0) {
                      return (
                        <div className="py-10 text-center text-xs text-zinc-500">
                          No Instagram DMs in this category.
                        </div>
                      );
                    }
                    return filteredConvos.map((conv) => {
                      const key = `dm_${conv.conversationId}`;
                      const imported = importedLabels[key];
                      const latestBuyerMsg =
                        conv.messages.find((m) => !m.isFromMe)?.text ||
                        conv.latestMessage;
                      const cls = conv.classification;
                      const clsLabel =
                        cls?.category === 'LEAD'
                          ? 'Lead'
                          : cls?.category === 'PROMOTIONAL'
                          ? 'Promotional'
                          : cls?.category === 'NORMAL'
                          ? 'Daily Message'
                          : null;
                      const clsStyle =
                        cls?.category === 'LEAD'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                          : cls?.category === 'PROMOTIONAL'
                          ? 'border-amber-200 bg-amber-50 text-amber-800'
                          : 'border-zinc-200 bg-zinc-100 text-zinc-600';

                      return (
                        <div
                          key={conv.conversationId}
                          className="rounded-xl border border-slate-200 p-3.5 hover:border-slate-300 transition-colors space-y-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-semibold text-slate-900 truncate">
                                  {conv.participantName}
                                </span>
                                {clsLabel && (
                                  <span
                                    title={cls?.reason || ''}
                                    className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider shrink-0 ${clsStyle}`}
                                  >
                                    {clsLabel}
                                  </span>
                                )}
                                {conv.participantUsername && (
                                  <span className="text-[11px] text-slate-500 truncate">
                                    {conv.participantUsername}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-600 mt-1 line-clamp-2">
                                {latestBuyerMsg || '(Media or reaction)'}
                              </p>
                            </div>
                            <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                              {formatShortTime(conv.updatedTime)}
                            </span>
                          </div>

                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          disabled={importingId === key}
                          onClick={() =>
                            void handleImportLead({
                              key,
                              name: conv.participantName,
                              username:
                                conv.participantUsername ||
                                conv.participantName,
                              participantId: conv.participantId,
                              messageText: latestBuyerMsg,
                              kind: 'dm',
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {importingId === key ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : imported ? (
                            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <UserPlus className="w-3 h-3" />
                          )}
                          {imported || 'Import as Lead'}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const label =
                              conv.participantUsername || conv.participantName;
                            setReplyTarget({
                              kind: 'dm',
                              id: conv.participantId,
                              label,
                              incomingText: latestBuyerMsg,
                            });
                            void generateAiDraft({
                              recipientName: label,
                              incomingText: latestBuyerMsg,
                              kind: 'dm',
                            });
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800"
                        >
                          <Reply className="w-3 h-3" />
                          Reply with AI
                        </button>
                      </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>
            )
          ) : mediaItems.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4">
              <p className="text-sm font-medium text-slate-800">
                No recent posts or reels found
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Publish a property Reel or post on Instagram and refresh to
                capture buyer comments here.
              </p>
            </div>
          ) : (
            <div className="space-y-3 max-h-[520px] overflow-y-auto pr-1">
              {mediaItems.map((item) => (
                <div
                  key={item.id}
                  className="rounded-xl border border-slate-200 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-[11px] text-slate-500">
                        <span className="font-medium text-slate-700">
                          {item.mediaType}
                        </span>
                        <span className="tabular-nums">
                          {item.likeCount} likes · {item.commentsCount} comments
                        </span>
                      </div>
                      <p className="text-xs text-slate-800 mt-1 line-clamp-2">
                        {item.caption || '(No caption)'}
                      </p>
                    </div>
                    {item.permalink && (
                      <a
                        href={item.permalink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-slate-500 hover:text-slate-900 shrink-0"
                        aria-label="Open Instagram post"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>

                  {item.comments.length === 0 ? (
                    <p className="text-[11px] text-slate-400">
                      No comments yet on this post.
                    </p>
                  ) : (
                    <div className="space-y-2 border-t border-slate-100 pt-2.5">
                      {item.comments.map((c) => {
                        const cKey = `comment_${c.id}`;
                        const imported = importedLabels[cKey];
                        return (
                          <div
                            key={c.id}
                            className="rounded-lg bg-slate-50 p-2.5 flex flex-col gap-2"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="text-xs text-slate-700">
                                <strong className="text-slate-900 font-medium">
                                  {c.username}
                                </strong>{' '}
                                {c.text}
                              </div>
                              <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                                {formatShortTime(c.timestamp)}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={importingId === cKey}
                                onClick={() =>
                                  void handleImportLead({
                                    key: cKey,
                                    name: c.username,
                                    username: c.username,
                                    messageText: c.text,
                                    kind: 'comment',
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                              >
                                {importingId === cKey ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : imported ? (
                                  <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                ) : (
                                  <UserPlus className="w-3 h-3" />
                                )}
                                {imported || 'Import Lead'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setReplyTarget({
                                    kind: 'comment',
                                    id: c.id,
                                    label: c.username,
                                    incomingText: c.text,
                                  });
                                  void generateAiDraft({
                                    recipientName: c.username,
                                    incomingText: c.text,
                                    kind: 'comment',
                                  });
                                }}
                                className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2 py-1 text-[11px] font-medium text-white hover:bg-slate-800"
                              >
                                <Reply className="w-3 h-3" />
                                AI Reply
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right: Send DM / Comment Reply Composer */}
        <form
          onSubmit={handleSendReply}
          className="lg:col-span-5 bg-white border border-zinc-200/80 rounded-xl p-6 flex flex-col justify-between gap-4"
        >
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2 border-b border-zinc-100 pb-4">
              <div>
                <h3 className="text-base font-semibold text-zinc-950">
                  {replyTarget?.kind === 'comment'
                    ? 'Reply to Reel Comment'
                    : 'Send Instagram DM'}
                </h3>
                <p className="text-xs text-zinc-500 mt-0.5">
                  Draft a reply using your active property listings and send
                  directly on Instagram.
                </p>
              </div>
              {aiModelLabel && (
                <span className="text-[11px] text-zinc-500 shrink-0">
                  {aiModelLabel}
                </span>
              )}
            </div>

            {replyTarget ? (
              <div className="rounded-lg border border-zinc-200/80 bg-[#FAF9F7] p-3 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-950">
                    To: {replyTarget.label}
                  </span>
                  <button
                    type="button"
                    onClick={() => setReplyTarget(null)}
                    className="text-[11px] text-zinc-500 hover:text-zinc-950 cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
                {replyTarget.incomingText && (
                  <p className="text-[11px] text-zinc-600 line-clamp-2">
                    &ldquo;{replyTarget.incomingText}&rdquo;
                  </p>
                )}
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                  Recipient Instagram Scoped ID (or pick a DM on the left)
                </label>
                <input
                  type="text"
                  value={manualRecipientId}
                  onChange={(e) => setManualRecipientId(e.target.value)}
                  placeholder="Select a conversation on the left..."
                  className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3.5 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 focus:bg-white focus:border-zinc-900 focus:outline-none"
                />
              </div>
            )}

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-medium text-zinc-700">
                  Message
                </label>
                <button
                  type="button"
                  disabled={draftingAi}
                  onClick={() =>
                    void generateAiDraft({
                      recipientName: replyTarget?.label || 'there',
                      incomingText: replyTarget?.incomingText || '',
                      kind: replyTarget?.kind || 'dm',
                      promptNote: replyText.trim(),
                    })
                  }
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
                rows={7}
                required
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                placeholder="Write your reply, or type a quick note (e.g. 'share 3BHK villa price and weekend tour') and click AI Draft..."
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
              disabled={!status?.connected || sendingReply}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              {sendingReply
                ? 'Sending...'
                : !status?.connected
                ? 'Connect Instagram First'
                : replyTarget?.kind === 'comment'
                ? 'Post Comment Reply'
                : 'Send Instagram DM'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
