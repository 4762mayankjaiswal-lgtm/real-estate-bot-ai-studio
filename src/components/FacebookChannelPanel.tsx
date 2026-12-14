import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Facebook,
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
  FileText,
  Megaphone,
  KeyRound,
  Link2,
} from 'lucide-react';
import { ClientLead, PropertyListing } from '../types/brokerage';
import { LlmProviderSettings } from './GuidedOnboardingModal';

interface FacebookStatusData {
  connected: boolean;
  pageName: string;
  pageId: string;
  linkedIgHandle: string;
  instagramAlsoConnected: boolean;
  authMethod: string | null;
  verifiedDetail: string;
  metaOAuthConfigured: boolean;
  callbackUrl: string;
  webhookUrl: string;
  webhookVerifyToken: string;
  autoReplyEnabled: boolean;
  autoReplyComments: boolean;
  autoCaptureLeadAds: boolean;
  assistantPrompt: string;
}

interface PendingMetaAsset {
  assetId: string;
  channelId: string;
  displayName: string;
  accountHandle: string;
  pageId?: string;
}

interface FbConversationMessage {
  id: string;
  text: string;
  fromName: string;
  fromId: string;
  isFromMe: boolean;
  createdTime: string;
}

interface FbConversation {
  conversationId: string;
  participantId: string;
  participantName: string;
  updatedTime: string;
  latestMessage: string;
  messages: FbConversationMessage[];
}

interface FbComment {
  id: string;
  text: string;
  fromName: string;
  createdTime: string;
}

interface FbPostItem {
  id: string;
  message: string;
  permalink: string;
  createdTime: string;
  comments: FbComment[];
}

interface FbLeadAdEntry {
  id: string;
  createdTime: string;
  fullName: string;
  email: string;
  phone: string;
  summary: string;
}

interface FbLeadAdForm {
  id: string;
  name: string;
  status: string;
  leadsCount: number;
  leads: FbLeadAdEntry[];
}

interface FacebookChannelPanelProps {
  properties: PropertyListing[];
  llmSettings: LlmProviderSettings;
  leadFormUrl: string;
  onConnectionChange?: (connected: boolean) => void;
  onInstagramAutoConnected?: (connected: boolean) => void;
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

export const FacebookChannelPanel: React.FC<FacebookChannelPanelProps> = ({
  properties,
  llmSettings,
  leadFormUrl,
  onConnectionChange,
  onInstagramAutoConnected,
  onLeadCaptured,
  onLogActivity,
}) => {
  const [status, setStatus] = useState<FacebookStatusData | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [connectTab, setConnectTab] = useState<'token' | 'oauth'>('token');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Direct Meta Token connect state (auto-links Instagram too!)
  const [tokenInput, setTokenInput] = useState('');
  const [pageIdInput, setPageIdInput] = useState('');
  const [alsoConnectInstagram, setAlsoConnectInstagram] = useState(true);
  const [connectingToken, setConnectingToken] = useState(false);

  // Meta OAuth Popup state
  const [connectingOAuth, setConnectingOAuth] = useState(false);
  const [pendingSelectionId, setPendingSelectionId] = useState<string | null>(
    null
  );
  const [pendingAssets, setPendingAssets] = useState<PendingMetaAsset[]>([]);
  const [bindingAssetId, setBindingAssetId] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  // Automation settings state
  const [autoReplyMessenger, setAutoReplyMessenger] = useState(false);
  const [autoReplyComments, setAutoReplyComments] = useState(false);
  const [autoCaptureLeadAds, setAutoCaptureLeadAds] = useState(true);
  const [assistantPrompt, setAssistantPrompt] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Live Feed state
  const [feedMode, setFeedMode] = useState<'messenger' | 'posts' | 'lead_ads'>(
    'messenger'
  );
  const [conversations, setConversations] = useState<FbConversation[]>([]);
  const [posts, setPosts] = useState<FbPostItem[]>([]);
  const [leadForms, setLeadForms] = useState<FbLeadAdForm[]>([]);
  const [loadingFeed, setLoadingFeed] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [importedLabels, setImportedLabels] = useState<Record<string, string>>(
    {}
  );

  // Reply Composer state
  const [replyTarget, setReplyTarget] = useState<{
    kind: 'messenger' | 'comment';
    id: string;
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
      const res = await fetch('/api/facebook/status', {
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setStatus(data);
        setAutoReplyMessenger(Boolean(data.autoReplyEnabled));
        setAutoReplyComments(Boolean(data.autoReplyComments));
        setAutoCaptureLeadAds(Boolean(data.autoCaptureLeadAds));
        setAssistantPrompt(data.assistantPrompt || '');
        onConnectionChange?.(Boolean(data.connected));
        if (data.instagramAlsoConnected) {
          onInstagramAutoConnected?.(true);
        }
      }
    } catch {
      // keep previous state
    } finally {
      setLoadingStatus(false);
    }
  }, [onConnectionChange, onInstagramAutoConnected]);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  const loadFeed = useCallback(
    async (mode: 'messenger' | 'posts' | 'lead_ads') => {
      if (!status?.connected) return;
      setLoadingFeed(true);
      setFeedError(null);
      try {
        const endpoint =
          mode === 'messenger'
            ? '/api/facebook/conversations'
            : mode === 'posts'
            ? '/api/facebook/posts'
            : '/api/facebook/lead-ads';
        const res = await fetch(endpoint, {
          credentials: 'include',
          headers: getTenantSessionHeaders(),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || 'Could not load Facebook feed.');
        }
        if (mode === 'messenger') {
          setConversations(
            Array.isArray(data.conversations) ? data.conversations : []
          );
        } else if (mode === 'posts') {
          setPosts(Array.isArray(data.posts) ? data.posts : []);
        } else {
          setLeadForms(Array.isArray(data.forms) ? data.forms : []);
        }
      } catch (err: any) {
        setFeedError(err?.message || 'Could not load Facebook feed.');
      } finally {
        setLoadingFeed(false);
      }
    },
    [status?.connected]
  );

  useEffect(() => {
    if (status?.connected) {
      void loadFeed(feedMode);
    }
  }, [status?.connected, feedMode, loadFeed]);

  const handleBindOAuthAsset = useCallback(
    async (selectionId: string, assetId: string) => {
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
          body: JSON.stringify({
            selectionId,
            assetId,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || 'Could not bind Facebook Page.');
        }
        setPendingSelectionId(null);
        setPendingAssets([]);
        setNotice({
          type: 'success',
          text: `Connected Facebook Page ${data.accountHandle || ''} via 1-Click Meta OAuth.`,
        });
        onLogActivity({
          title: `Facebook Page Connected (${data.accountHandle || 'Meta'})`,
          detail: data.verifiedDetail || 'Authorized via 1-Click Meta OAuth.',
          category: 'SYSTEM',
          channelOrTool: 'Facebook Messenger',
        });
        await fetchStatus();
      } catch (err: any) {
        setNotice({
          type: 'error',
          text: err?.message || 'Could not bind Facebook Page.',
        });
      } finally {
        setBindingAssetId(null);
      }
    },
    [fetchStatus, onLogActivity]
  );

  // Listen for Meta OAuth popup callback
  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const msg = event.data;
      if (!msg) return;

      if (msg.type === 'META_OAUTH_SUCCESS' && msg.selectionId) {
        if (msg.channel && msg.channel !== 'facebook') return;
        stopPopupPolling();
        popupRef.current = null;
        setConnectingOAuth(false);
        const selId = String(msg.selectionId);
        try {
          const pendingRes = await fetch(
            `/api/oauth/meta/pending/${encodeURIComponent(selId)}`,
            {
              credentials: 'include',
              headers: getTenantSessionHeaders(),
            }
          );
          const pendingData = await pendingRes.json();
          if (!pendingRes.ok || !pendingData.ok) {
            throw new Error(
              pendingData.error || 'Could not load authorized Facebook Pages.'
            );
          }
          const assets: PendingMetaAsset[] = Array.isArray(pendingData.assets)
            ? pendingData.assets
            : [];
          if (assets.length === 0) {
            setNotice({
              type: 'error',
              text: 'Signed in with Meta, but no Facebook Pages were returned. Check that you selected a Page in the Facebook popup.',
            });
            return;
          }
          if (assets.length === 1) {
            await handleBindOAuthAsset(selId, assets[0].assetId);
          } else {
            setPendingSelectionId(selId);
            setPendingAssets(assets);
            setNotice({
              type: 'success',
              text: 'Meta login verified. Choose the Facebook Page to connect below.',
            });
          }
        } catch (err: any) {
          setNotice({
            type: 'error',
            text: err?.message || 'Could not complete Meta authorization.',
          });
        }
      } else if (msg.type === 'META_OAUTH_ERROR') {
        stopPopupPolling();
        popupRef.current = null;
        setConnectingOAuth(false);
        setNotice({
          type: 'error',
          text: msg.error || 'Meta sign-in was cancelled.',
        });
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPopupPolling();
    };
  }, [handleBindOAuthAsset]);

  const handleStartOAuth = async () => {
    setConnectingOAuth(true);
    setNotice(null);
    setPendingAssets([]);
    setPendingSelectionId(null);

    try {
      const res = await fetch('/api/oauth/meta/url?channel=facebook', {
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.url) {
        throw new Error(
          data.error ||
            'Meta 1-Click OAuth needs META_APP_ID and META_APP_SECRET configured on the server first.'
        );
      }

      const w = 560;
      const h = 680;
      const left = Math.max(0, window.screenX + (window.outerWidth - w) / 2);
      const top = Math.max(0, window.screenY + (window.outerHeight - h) / 2);
      const popup = window.open(
        data.url,
        'atelier_meta_fb_oauth',
        `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`
      );
      if (!popup) {
        throw new Error(
          'Popup was blocked by your browser. Allow popups and try again.'
        );
      }
      popupRef.current = popup;
      stopPopupPolling();
      pollTimerRef.current = window.setInterval(() => {
        if (!popupRef.current || popupRef.current.closed) {
          stopPopupPolling();
          setConnectingOAuth(false);
        }
      }, 600);
    } catch (err: any) {
      setConnectingOAuth(false);
      setNotice({
        type: 'error',
        text: err?.message || 'Could not start Meta OAuth.',
      });
    }
  };

  const handleConnectToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenInput.trim()) return;
    setConnectingToken(true);
    setNotice(null);
    try {
      const res = await fetch('/api/facebook/connect-token', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          accessToken: tokenInput.trim(),
          pageId: pageIdInput.trim(),
          alsoConnectInstagram,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not verify Meta token.');
      }
      setTokenInput('');
      setPageIdInput('');
      const igSuffix =
        data.instagramAutoConnected && data.instagramHandle
          ? ` and auto-linked Instagram ${data.instagramHandle}`
          : '';
      setNotice({
        type: 'success',
        text: `Connected Facebook Page ${data.pageName}${igSuffix}.`,
      });
      if (data.instagramAutoConnected) {
        onInstagramAutoConnected?.(true);
      }
      onLogActivity({
        title: `Facebook Connected (${data.pageName})`,
        detail: igSuffix
          ? `Linked Facebook Page and Instagram (${data.instagramHandle}) in one step.`
          : 'Linked via verified Meta Graph token.',
        category: 'SYSTEM',
        channelOrTool: 'Facebook Messenger',
      });
      await fetchStatus();
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Could not connect Facebook Page.',
      });
    } finally {
      setConnectingToken(false);
    }
  };

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    setNotice(null);
    try {
      const res = await fetch('/api/facebook/settings', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          autoReplyEnabled: autoReplyMessenger,
          autoReplyComments,
          autoCaptureLeadAds,
          assistantPrompt: assistantPrompt.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not save Facebook settings.');
      }
      setNotice({
        type: 'success',
        text: 'Facebook Messenger & comment automation settings saved.',
      });
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Could not save settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setNotice(null);
    try {
      const res = await fetch('/api/facebook/disconnect', {
        method: 'POST',
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      if (res.ok) {
        setConversations([]);
        setPosts([]);
        setLeadForms([]);
        setReplyTarget(null);
        setNotice({
          type: 'success',
          text: 'Facebook Page disconnected cleanly.',
        });
        await fetchStatus();
      }
    } finally {
      setDisconnecting(false);
    }
  };

  const handleImportLead = async (params: {
    key: string;
    senderName: string;
    senderEmail?: string;
    senderPhone?: string;
    messageText: string;
    sourceType: string;
  }) => {
    setImportingId(params.key);
    try {
      const res = await fetch('/api/facebook/import-lead', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          senderName: params.senderName,
          senderEmail: params.senderEmail || '',
          senderPhone: params.senderPhone || '',
          messageText: params.messageText,
          sourceType: params.sourceType,
          properties,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.lead) {
        throw new Error(data.error || 'Could not import lead.');
      }
      onLeadCaptured(data.lead);
      setImportedLabels((prev) => ({ ...prev, [params.key]: 'Imported' }));
      onLogActivity({
        title: `Facebook Lead Imported (${params.senderName})`,
        detail: `${params.sourceType} · ${params.messageText.slice(0, 100)}`,
        category: 'WEBSITE_LEAD',
        channelOrTool: 'Facebook Messenger',
      });
    } catch (err: any) {
      setFeedError(err?.message || 'Could not import lead.');
    } finally {
      setImportingId(null);
    }
  };

  const handleDraftAiReply = async () => {
    setDraftingAi(true);
    setSendNotice(null);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...getTenantSessionHeaders(),
      };
      if (llmSettings.apiKey) {
        headers['x-llm-api-key'] = llmSettings.apiKey;
        headers['x-llm-provider'] = llmSettings.provider;
        headers['x-llm-model'] = llmSettings.model;
        if (llmSettings.baseUrl) headers['x-llm-base-url'] = llmSettings.baseUrl;
      }

      const res = await fetch('/api/facebook/draft-reply', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          senderName: replyTarget?.label || 'Buyer',
          incomingText: replyTarget?.incomingText || '',
          kind: replyTarget?.kind || 'messenger',
          customNote: replyText.trim(),
          leadFormUrl,
          properties,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not draft AI reply.');
      }
      setReplyText(data.reply || '');
      setAiModelLabel(data.usedAiModel || null);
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
    setSendingReply(true);
    setSendNotice(null);
    try {
      const isComment = replyTarget?.kind === 'comment';
      const targetId = replyTarget?.id || manualRecipientId.trim();
      if (!targetId) {
        throw new Error(
          'Select a Messenger conversation or comment on the left first.'
        );
      }
      if (!replyText.trim()) {
        throw new Error('Write or draft a reply before sending.');
      }

      const endpoint = isComment
        ? '/api/facebook/reply-comment'
        : '/api/facebook/send-messenger';
      const bodyPayload = isComment
        ? {
            commentId: targetId,
            message: replyText.trim(),
            recipientLabel: replyTarget?.label || 'Page Comment',
          }
        : {
            recipientId: targetId,
            message: replyText.trim(),
            recipientLabel: replyTarget?.label || targetId,
          };

      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify(bodyPayload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not send Facebook reply.');
      }

      setSendNotice({
        type: 'success',
        text: isComment
          ? `Posted reply to ${replyTarget?.label || 'comment'}.`
          : `Sent Messenger reply to ${replyTarget?.label || targetId}.`,
      });
      onLogActivity({
        title: isComment
          ? `Facebook Comment Reply (${replyTarget?.label || 'Post'})`
          : `Facebook Messenger Reply (${replyTarget?.label || targetId})`,
        detail: replyText.trim().slice(0, 120),
        category: 'CHANNEL_DISPATCH',
        channelOrTool: 'Facebook Messenger',
      });
      setReplyText('');
      await loadFeed(feedMode);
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
      {/* Connection & Setup Card */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Facebook className="w-4 h-4 text-slate-900" />
              <h2 className="text-base font-semibold text-slate-900">
                Facebook Page, Messenger &amp; Lead Ads
              </h2>
            </div>
            <p className="text-xs text-slate-500">
              {loadingStatus
                ? 'Checking Facebook connection...'
                : status?.connected
                ? `${status.pageName} · Page ID ${status.pageId}${
                    status.linkedIgHandle
                      ? ` · Linked Instagram ${status.linkedIgHandle}`
                      : ''
                  }`
                : 'Connect your Facebook Page once to sync Messenger DMs, post comments, Lead Ads, and your linked Instagram Business account together.'}
            </p>
          </div>

          {status?.connected && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void loadFeed(feedMode)}
                disabled={loadingFeed}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loadingFeed ? 'animate-spin' : ''}`}
                />
                Refresh Feed
              </button>
              <button
                type="button"
                onClick={handleDisconnect}
                disabled={disconnecting}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
                {disconnecting ? 'Disconnecting...' : 'Disconnect'}
              </button>
            </div>
          )}
        </div>

        {notice && (
          <div
            className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs ${
              notice.type === 'success'
                ? 'border-emerald-200 bg-emerald-50/60 text-emerald-900'
                : 'border-rose-200 bg-rose-50/70 text-rose-900'
            }`}
          >
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            )}
            <span>{notice.text}</span>
          </div>
        )}

        {!status?.connected && (
          <div className="space-y-5">
            {/* Segmented Connect Mode Selector */}
            <div className="inline-flex rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setConnectTab('token')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  connectTab === 'token'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" />
                Direct Meta Token (Facebook + Instagram)
              </button>
              <button
                type="button"
                onClick={() => setConnectTab('oauth')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  connectTab === 'oauth'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Link2 className="w-3.5 h-3.5" />
                1-Click Meta OAuth
              </button>
            </div>

            {connectTab === 'token' ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <form
                  onSubmit={handleConnectToken}
                  className="lg:col-span-7 space-y-4"
                >
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Meta Graph API Access Token
                    </label>
                    <input
                      type="password"
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      placeholder="EAA..."
                      required
                      className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-mono text-slate-900 focus:border-slate-400 focus:outline-none"
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      Encrypted and stored strictly on your server. Never exposed back to the browser.
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Facebook Page ID (optional — auto-detected from token)
                    </label>
                    <input
                      type="text"
                      value={pageIdInput}
                      onChange={(e) => setPageIdInput(e.target.value)}
                      placeholder="Leave blank to auto-detect your Page"
                      className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-900 focus:border-slate-400 focus:outline-none"
                    />
                  </div>

                  <label className="flex items-start gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={alsoConnectInstagram}
                      onChange={(e) =>
                        setAlsoConnectInstagram(e.target.checked)
                      }
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                    />
                    <span className="text-xs text-slate-700">
                      Also auto-connect the linked{' '}
                      <strong className="font-semibold text-slate-900">
                        Instagram Business account
                      </strong>{' '}
                      from this same token (connects both channels at once).
                    </span>
                  </label>

                  <button
                    type="submit"
                    disabled={connectingToken || !tokenInput.trim()}
                    className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    {connectingToken ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Verifying with Meta...
                      </>
                    ) : (
                      <>
                        <Facebook className="w-3.5 h-3.5" />
                        Verify &amp; Connect Facebook
                      </>
                    )}
                  </button>
                </form>

                {/* Quick Setup Reference */}
                <div className="lg:col-span-5 border-t lg:border-t-0 lg:border-l border-slate-200 pt-4 lg:pt-0 lg:pl-6 space-y-3 text-xs text-slate-600">
                  <h3 className="font-semibold text-slate-900">
                    How to get 1 token for Facebook + Instagram
                  </h3>
                  <ol className="list-decimal pl-4 space-y-2 leading-relaxed">
                    <li>
                      Open your Meta App at{' '}
                      <a
                        href="https://developers.facebook.com/apps"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline text-slate-900"
                      >
                        developers.facebook.com/apps
                      </a>{' '}
                      → click <strong>Use cases</strong> (or <strong>Add Product</strong>) and add <strong>Messenger</strong> + <strong>Instagram</strong>.
                    </li>
                    <li>
                      Open{' '}
                      <a
                        href="https://developers.facebook.com/tools/explorer"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline text-slate-900"
                      >
                        Graph API Explorer
                      </a>
                      , select your app, and add permissions:{' '}
                      <span className="font-mono text-[11px] text-slate-800">
                        pages_show_list, pages_messaging, pages_read_engagement, instagram_basic, instagram_manage_messages, instagram_manage_comments
                      </span>
                      .
                    </li>
                    <li>
                      Click <strong>Generate Access Token</strong>, approve your Page + Instagram, paste it on the left, and click <strong>Verify &amp; Connect</strong>.
                    </li>
                  </ol>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-slate-200 rounded-xl p-4">
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-slate-900">
                      Sign in with Facebook &amp; pick your brokerage Page
                    </p>
                    <p className="text-xs text-slate-500">
                      {status?.metaOAuthConfigured
                        ? 'Meta OAuth is ready. Authorize your Page in a secure popup window.'
                        : 'Requires META_APP_ID and META_APP_SECRET on the server. For instant setup without app review, use Direct Meta Token.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleStartOAuth}
                    disabled={connectingOAuth}
                    className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {connectingOAuth ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Waiting for Meta...
                      </>
                    ) : (
                      <>
                        <Facebook className="w-3.5 h-3.5" />
                        Continue with Facebook
                      </>
                    )}
                  </button>
                </div>

                {pendingAssets.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-slate-900">
                      Select a Facebook Page to connect:
                    </p>
                    <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                      {pendingAssets.map((asset) => (
                        <div
                          key={asset.assetId}
                          className="flex items-center justify-between gap-3 px-4 py-3 bg-white"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 truncate">
                              {asset.displayName}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500">
                              Page ID {asset.assetId}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              pendingSelectionId &&
                              handleBindOAuthAsset(
                                pendingSelectionId,
                                asset.assetId
                              )
                            }
                            disabled={bindingAssetId === asset.assetId}
                            className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                          >
                            {bindingAssetId === asset.assetId
                              ? 'Connecting...'
                              : 'Connect Page'}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {status?.callbackUrl && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="block text-[11px] font-medium text-slate-600 mb-1">
                        OAuth Redirect URI
                      </span>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          readOnly
                          value={status.callbackUrl}
                          className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-mono text-slate-700"
                        />
                        <button
                          type="button"
                          onClick={() => copyText('fb_cb', status.callbackUrl)}
                          className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        >
                          {copiedKey === 'fb_cb' ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                    <div>
                      <span className="block text-[11px] font-medium text-slate-600 mb-1">
                        Webhook Callback URL (Verify Token:{' '}
                        <span className="font-mono">
                          {status.webhookVerifyToken}
                        </span>
                        )
                      </span>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          readOnly
                          value={status.webhookUrl}
                          className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-mono text-slate-700"
                        />
                        <button
                          type="button"
                          onClick={() => copyText('fb_wh', status.webhookUrl)}
                          className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        >
                          {copiedKey === 'fb_wh' ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Live Messenger Inbox, Page Comments, Lead Ads + AI Composer */}
      {status?.connected && (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Live Feed */}
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div className="inline-flex rounded-xl bg-slate-100 p-1 self-start">
                  <button
                    type="button"
                    onClick={() => setFeedMode('messenger')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                      feedMode === 'messenger'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    Messenger DMs
                  </button>
                  <button
                    type="button"
                    onClick={() => setFeedMode('posts')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                      feedMode === 'posts'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Posts &amp; Comments
                  </button>
                  <button
                    type="button"
                    onClick={() => setFeedMode('lead_ads')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                      feedMode === 'lead_ads'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Megaphone className="w-3.5 h-3.5" />
                    Lead Ads
                  </button>
                </div>

                <span className="text-xs text-slate-500 tabular-nums">
                  {feedMode === 'messenger'
                    ? `${conversations.length} threads`
                    : feedMode === 'posts'
                    ? `${posts.length} posts`
                    : `${leadForms.length} forms`}
                </span>
              </div>

              {feedError && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>{feedError}</span>
                </div>
              )}

              {loadingFeed ? (
                <div className="flex items-center gap-2 py-8 justify-center text-xs text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Loading live Facebook data...
                </div>
              ) : feedMode === 'messenger' ? (
                conversations.length === 0 ? (
                  <p className="text-xs text-slate-500 py-8 text-center">
                    No Messenger threads found yet. Send a test message to your Facebook Page and click Refresh Feed.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {conversations.map((conv) => (
                      <div key={conv.conversationId} className="py-3.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-xs font-semibold text-slate-900">
                              {conv.participantName}
                            </span>
                            <span className="text-[11px] text-slate-400 ml-2 font-mono">
                              PSID {conv.participantId}
                            </span>
                          </div>
                          <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                            {formatShortTime(conv.updatedTime)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 line-clamp-2">
                          {conv.latestMessage}
                        </p>
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setReplyTarget({
                                kind: 'messenger',
                                id: conv.participantId,
                                label: conv.participantName,
                                incomingText: conv.latestMessage,
                              });
                              setSendNotice(null);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <Reply className="w-3 h-3" />
                            Reply
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleImportLead({
                                key: conv.conversationId,
                                senderName: conv.participantName,
                                messageText: conv.latestMessage,
                                sourceType: 'Messenger DM',
                              })
                            }
                            disabled={importingId === conv.conversationId}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <UserPlus className="w-3 h-3" />
                            {importedLabels[conv.conversationId] ||
                              (importingId === conv.conversationId
                                ? 'Importing...'
                                : 'Import Lead')}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : feedMode === 'posts' ? (
                posts.length === 0 ? (
                  <p className="text-xs text-slate-500 py-8 text-center">
                    No recent Facebook Page posts found.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {posts.map((post) => (
                      <div key={post.id} className="py-3.5 space-y-2.5">
                        <div className="flex items-start justify-between gap-3">
                          <p className="text-xs font-medium text-slate-900 line-clamp-2">
                            {post.message}
                          </p>
                          <div className="flex items-center gap-2 shrink-0 text-[11px] text-slate-400 tabular-nums">
                            <span>{formatShortTime(post.createdTime)}</span>
                            {post.permalink && (
                              <a
                                href={post.permalink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-slate-500 hover:text-slate-900"
                                aria-label="Open Facebook post"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </div>
                        </div>

                        {post.comments.length === 0 ? (
                          <p className="text-[11px] text-slate-400">
                            No comments yet.
                          </p>
                        ) : (
                          <div className="pl-3 border-l border-slate-200 space-y-2">
                            {post.comments.map((c) => (
                              <div key={c.id} className="space-y-1">
                                <div className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="font-semibold text-slate-800">
                                    {c.fromName}
                                  </span>
                                  <span className="text-slate-400 tabular-nums">
                                    {formatShortTime(c.createdTime)}
                                  </span>
                                </div>
                                <p className="text-xs text-slate-600">{c.text}</p>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setReplyTarget({
                                        kind: 'comment',
                                        id: c.id,
                                        label: c.fromName,
                                        incomingText: c.text,
                                      });
                                      setSendNotice(null);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    <Reply className="w-3 h-3" />
                                    Reply Comment
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleImportLead({
                                        key: c.id,
                                        senderName: c.fromName,
                                        messageText: c.text,
                                        sourceType: 'Page Comment',
                                      })
                                    }
                                    disabled={importingId === c.id}
                                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    <UserPlus className="w-3 h-3" />
                                    {importedLabels[c.id] ||
                                      (importingId === c.id
                                        ? 'Importing...'
                                        : 'Import Lead')}
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )
              ) : leadForms.length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">
                  No Facebook Lead Ad forms found on this Page yet.
                </p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {leadForms.map((form) => (
                    <div key={form.id} className="py-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-slate-900">
                          {form.name}
                        </span>
                        <span className="text-slate-500 tabular-nums">
                          {form.status} · {form.leadsCount} leads
                        </span>
                      </div>
                      {form.leads.length === 0 ? (
                        <p className="text-[11px] text-slate-400">
                          No recent form submissions returned.
                        </p>
                      ) : (
                        <div className="space-y-2 pl-3 border-l border-slate-200">
                          {form.leads.map((ld) => (
                            <div
                              key={ld.id}
                              className="flex items-start justify-between gap-3"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-slate-900">
                                  {ld.fullName}
                                </p>
                                <p className="text-[11px] text-slate-500 truncate">
                                  {ld.email || ld.phone || ld.summary}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleImportLead({
                                    key: ld.id,
                                    senderName: ld.fullName,
                                    senderEmail: ld.email,
                                    senderPhone: ld.phone,
                                    messageText: ld.summary || form.name,
                                    sourceType: 'Lead Ad',
                                  })
                                }
                                disabled={importingId === ld.id}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                              >
                                <UserPlus className="w-3 h-3" />
                                {importedLabels[ld.id] ||
                                  (importingId === ld.id
                                    ? 'Importing...'
                                    : 'Import Lead')}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Right Column: AI Reply Composer */}
            <form
              onSubmit={handleSendReply}
              className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-6 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  {replyTarget?.kind === 'comment'
                    ? 'Reply to Page Comment'
                    : 'Messenger Reply Composer'}
                </h3>
                {aiModelLabel && (
                  <span className="text-[11px] text-slate-500 truncate max-w-[160px]">
                    {aiModelLabel}
                  </span>
                )}
              </div>

              {replyTarget ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      To: {replyTarget.label}
                    </span>
                    <button
                      type="button"
                      onClick={() => setReplyTarget(null)}
                      className="text-[11px] text-slate-500 hover:text-slate-900"
                    >
                      Clear
                    </button>
                  </div>
                  <p className="text-slate-600 line-clamp-2">
                    “{replyTarget.incomingText}”
                  </p>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Messenger Recipient PSID (or click Reply on any thread)
                  </label>
                  <input
                    type="text"
                    value={manualRecipientId}
                    onChange={(e) => setManualRecipientId(e.target.value)}
                    placeholder="Select a thread on the left"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-slate-400 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-slate-700">
                    Message
                  </label>
                  <button
                    type="button"
                    onClick={handleDraftAiReply}
                    disabled={draftingAi}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-900"
                  >
                    {draftingAi ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    {draftingAi ? 'Drafting...' : 'Draft with AI'}
                  </button>
                </div>
                <textarea
                  rows={5}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder="Write your reply or click Draft with AI to match active listings..."
                  className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-900 focus:border-slate-400 focus:outline-none resize-none"
                />
              </div>

              {sendNotice && (
                <div
                  className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                    sendNotice.type === 'success'
                      ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                      : 'border-rose-200 bg-rose-50/70 text-rose-900'
                  }`}
                >
                  {sendNotice.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  )}
                  <span>{sendNotice.text}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={sendingReply || !replyText.trim()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {sendingReply ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Sending...
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    {replyTarget?.kind === 'comment'
                      ? 'Post Comment Reply'
                      : 'Send Messenger Reply'}
                  </>
                )}
              </button>
            </form>
          </div>

          {/* Automation Settings */}
          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Facebook AI Automation Preferences
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Configure how the brokerage assistant qualifies Messenger inquiries, comments, and Lead Ads.
                </p>
              </div>
              <button
                type="button"
                onClick={handleSaveSettings}
                disabled={savingSettings}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 self-start sm:self-auto"
              >
                {savingSettings ? 'Saving...' : 'Save Preferences'}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoReplyMessenger}
                  onChange={(e) => setAutoReplyMessenger(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span className="text-xs text-slate-700">
                  <strong className="block font-medium text-slate-900">
                    Auto-reply Messenger DMs
                  </strong>
                  Reply to new buyer inquiries with matched listings.
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoReplyComments}
                  onChange={(e) => setAutoReplyComments(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span className="text-xs text-slate-700">
                  <strong className="block font-medium text-slate-900">
                    Auto-reply Page comments
                  </strong>
                  Acknowledge listing comments and invite to Messenger.
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoCaptureLeadAds}
                  onChange={(e) => setAutoCaptureLeadAds(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span className="text-xs text-slate-700">
                  <strong className="block font-medium text-slate-900">
                    Capture Meta Lead Ads
                  </strong>
                  Route new Lead Form submissions directly to CRM.
                </span>
              </label>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Brokerage AI Tone &amp; Instructions
              </label>
              <textarea
                rows={2}
                value={assistantPrompt}
                onChange={(e) => setAssistantPrompt(e.target.value)}
                placeholder="e.g., Always ask for target neighborhood, budget, and preferred showing day before sharing brochure links."
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 focus:border-slate-400 focus:outline-none resize-none"
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
};
