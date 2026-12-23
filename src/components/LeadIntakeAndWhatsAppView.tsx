import React, { useEffect, useState, useCallback } from 'react';
import {
  Globe,
  MessageSquare,
  Copy,
  Check,
  ExternalLink,
  Send,
  Sparkles,
  RefreshCw,
  QrCode,
  Smartphone,
  CheckCircle2,
  AlertCircle,
  MapPin,
  BedDouble,
  Bath,
  Unplug,
  ArrowDownLeft,
  ArrowUpRight,
  Loader2,
  Mail,
  Instagram,
  Facebook,
  Link2,
  SlidersHorizontal,
  ChevronDown,
  Plus,
  Trash2,
  Tag,
  RotateCcw,
} from 'lucide-react';
import {
  ClientLead,
  PropertyListing,
  MatchedPropertySummary,
  LeadQualificationConfig,
  LeadQualificationRule,
  LeadTagDefinition,
  LeadTagColor,
  QualificationRuleField,
  QualificationRuleCondition,
} from '../types/brokerage';
import { LlmProviderSettings } from './GuidedOnboardingModal';
import { GmailChannelPanel } from './GmailChannelPanel';
import { InstagramChannelPanel } from './InstagramChannelPanel';
import { FacebookChannelPanel } from './FacebookChannelPanel';
import { NangoIntegrationsPanel } from './NangoIntegrationsPanel';

const DEFAULT_QUALIFICATION_CONFIG: LeadQualificationConfig = {
  baseScore: 45,
  hotThreshold: 80,
  warmThreshold: 60,
  customAiCriteria:
    'Prioritize buyers with clear budget, pre-approval or cash readiness, specific neighborhood interest, and a 30-day or immediate tour timeline.',
  rules: [
    {
      id: 'rule_high_budget',
      label: 'Target Budget ($500k+)',
      field: 'budget',
      condition: 'min_amount',
      value: '500000',
      points: 20,
      tag: 'VIP Budget',
      enabled: true,
    },
    {
      id: 'rule_urgent_timeline',
      label: 'Immediate or 30-Day Timeline',
      field: 'timeline',
      condition: 'contains_any',
      value: 'immediate, now, asap, 15, 30, this month, urgent, this week',
      points: 15,
      tag: 'Urgent',
      enabled: true,
    },
    {
      id: 'rule_verified_contact',
      label: 'Verified Phone & Email',
      field: 'contact',
      condition: 'has_phone_and_email',
      value: '',
      points: 12,
      tag: 'Verified Contact',
      enabled: true,
    },
    {
      id: 'rule_cash_preapproved',
      label: 'Cash or Pre-Approved Buyer',
      field: 'keywords',
      condition: 'contains_any',
      value: 'cash, all-cash, pre-approved, preapproved, pre approved',
      points: 14,
      tag: 'Cash / Pre-Approved',
      enabled: true,
    },
    {
      id: 'rule_window_shopper',
      label: 'Just Browsing / Long-Term',
      field: 'timeline',
      condition: 'contains_any',
      value: 'browsing, just looking, next year, curious',
      points: -15,
      tag: 'Nurture',
      enabled: true,
    },
  ],
  availableTags: [
    { id: 'tag_vip_budget', name: 'VIP Budget', color: 'emerald', keywords: '' },
    { id: 'tag_urgent', name: 'Urgent', color: 'rose', keywords: '' },
    {
      id: 'tag_cash',
      name: 'Cash / Pre-Approved',
      color: 'blue',
      keywords: 'cash, pre-approved, preapproved',
    },
    { id: 'tag_verified', name: 'Verified Contact', color: 'slate', keywords: '' },
    {
      id: 'tag_investor',
      name: 'Investor',
      color: 'violet',
      keywords: 'investor, investment, roi, rental yield, portfolio',
    },
    { id: 'tag_nurture', name: 'Nurture', color: 'amber', keywords: '' },
  ],
};

const TAG_COLOR_STYLES: Record<
  LeadTagColor,
  { badge: string; dot: string; label: string }
> = {
  emerald: {
    badge: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    dot: 'bg-emerald-600',
    label: 'Emerald',
  },
  amber: {
    badge: 'bg-amber-50 text-amber-800 border-amber-200',
    dot: 'bg-amber-600',
    label: 'Amber',
  },
  blue: {
    badge: 'bg-blue-50 text-blue-800 border-blue-200',
    dot: 'bg-blue-600',
    label: 'Blue',
  },
  violet: {
    badge: 'bg-violet-50 text-violet-800 border-violet-200',
    dot: 'bg-violet-600',
    label: 'Violet',
  },
  rose: {
    badge: 'bg-rose-50 text-rose-800 border-rose-200',
    dot: 'bg-rose-600',
    label: 'Rose',
  },
  slate: {
    badge: 'bg-zinc-100 text-zinc-700 border-zinc-200',
    dot: 'bg-zinc-500',
    label: 'Slate',
  },
};

interface QualificationResult {
  score: number;
  tier: 'Hot' | 'Warm' | 'Cold';
  summary: string;
  matchedProperties: MatchedPropertySummary[];
  suggestedReply: string;
  tags?: string[];
  matchedRuleReasons?: string[];
  usedAiModel?: string;
}

interface LeadFormConfig {
  leadFormToken: string;
  formPath: string;
  webhookPath: string;
  agencyName: string;
  autoQualifyEnabled: boolean;
  autoReplyWhatsapp: boolean;
  qualificationConfig?: LeadQualificationConfig;
  recentCaptures: ClientLead[];
}

interface WhatsAppMessageRecord {
  id: string;
  direction: 'inbound' | 'outbound';
  phone: string;
  name: string;
  body: string;
  classification?: {
    category: 'LEAD' | 'NORMAL' | 'PROMOTIONAL';
    confidence: number;
    reason: string;
  };
  timestamp: string;
}

interface WhatsAppStatus {
  status:
    | 'disconnected'
    | 'connecting'
    | 'qr_ready'
    | 'pairing_code_ready'
    | 'connected';
  connected: boolean;
  qrDataUrl: string | null;
  qrUpdatedAt: string | null;
  pairingCode: string | null;
  phoneNumber: string;
  displayName: string;
  lastError: string | null;
  autoReplyEnabled: boolean;
  assistantPrompt?: string;
  recentMessages: WhatsAppMessageRecord[];
}

interface LeadIntakeAndWhatsAppViewProps {
  leads: ClientLead[];
  properties: PropertyListing[];
  llmSettings: LlmProviderSettings;
  googleEmail: string | null;
  googleToken: string | null;
  onConnectGoogle: () => Promise<void>;
  onDisconnectGoogle: () => Promise<void>;
  onLeadCaptured: (lead: ClientLead) => void;
  onLeadMatched: (
    leadId: string,
    updates: {
      qualificationScore: number;
      matchedProperties: MatchedPropertySummary[];
      suggestedReply: string;
      tags?: string[];
      matchedRuleReasons?: string[];
    }
  ) => void;
  onLogActivity: (entry: {
    title: string;
    detail: string;
    category: 'WEBSITE_LEAD' | 'CHANNEL_DISPATCH' | 'AI_TASK' | 'SYSTEM';
    channelOrTool: string;
  }) => void;
  canManageChannels?: boolean;
}

function getTenantSessionHeaders(): Record<string, string> {
  const token =
    typeof window !== 'undefined'
      ? localStorage.getItem('atelier_license_token_v1') || ''
      : '';
  return token ? { 'X-Tenant-Session': token } : {};
}

export const LeadIntakeAndWhatsAppView: React.FC<
  LeadIntakeAndWhatsAppViewProps
> = ({
  leads,
  properties,
  llmSettings,
  googleEmail,
  googleToken,
  onConnectGoogle,
  onDisconnectGoogle,
  onLeadCaptured,
  onLeadMatched,
  onLogActivity,
  canManageChannels = true,
}) => {
  const [section, setSection] = useState<
    'lead_form' | 'whatsapp' | 'gmail' | 'instagram' | 'facebook' | 'nango'
  >('lead_form');

  useEffect(() => {
    if (!canManageChannels && section !== 'lead_form') {
      setSection('lead_form');
    }
  }, [canManageChannels, section]);
  const [universalEmailConnected, setUniversalEmailConnected] = useState(false);
  const [waActivityFilter, setWaActivityFilter] = useState<
    'ALL' | 'LEAD' | 'NORMAL' | 'PROMOTIONAL'
  >('ALL');
  const [instagramConnected, setInstagramConnected] = useState(false);
  const [facebookConnected, setFacebookConnected] = useState(false);
  const [nangoConnectedCount, setNangoConnectedCount] = useState(0);
  const [autopilotStatus, setAutopilotStatus] = useState<{
    enabled: boolean;
    autoReplyEmail: boolean;
    autoReplyWhatsapp: boolean;
    autoReplyInstagram: boolean;
    autoReplyFacebook: boolean;
    autoCaptureBookings: boolean;
    lastSyncedAt: string | null;
    recentEvents: Array<{
      id: string;
      channel: string;
      type: string;
      sender: string;
      summary: string;
      timestamp: string;
    }>;
    connectedChannels: {
      email: boolean;
      whatsapp: boolean;
      instagram: boolean;
      facebook: boolean;
      calendar: boolean;
    };
  } | null>(null);
  const [syncingAutopilot, setSyncingAutopilot] = useState(false);
  const [autopilotNotice, setAutopilotNotice] = useState<string | null>(null);
  const [autopilotExpanded, setAutopilotExpanded] = useState(false);
  const [leadFormToolMode, setLeadFormToolMode] = useState<'match' | 'test'>(
    'match'
  );
  const [gmailPrefill, setGmailPrefill] = useState<{
    to: string;
    recipientName: string;
    subject: string;
    body: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Step 1: Lead Form state
  const [formConfig, setFormConfig] = useState<LeadFormConfig | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [agencyNameInput, setAgencyNameInput] = useState('');
  const [autoQualify, setAutoQualify] = useState(true);
  const [autoReplyWaOnForm, setAutoReplyWaOnForm] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Customizable AI Qualification Rules & Tags state
  const [qualConfig, setQualConfig] = useState<LeadQualificationConfig>(() => ({
    ...DEFAULT_QUALIFICATION_CONFIG,
    rules: DEFAULT_QUALIFICATION_CONFIG.rules.map((r) => ({ ...r })),
    availableTags: DEFAULT_QUALIFICATION_CONFIG.availableTags.map((t) => ({
      ...t,
    })),
  }));
  const [savingQualConfig, setSavingQualConfig] = useState(false);
  const [qualNotice, setQualNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState<LeadTagColor>('emerald');
  const [newTagKeywords, setNewTagKeywords] = useState('');

  // Test lead form state
  const [testName, setTestName] = useState('Maya Lin');
  const [testPhone, setTestPhone] = useState('+1 310 555 0148');
  const [testEmail, setTestEmail] = useState('maya.lin@example.com');
  const [testBudget, setTestBudget] = useState('$4,200,000');
  const [testInterest, setTestInterest] = useState(
    properties[0]?.neighborhood || 'Beverly Hills 4-bed villa'
  );
  const [testTimeline, setTestTimeline] = useState('Within 30 Days');
  const [runningTestLead, setRunningTestLead] = useState(false);
  const [testLeadError, setTestLeadError] = useState<string | null>(null);

  // Existing lead matcher state
  const [selectedLeadId, setSelectedLeadId] = useState<string>(
    leads[0]?.id || ''
  );
  const [matchingExisting, setMatchingExisting] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);

  // Active match output (shared by test lead & existing lead match)
  const [activeMatch, setActiveMatch] = useState<{
    leadName: string;
    leadPhone: string;
    leadEmail: string;
    qualification: QualificationResult;
  } | null>(null);
  const [editableReply, setEditableReply] = useState('');
  const [sendingMatchedWa, setSendingMatchedWa] = useState(false);
  const [matchedWaNotice, setMatchedWaNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Step 2: WhatsApp QR & Phone Code state
  const [waStatus, setWaStatus] = useState<WhatsAppStatus | null>(null);
  const [loadingWa, setLoadingWa] = useState(true);
  const [waPairMode, setWaPairMode] = useState<'code' | 'qr'>('code');
  const [pairPhoneInput, setPairPhoneInput] = useState('');
  const [requestingCode, setRequestingCode] = useState(false);
  const [waAutoReply, setWaAutoReply] = useState(false);
  const [waAssistantPrompt, setWaAssistantPrompt] = useState('');
  const [savingWaPrompt, setSavingWaPrompt] = useState(false);
  const [startingQr, setStartingQr] = useState(false);
  const [disconnectingWa, setDisconnectingWa] = useState(false);
  const [waConnectNotice, setWaConnectNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Send WhatsApp message state
  const [sendToPhone, setSendToPhone] = useState('');
  const [sendMessageText, setSendMessageText] = useState('');
  const [draftingWaReply, setDraftingWaReply] = useState(false);
  const [sendingWaTest, setSendingWaTest] = useState(false);
  const [waSendNotice, setWaSendNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : '';

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      // ignore clipboard errors in restricted frames
    }
  };

  const fetchLeadFormConfig = useCallback(async () => {
    setLoadingConfig(true);
    try {
      const res = await fetch('/api/crm/lead-form/config', {
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setFormConfig(data);
        setAgencyNameInput(data.agencyName || 'Estate Flow Ai');
        setAutoQualify(data.autoQualifyEnabled !== false);
        setAutoReplyWaOnForm(Boolean(data.autoReplyWhatsapp));
        if (data.qualificationConfig) {
          setQualConfig(data.qualificationConfig);
        }
      }
    } catch {
      // keep previous state
    } finally {
      setLoadingConfig(false);
    }
  }, []);

  const fetchWhatsAppStatus = useCallback(async (silent = false) => {
    if (!silent) setLoadingWa(true);
    try {
      const res = await fetch('/api/whatsapp/status', {
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setWaStatus(data);
        setWaAutoReply(Boolean(data.autoReplyEnabled));
        if (!silent && typeof data.assistantPrompt === 'string') {
          setWaAssistantPrompt(data.assistantPrompt);
        }
      }
    } catch {
      // keep previous state
    } finally {
      if (!silent) setLoadingWa(false);
    }
  }, []);

  const syncChannelBadges = useCallback(() => {
    fetch('/api/universal-email/status', {
      credentials: 'include',
      headers: getTenantSessionHeaders(),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok) setUniversalEmailConnected(Boolean(d.connected));
      })
      .catch(() => {});
    fetch('/api/instagram/status', {
      credentials: 'include',
      headers: getTenantSessionHeaders(),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok) setInstagramConnected(Boolean(d.connected));
      })
      .catch(() => {});
    fetch('/api/facebook/status', {
      credentials: 'include',
      headers: getTenantSessionHeaders(),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok) setFacebookConnected(Boolean(d.connected));
      })
      .catch(() => {});
    fetch('/api/nango/connections', {
      credentials: 'include',
      headers: getTenantSessionHeaders(),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok && Array.isArray(d.connections)) {
          const core = d.connections.filter((c: any) => {
            const k = String(c?.providerConfigKey || '').toLowerCase();
            return (
              k.includes('gmail') ||
              k.includes('google-mail') ||
              k.includes('instagram') ||
              k.includes('facebook') ||
              k.includes('calendar') ||
              k.includes('calendly')
            );
          });
          setNangoConnectedCount(core.length);
        }
      })
      .catch(() => {});
    fetch('/api/autopilot/status', {
      credentials: 'include',
      headers: getTenantSessionHeaders(),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok && d.autopilot) {
          setAutopilotStatus(d.autopilot);
        }
      })
      .catch(() => {});
  }, []);

  const updateAutopilotSettings = async (patch: Record<string, boolean>) => {
    try {
      const res = await fetch('/api/autopilot/settings', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (res.ok && data.ok && data.autopilot) {
        setAutopilotStatus(data.autopilot);
        if (typeof patch.autoReplyWhatsapp === 'boolean') {
          setWaAutoReply(patch.autoReplyWhatsapp);
        }
      }
    } catch {
      // ignore transient error
    }
  };

  const handleManualAutopilotSync = async () => {
    setSyncingAutopilot(true);
    setAutopilotNotice(null);
    try {
      const res = await fetch('/api/autopilot/sync-now', {
        method: 'POST',
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data?.error || 'Could not run channel sync right now.');
      }
      if (data.autopilot) setAutopilotStatus(data.autopilot);
      const r = data.result || {};
      const errNote =
        Array.isArray(r.errors) && r.errors.length > 0
          ? ` (${r.errors[0]})`
          : '';
      setAutopilotNotice(
        `Synced all channels: ${r.leadsCaptured || 0} new leads, ${r.repliesSent || 0} auto-replies sent, ${r.bookingsCaptured || 0} bookings captured.${errNote}`
      );
      window.dispatchEvent(new CustomEvent('atelier:autopilot-synced'));
    } catch (err: any) {
      setAutopilotNotice(err?.message || 'Could not run channel sync right now.');
    } finally {
      setSyncingAutopilot(false);
    }
  };

  useEffect(() => {
    fetchLeadFormConfig();
    fetchWhatsAppStatus();
    syncChannelBadges();
    const badgeTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      syncChannelBadges();
    }, 12000);
    window.addEventListener('atelier:nango-connections-updated', syncChannelBadges);
    return () => {
      clearInterval(badgeTimer);
      window.removeEventListener('atelier:nango-connections-updated', syncChannelBadges);
    };
  }, [fetchLeadFormConfig, fetchWhatsAppStatus, syncChannelBadges]);

  // Keep server workspace properties synced so WhatsApp AI & public form always use live inventory
  useEffect(() => {
    if (!Array.isArray(properties) || properties.length === 0) return;
    void fetch('/api/whatsapp/sync-inventory', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getTenantSessionHeaders(),
      },
      body: JSON.stringify({ properties }),
    }).catch(() => {});
  }, [properties]);

  // Poll every 2s while pairing, or every 4s while connected to show live incoming/outgoing messages
  useEffect(() => {
    if (section !== 'whatsapp' || !waStatus) return;
    const isPairing =
      waStatus.status === 'connecting' ||
      waStatus.status === 'qr_ready' ||
      waStatus.status === 'pairing_code_ready';
    const isLive = waStatus.status === 'connected';
    if (!isPairing && !isLive) return;

    const timer = setInterval(
      () => {
        void fetchWhatsAppStatus(true);
      },
      isPairing ? 2000 : 4000
    );
    return () => clearInterval(timer);
  }, [section, waStatus?.status, fetchWhatsAppStatus]);

  useEffect(() => {
    if (!selectedLeadId && leads.length > 0) {
      setSelectedLeadId(leads[0].id);
    }
  }, [leads, selectedLeadId]);

  const handleSaveFormSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsNotice(null);
    try {
      const res = await fetch('/api/crm/lead-form/settings', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          agencyName: agencyNameInput.trim(),
          autoQualifyEnabled: autoQualify,
          autoReplyWhatsapp: autoReplyWaOnForm,
          qualificationConfig: qualConfig,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not save lead form settings.');
      }
      if (data.qualificationConfig) {
        setQualConfig(data.qualificationConfig);
      }
      setFormConfig((prev) =>
        prev
          ? {
              ...prev,
              agencyName: data.agencyName,
              autoQualifyEnabled: data.autoQualifyEnabled,
              autoReplyWhatsapp: data.autoReplyWhatsapp,
              qualificationConfig: data.qualificationConfig || prev.qualificationConfig,
            }
          : prev
      );
      setSettingsNotice({
        type: 'success',
        text: 'Lead form settings saved.',
      });
    } catch (err: any) {
      setSettingsNotice({
        type: 'error',
        text: err?.message || 'Failed to save settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveQualificationConfig = async () => {
    setSavingQualConfig(true);
    setQualNotice(null);
    try {
      const res = await fetch('/api/crm/lead-form/settings', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          agencyName: agencyNameInput.trim(),
          autoQualifyEnabled: autoQualify,
          autoReplyWhatsapp: autoReplyWaOnForm,
          qualificationConfig: qualConfig,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not save scoring rules.');
      }
      if (data.qualificationConfig) {
        setQualConfig(data.qualificationConfig);
      }
      setFormConfig((prev) =>
        prev
          ? {
              ...prev,
              qualificationConfig: data.qualificationConfig || qualConfig,
            }
          : prev
      );
      setQualNotice({
        type: 'success',
        text: 'Scoring rules & tags saved. New inquiries and AI matches will use these rules.',
      });
    } catch (err: any) {
      setQualNotice({
        type: 'error',
        text: err?.message || 'Could not save scoring rules.',
      });
    } finally {
      setSavingQualConfig(false);
    }
  };

  const handleAddRule = () => {
    const id = `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const newRule: LeadQualificationRule = {
      id,
      label: 'Custom Scoring Rule',
      field: 'keywords',
      condition: 'contains_any',
      value: '',
      points: 10,
      tag: qualConfig.availableTags[0]?.name || undefined,
      enabled: true,
    };
    setQualConfig((prev) => ({
      ...prev,
      rules: [...prev.rules, newRule],
    }));
  };

  const handleUpdateRule = (
    id: string,
    patch: Partial<LeadQualificationRule>
  ) => {
    setQualConfig((prev) => ({
      ...prev,
      rules: prev.rules.map((r) => {
        if (r.id !== id) return r;
        const next: LeadQualificationRule = { ...r, ...patch };
        if (patch.field && patch.field !== r.field) {
          if (patch.field === 'contact') {
            next.condition = 'has_phone_and_email';
          } else if (patch.field === 'budget') {
            next.condition = 'min_amount';
          } else if (
            next.condition === 'min_amount' ||
            next.condition === 'has_phone_and_email' ||
            next.condition === 'has_phone_or_email'
          ) {
            next.condition = 'contains_any';
          }
        }
        return next;
      }),
    }));
  };

  const handleRemoveRule = (id: string) => {
    setQualConfig((prev) => ({
      ...prev,
      rules: prev.rules.filter((r) => r.id !== id),
    }));
  };

  const handleAddTag = () => {
    const trimmed = newTagName.trim();
    if (!trimmed) return;
    if (
      qualConfig.availableTags.some(
        (t) => t.name.toLowerCase() === trimmed.toLowerCase()
      )
    ) {
      setQualNotice({
        type: 'error',
        text: `Tag "${trimmed}" already exists.`,
      });
      return;
    }
    const newTag: LeadTagDefinition = {
      id: `tag_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed.slice(0, 40),
      color: newTagColor,
      keywords: newTagKeywords.trim() || undefined,
    };
    setQualConfig((prev) => ({
      ...prev,
      availableTags: [...prev.availableTags, newTag],
    }));
    setNewTagName('');
    setNewTagKeywords('');
    setQualNotice(null);
  };

  const handleUpdateTag = (
    id: string,
    patch: Partial<LeadTagDefinition>
  ) => {
    setQualConfig((prev) => ({
      ...prev,
      availableTags: prev.availableTags.map((t) =>
        t.id === id ? { ...t, ...patch } : t
      ),
    }));
  };

  const handleRemoveTag = (id: string) => {
    setQualConfig((prev) => {
      const removed = prev.availableTags.find((t) => t.id === id);
      return {
        ...prev,
        availableTags: prev.availableTags.filter((t) => t.id !== id),
        rules: prev.rules.map((r) =>
          removed && r.tag === removed.name ? { ...r, tag: undefined } : r
        ),
      };
    });
  };

  const handleResetQualificationDefaults = () => {
    setQualConfig({
      ...DEFAULT_QUALIFICATION_CONFIG,
      rules: DEFAULT_QUALIFICATION_CONFIG.rules.map((r) => ({ ...r })),
      availableTags: DEFAULT_QUALIFICATION_CONFIG.availableTags.map((t) => ({
        ...t,
      })),
    });
    setQualNotice({
      type: 'success',
      text: 'Restored default scoring rules and tags. Click Save Rules & Tags to apply.',
    });
  };

  const handleSubmitTestLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formConfig?.leadFormToken) return;
    setRunningTestLead(true);
    setTestLeadError(null);
    setMatchedWaNotice(null);

    try {
      const res = await fetch(
        `/api/public/lead-form/${encodeURIComponent(formConfig.leadFormToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: testName.trim(),
            phone: testPhone.trim(),
            email: testEmail.trim(),
            budget: testBudget.trim(),
            propertyInterest: testInterest.trim(),
            timeline: testTimeline,
            source: 'Website Lead Form',
          }),
        }
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not capture test inquiry.');
      }

      if (data.lead) {
        onLeadCaptured(data.lead as ClientLead);
      }

      const qual = data.qualification as QualificationResult;
      setActiveMatch({
        leadName: data.lead?.name || testName.trim(),
        leadPhone: data.lead?.phone || testPhone.trim(),
        leadEmail: data.lead?.email || testEmail.trim(),
        qualification: qual,
      });
      setEditableReply(qual.suggestedReply || '');

      onLogActivity({
        title: `Website Lead Captured: ${data.lead?.name || testName}`,
        detail: `${qual.tier} (${qual.score}/100) · ${qual.matchedProperties.length} matching listings prepared.`,
        category: 'WEBSITE_LEAD',
        channelOrTool: 'Website Lead Form',
      });
    } catch (err: any) {
      setTestLeadError(err?.message || 'Test submission failed.');
    } finally {
      setRunningTestLead(false);
    }
  };

  const handleMatchExistingLead = async () => {
    const target = leads.find((l) => l.id === selectedLeadId);
    if (!target) return;

    setMatchingExisting(true);
    setMatchError(null);
    setMatchedWaNotice(null);
    try {
      const res = await fetch('/api/crm/qualify-and-match', {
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
          lead: target,
          properties,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Property matching failed.');
      }

      const qual = data.qualification as QualificationResult;
      setActiveMatch({
        leadName: target.name,
        leadPhone: target.phone,
        leadEmail: target.email,
        qualification: qual,
      });
      setEditableReply(qual.suggestedReply || '');

      onLeadMatched(target.id, {
        qualificationScore: qual.score,
        matchedProperties: qual.matchedProperties,
        suggestedReply: qual.suggestedReply,
        tags: qual.tags || [],
        matchedRuleReasons: qual.matchedRuleReasons || [],
      });

      onLogActivity({
        title: `Matched Listings for ${target.name}`,
        detail: `${qual.tier} (${qual.score}/100) · Top match: ${
          qual.matchedProperties[0]?.title || 'Portfolio overview'
        }`,
        category: 'AI_TASK',
        channelOrTool: qual.usedAiModel || 'Auto-Matcher',
      });
    } catch (err: any) {
      setMatchError(err?.message || 'Could not match properties right now.');
    } finally {
      setMatchingExisting(false);
    }
  };

  const handleSendMatchedReplyOnWhatsApp = async () => {
    if (!activeMatch) return;
    if (!waStatus?.connected) {
      setMatchedWaNotice({
        type: 'error',
        text: 'Connect WhatsApp Business first in the WhatsApp tab.',
      });
      return;
    }
    const phone = activeMatch.leadPhone;
    if (!phone || phone === 'Not provided') {
      setMatchedWaNotice({
        type: 'error',
        text: 'This lead does not have a phone number saved.',
      });
      return;
    }

    setSendingMatchedWa(true);
    setMatchedWaNotice(null);
    try {
      const res = await fetch('/api/whatsapp/send', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          to: phone,
          message: editableReply.trim(),
          leadName: activeMatch.leadName,
          matchedProperties: activeMatch.qualification.matchedProperties,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'WhatsApp send failed.');
      }
      const mediaNote =
        data.imagesSent || data.videosSent
          ? ` (${data.imagesSent || 0} photos, ${data.videosSent || 0} video)`
          : '';
      setMatchedWaNotice({
        type: 'success',
        text: `Sent on WhatsApp${mediaNote} to ${data.to} (ID: ${data.messageId}).`,
      });
      onLogActivity({
        title: `WhatsApp Reply Sent to ${activeMatch.leadName}`,
        detail: `Delivered matched listings${mediaNote} to ${data.to}.`,
        category: 'CHANNEL_DISPATCH',
        channelOrTool: 'WhatsApp Business',
      });
      fetchWhatsAppStatus();
    } catch (err: any) {
      setMatchedWaNotice({
        type: 'error',
        text: err?.message || 'Could not send WhatsApp message.',
      });
    } finally {
      setSendingMatchedWa(false);
    }
  };

  const handleStartWhatsAppQr = async (forceRestart = false) => {
    setStartingQr(true);
    setWaConnectNotice(null);
    try {
      const res = await fetch('/api/whatsapp/qr/start', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({ forceRestart }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not generate WhatsApp QR code.');
      }
      setWaStatus((prev) => ({
        status: data.status,
        connected: Boolean(data.connected),
        qrDataUrl: data.qrDataUrl || null,
        qrUpdatedAt: data.qrUpdatedAt || null,
        pairingCode: data.pairingCode || null,
        phoneNumber: data.phoneNumber || '',
        displayName: data.displayName || '',
        lastError: data.lastError || null,
        autoReplyEnabled: Boolean(data.autoReplyEnabled),
        recentMessages: prev?.recentMessages || [],
      }));
      if (data.connected) {
        setWaConnectNotice({
          type: 'success',
          text: `Connected ${data.displayName || 'WhatsApp'} (${data.phoneNumber}).`,
        });
        onLogActivity({
          title: `Connected WhatsApp (${data.phoneNumber})`,
          detail: 'Paired via QR code scan.',
          category: 'SYSTEM',
          channelOrTool: 'WhatsApp',
        });
      }
    } catch (err: any) {
      setWaConnectNotice({
        type: 'error',
        text: err?.message || 'Could not start WhatsApp QR session.',
      });
    } finally {
      setStartingQr(false);
    }
  };

  const handleRequestPairingCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setRequestingCode(true);
    setWaConnectNotice(null);
    try {
      const res = await fetch('/api/whatsapp/pairing-code', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({ phoneNumber: pairPhoneInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not generate pairing code.');
      }
      setWaStatus((prev) => ({
        status: data.status,
        connected: Boolean(data.connected),
        qrDataUrl: null,
        qrUpdatedAt: null,
        pairingCode: data.pairingCode || null,
        phoneNumber: data.phoneNumber || '',
        displayName: data.displayName || '',
        lastError: data.lastError || null,
        autoReplyEnabled: Boolean(data.autoReplyEnabled),
        recentMessages: prev?.recentMessages || [],
      }));
    } catch (err: any) {
      setWaConnectNotice({
        type: 'error',
        text: err?.message || 'Could not request pairing code.',
      });
    } finally {
      setRequestingCode(false);
    }
  };

  const handleToggleWaAutoReply = async (nextVal: boolean) => {
    setWaAutoReply(nextVal);
    try {
      await fetch('/api/whatsapp/settings', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          autoReplyEnabled: nextVal,
          assistantPrompt: waAssistantPrompt,
        }),
      });
      setWaStatus((prev) =>
        prev ? { ...prev, autoReplyEnabled: nextVal } : prev
      );
    } catch {
      setWaAutoReply(!nextVal);
    }
  };

  const handleSaveWaAssistantPrompt = async () => {
    setSavingWaPrompt(true);
    setWaConnectNotice(null);
    try {
      const res = await fetch('/api/whatsapp/settings', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          autoReplyEnabled: waAutoReply,
          assistantPrompt: waAssistantPrompt.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not save instructions.');
      }
      setWaConnectNotice({
        type: 'success',
        text: 'WhatsApp AI assistant instructions saved.',
      });
    } catch (err: any) {
      setWaConnectNotice({
        type: 'error',
        text: err?.message || 'Could not save instructions.',
      });
    } finally {
      setSavingWaPrompt(false);
    }
  };

  const handleDraftWaMessage = async () => {
    setDraftingWaReply(true);
    setWaSendNotice(null);
    try {
      const matchedLead = leads.find(
        (l) =>
          sendToPhone.trim() &&
          l.phone.replace(/[^\d]/g, '') === sendToPhone.replace(/[^\d]/g, '')
      );
      const res = await fetch('/api/whatsapp/draft-reply', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          recipientPhone: sendToPhone.trim(),
          recipientName: matchedLead?.name || '',
          promptNote: sendMessageText.trim(),
          properties,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not draft AI reply.');
      }
      setSendMessageText(data.draft || '');
    } catch (err: any) {
      setWaSendNotice({
        type: 'error',
        text: err?.message || 'Could not generate AI draft.',
      });
    } finally {
      setDraftingWaReply(false);
    }
  };

  const handleDisconnectWhatsApp = async () => {
    setDisconnectingWa(true);
    setWaConnectNotice(null);
    try {
      const res = await fetch('/api/whatsapp/disconnect', {
        method: 'POST',
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      if (res.ok) {
        setWaAutoReply(false);
        setWaConnectNotice({
          type: 'success',
          text: 'WhatsApp disconnected cleanly.',
        });
        fetchWhatsAppStatus(true);
      }
    } finally {
      setDisconnectingWa(false);
    }
  };

  const handleSendTestWhatsApp = async (e: React.FormEvent) => {
    e.preventDefault();
    setSendingWaTest(true);
    setWaSendNotice(null);
    try {
      const res = await fetch('/api/whatsapp/send', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({
          to: sendToPhone.trim(),
          message: sendMessageText.trim(),
          leadName: sendToPhone.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not send message.');
      }
      setWaSendNotice({
        type: 'success',
        text: `Message sent to ${data.to} (ID: ${data.messageId}).`,
      });
      onLogActivity({
        title: `WhatsApp Test Sent to ${data.to}`,
        detail: sendMessageText.trim().slice(0, 120),
        category: 'CHANNEL_DISPATCH',
        channelOrTool: 'WhatsApp Business',
      });
      fetchWhatsAppStatus();
    } catch (err: any) {
      setWaSendNotice({
        type: 'error',
        text: err?.message || 'Message failed to send.',
      });
    } finally {
      setSendingWaTest(false);
    }
  };

  const fullFormUrl = formConfig ? `${origin}${formConfig.formPath}` : '';

  return (
    <div className="flex-1 overflow-y-auto bg-[#FAF9F7]">
      <div className="max-w-6xl mx-auto px-5 sm:px-8 py-6 space-y-6">
        {/* Page Header + Editorial Underline Channel Switcher */}
        <div className="border-b border-zinc-200/80 space-y-4">
          <div>
            <div className="text-[11px] uppercase tracking-[0.14em] text-zinc-400">
              Omnichannel Acquisition
            </div>
            <h1 className="font-serif text-2xl sm:text-3xl font-medium tracking-tight text-zinc-950 mt-0.5">
              Channels &amp; Lead Intake
            </h1>
            <p className="text-sm text-zinc-500 mt-1">
              Capture website inquiries, match properties automatically, and reply across WhatsApp, Email, Instagram, and Facebook.
            </p>
          </div>

          {!canManageChannels && (
            <div className="px-4 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
              Channel configuration rights are restricted by your workspace administrator. You can view inbound website leads below.
            </div>
          )}

          <div className="flex items-center gap-1 overflow-x-auto -mb-px">
            <button
              type="button"
              onClick={() => setSection('lead_form')}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                section === 'lead_form'
                  ? 'border-zinc-950 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              Website Form
            </button>
            {canManageChannels && (
              <>
            <button
              type="button"
              onClick={() => setSection('whatsapp')}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                section === 'whatsapp'
                  ? 'border-zinc-950 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              WhatsApp
              {waStatus?.connected && (
                <span className="text-[11px] font-medium text-emerald-700">
                  · Live
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setSection('gmail')}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                section === 'gmail'
                  ? 'border-zinc-950 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              <Mail className="w-3.5 h-3.5" />
              Gmail
              {(Boolean(googleToken && googleEmail) ||
                universalEmailConnected) && (
                <span className="text-[11px] font-medium text-emerald-700">
                  · Live
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setSection('instagram')}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                section === 'instagram'
                  ? 'border-zinc-950 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              <Instagram className="w-3.5 h-3.5" />
              Instagram
              {instagramConnected && (
                <span className="text-[11px] font-medium text-emerald-700">
                  · Live
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setSection('facebook')}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                section === 'facebook'
                  ? 'border-zinc-950 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              <Facebook className="w-3.5 h-3.5" />
              Facebook
              {facebookConnected && (
                <span className="text-[11px] font-medium text-emerald-700">
                  · Live
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setSection('nango')}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                section === 'nango'
                  ? 'border-zinc-950 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              <Link2 className="w-3.5 h-3.5" />
              Apps &amp; Calendars
              {nangoConnectedCount > 0 && (
                <span className="text-[11px] font-medium text-emerald-700 tabular-nums">
                  · {nangoConnectedCount}
                </span>
              )}
            </button>
              </>
            )}
          </div>
        </div>

        {/* Sleek 1-Row 24/7 Autopilot Command Strip (Expandable Rules & Feed) */}
        {autopilotStatus && (
          <div className="bg-white border border-zinc-200/80 rounded-xl px-5 py-3 space-y-3">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs min-w-0">
                <span className="font-semibold text-zinc-950">
                  24/7 Autopilot
                </span>
                <span
                  className={`font-medium ${
                    autopilotStatus.enabled
                      ? 'text-emerald-700'
                      : 'text-zinc-500'
                  }`}
                >
                  {autopilotStatus.enabled ? 'Active' : 'Paused'}
                </span>
                <span className="text-zinc-300" aria-hidden="true">
                  ·
                </span>
                <span className="text-zinc-500 font-mono tabular-nums text-[11px]">
                  {
                    [
                      autopilotStatus.autoReplyEmail,
                      autopilotStatus.autoReplyWhatsapp,
                      autopilotStatus.autoReplyInstagram,
                      autopilotStatus.autoReplyFacebook,
                      autopilotStatus.autoCaptureBookings,
                    ].filter(Boolean).length
                  }
                  /5 rules enabled
                </span>
                {autopilotStatus.lastSyncedAt && (
                  <>
                    <span className="text-zinc-300" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-[11px] text-zinc-400 tabular-nums">
                      Synced{' '}
                      {new Date(autopilotStatus.lastSyncedAt).toLocaleTimeString(
                        [],
                        { hour: '2-digit', minute: '2-digit' }
                      )}
                    </span>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setAutopilotExpanded((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-500" />
                  <span>Channel Rules</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-zinc-400 transition-transform ${
                      autopilotExpanded ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                <button
                  type="button"
                  disabled={syncingAutopilot}
                  onClick={() => void handleManualAutopilotSync()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      syncingAutopilot ? 'animate-spin' : ''
                    }`}
                  />
                  {syncingAutopilot ? 'Syncing...' : 'Sync Inboxes'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void updateAutopilotSettings({
                      enabled: !autopilotStatus.enabled,
                    })
                  }
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    autopilotStatus.enabled
                      ? 'bg-zinc-950 text-white hover:bg-zinc-800'
                      : 'border border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-50'
                  }`}
                >
                  {autopilotStatus.enabled ? 'Autopilot On' : 'Turn On'}
                </button>
              </div>
            </div>

            {autopilotNotice && (
              <div className="text-xs text-emerald-800 bg-emerald-50/80 border border-emerald-200 rounded-lg px-3 py-1.5">
                {autopilotNotice}
              </div>
            )}

            {autopilotExpanded && (
              <div className="pt-3 border-t border-zinc-100 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs text-zinc-700">
                  <label className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200/80 bg-[#FAF9F7] px-3 py-2 cursor-pointer">
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={autopilotStatus.autoReplyEmail}
                        onChange={(e) =>
                          void updateAutopilotSettings({
                            autoReplyEmail: e.target.checked,
                          })
                        }
                        className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-950 shrink-0"
                      />
                      <span className="font-medium text-zinc-800 truncate">
                        Gmail
                      </span>
                    </span>
                    <span
                      className={`text-[10px] font-medium shrink-0 ${
                        autopilotStatus.connectedChannels.email
                          ? 'text-emerald-700'
                          : 'text-zinc-400'
                      }`}
                    >
                      {autopilotStatus.connectedChannels.email
                        ? 'Live'
                        : 'Offline'}
                    </span>
                  </label>

                  <label className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200/80 bg-[#FAF9F7] px-3 py-2 cursor-pointer">
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={autopilotStatus.autoReplyWhatsapp}
                        onChange={(e) =>
                          void updateAutopilotSettings({
                            autoReplyWhatsapp: e.target.checked,
                          })
                        }
                        className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-950 shrink-0"
                      />
                      <span className="font-medium text-zinc-800 truncate">
                        WhatsApp
                      </span>
                    </span>
                    <span
                      className={`text-[10px] font-medium shrink-0 ${
                        autopilotStatus.connectedChannels.whatsapp
                          ? 'text-emerald-700'
                          : 'text-zinc-400'
                      }`}
                    >
                      {autopilotStatus.connectedChannels.whatsapp
                        ? 'Live'
                        : 'Offline'}
                    </span>
                  </label>

                  <label className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200/80 bg-[#FAF9F7] px-3 py-2 cursor-pointer">
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={autopilotStatus.autoReplyInstagram}
                        onChange={(e) =>
                          void updateAutopilotSettings({
                            autoReplyInstagram: e.target.checked,
                          })
                        }
                        className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-950 shrink-0"
                      />
                      <span className="font-medium text-zinc-800 truncate">
                        Instagram
                      </span>
                    </span>
                    <span
                      className={`text-[10px] font-medium shrink-0 ${
                        autopilotStatus.connectedChannels.instagram
                          ? 'text-emerald-700'
                          : 'text-zinc-400'
                      }`}
                    >
                      {autopilotStatus.connectedChannels.instagram
                        ? 'Live'
                        : 'Offline'}
                    </span>
                  </label>

                  <label className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200/80 bg-[#FAF9F7] px-3 py-2 cursor-pointer">
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={autopilotStatus.autoReplyFacebook}
                        onChange={(e) =>
                          void updateAutopilotSettings({
                            autoReplyFacebook: e.target.checked,
                          })
                        }
                        className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-950 shrink-0"
                      />
                      <span className="font-medium text-zinc-800 truncate">
                        Facebook
                      </span>
                    </span>
                    <span
                      className={`text-[10px] font-medium shrink-0 ${
                        autopilotStatus.connectedChannels.facebook
                          ? 'text-emerald-700'
                          : 'text-zinc-400'
                      }`}
                    >
                      {autopilotStatus.connectedChannels.facebook
                        ? 'Live'
                        : 'Offline'}
                    </span>
                  </label>

                  <label className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200/80 bg-[#FAF9F7] px-3 py-2 cursor-pointer">
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={autopilotStatus.autoCaptureBookings}
                        onChange={(e) =>
                          void updateAutopilotSettings({
                            autoCaptureBookings: e.target.checked,
                          })
                        }
                        className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-950 shrink-0"
                      />
                      <span className="font-medium text-zinc-800 truncate">
                        Bookings
                      </span>
                    </span>
                    <span
                      className={`text-[10px] font-medium shrink-0 ${
                        autopilotStatus.connectedChannels.calendar
                          ? 'text-emerald-700'
                          : 'text-zinc-400'
                      }`}
                    >
                      {autopilotStatus.connectedChannels.calendar
                        ? 'Live'
                        : 'Offline'}
                    </span>
                  </label>
                </div>

                {autopilotStatus.recentEvents.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                      Recent Automated Activity
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {autopilotStatus.recentEvents.slice(0, 4).map((ev) => (
                        <div
                          key={ev.id}
                          className="flex items-start justify-between gap-2 rounded-lg bg-[#FAF9F7] border border-zinc-200/70 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-medium text-zinc-900">
                              {ev.channel} · {ev.sender}
                            </span>
                            <p className="text-zinc-600 truncate">
                              {ev.summary}
                            </p>
                          </div>
                          <span className="text-[10px] font-mono text-zinc-400 tabular-nums shrink-0">
                            {new Date(ev.timestamp).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* SECTION 1: WEBSITE LEAD FORM + AUTO-QUALIFICATION & MATCHING      */}
        {/* ================================================================= */}
        {section === 'lead_form' && (
          <div className="space-y-6">
            {/* Shareable Link + Settings Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Shareable Lead Form */}
              <div className="lg:col-span-7 bg-white border border-zinc-200/80 rounded-xl p-6 space-y-5 flex flex-col justify-between">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-zinc-950">
                      Shareable Buyer Inquiry Form
                    </h2>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Share this page link in your social bio or campaigns—every
                      submission saves to CRM Leads with matched listings.
                    </p>
                  </div>
                  {fullFormUrl && (
                    <a
                      href={fullFormUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap shrink-0"
                    >
                      Open Form
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>

                {loadingConfig ? (
                  <div className="text-sm text-zinc-500 py-4">
                    Loading your workspace lead form...
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-zinc-700">
                      Direct Inquiry Link
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        value={fullFormUrl}
                        className="flex-1 rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono text-zinc-700 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => copyText('form_url', fullFormUrl)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {copiedKey === 'form_url' ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copy Link
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Form Behavior Settings */}
              <form
                onSubmit={handleSaveFormSettings}
                className="lg:col-span-5 bg-white border border-zinc-200/80 rounded-xl p-6 flex flex-col justify-between gap-5"
              >
                <div className="space-y-4">
                  <div>
                    <h2 className="text-base font-semibold text-zinc-950">
                      Automation Settings
                    </h2>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Control branding and what happens automatically when a
                      buyer submits the form.
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                      Agency Name Shown on Form
                    </label>
                    <input
                      type="text"
                      value={agencyNameInput}
                      onChange={(e) => setAgencyNameInput(e.target.value)}
                      placeholder="Estate Flow Ai"
                      className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3.5 py-2 text-sm text-zinc-900 focus:bg-white focus:border-zinc-900 focus:outline-none"
                    />
                  </div>

                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoQualify}
                      onChange={(e) => setAutoQualify(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-zinc-300 accent-zinc-950"
                    />
                    <span className="text-xs text-zinc-600 leading-relaxed">
                      <strong className="block text-zinc-900 font-medium">
                        Auto-qualify &amp; match properties
                      </strong>
                      Score every new inquiry (Hot/Warm/Cold) and shortlist up
                      to 3 active listings from your inventory.
                    </span>
                  </label>

                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoReplyWaOnForm}
                      onChange={(e) => setAutoReplyWaOnForm(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-zinc-300 accent-zinc-950"
                    />
                    <span className="text-xs text-zinc-600 leading-relaxed">
                      <strong className="block text-zinc-900 font-medium">
                        Auto-send matched listings on WhatsApp
                      </strong>
                      Requires WhatsApp Business connected in the next tab.
                    </span>
                  </label>
                </div>

                <div className="space-y-3">
                  {settingsNotice && (
                    <div
                      className={`rounded-lg px-3 py-2 text-xs flex items-center gap-2 ${
                        settingsNotice.type === 'success'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-rose-50 text-rose-700 border border-rose-200'
                      }`}
                    >
                      {settingsNotice.type === 'success' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{settingsNotice.text}</span>
                    </div>
                  )}
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="w-full rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {savingSettings ? 'Saving...' : 'Save Automation Settings'}
                  </button>
                </div>
              </form>
            </div>

            {/* Customizable AI Lead Qualification Scoring Rules & Tags */}
            <div className="bg-white border border-zinc-200/80 rounded-xl p-6 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-zinc-100 pb-4">
                <div>
                  <h2 className="text-base font-semibold text-zinc-950">
                    AI Lead Qualification Scoring Rules &amp; Tags
                  </h2>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    Define point bonuses, tier thresholds, custom AI evaluation
                    instructions, and automatic lead tags applied across intake
                    and messaging.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleResetQualificationDefaults}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset Defaults
                  </button>
                  <button
                    type="button"
                    disabled={savingQualConfig}
                    onClick={handleSaveQualificationConfig}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-950 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    {savingQualConfig ? 'Saving...' : 'Save Rules & Tags'}
                  </button>
                </div>
              </div>

              {qualNotice && (
                <div
                  className={`rounded-lg px-3.5 py-2.5 text-xs flex items-center gap-2 ${
                    qualNotice.type === 'success'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-rose-50 text-rose-700 border border-rose-200'
                  }`}
                >
                  {qualNotice.type === 'success' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{qualNotice.text}</span>
                </div>
              )}

              {/* Thresholds & Custom AI Criteria */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                <div className="lg:col-span-5 grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1">
                      Base Score
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={80}
                      value={qualConfig.baseScore}
                      onChange={(e) =>
                        setQualConfig((prev) => ({
                          ...prev,
                          baseScore: Number(e.target.value) || 45,
                        }))
                      }
                      className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono tabular-nums text-zinc-900 focus:bg-white focus:border-zinc-900 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1">
                      Hot Tier (&ge;)
                    </label>
                    <input
                      type="number"
                      min={40}
                      max={99}
                      value={qualConfig.hotThreshold}
                      onChange={(e) =>
                        setQualConfig((prev) => ({
                          ...prev,
                          hotThreshold: Number(e.target.value) || 80,
                        }))
                      }
                      className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono tabular-nums text-emerald-700 focus:bg-white focus:border-zinc-900 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1">
                      Warm Tier (&ge;)
                    </label>
                    <input
                      type="number"
                      min={20}
                      max={95}
                      value={qualConfig.warmThreshold}
                      onChange={(e) =>
                        setQualConfig((prev) => ({
                          ...prev,
                          warmThreshold: Number(e.target.value) || 60,
                        }))
                      }
                      className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono tabular-nums text-amber-700 focus:bg-white focus:border-zinc-900 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="lg:col-span-7">
                  <label className="block text-xs font-medium text-zinc-700 mb-1">
                    Custom AI Qualification Criteria
                  </label>
                  <textarea
                    rows={2}
                    value={qualConfig.customAiCriteria}
                    onChange={(e) =>
                      setQualConfig((prev) => ({
                        ...prev,
                        customAiCriteria: e.target.value,
                      }))
                    }
                    placeholder="Describe buyer signals your AI should prioritize or penalize..."
                    className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 focus:bg-white focus:border-zinc-900 focus:outline-none leading-relaxed"
                  />
                </div>
              </div>

              {/* Rules & Tags Editor Split */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-2 border-t border-zinc-100">
                {/* Scoring Rules Column */}
                <div className="lg:col-span-7 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-zinc-950">
                        Scoring Rules
                      </h3>
                      <p className="text-xs text-zinc-500">
                        Each matching rule adjusts the lead score and optionally
                        applies a tag.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddRule}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Rule
                    </button>
                  </div>

                  {qualConfig.rules.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-zinc-200 p-6 text-center text-xs text-zinc-500">
                      No scoring rules configured yet. Click Add Rule to create
                      your first qualification criterion.
                    </div>
                  ) : (
                    <div className="divide-y divide-zinc-100 border border-zinc-200/80 rounded-lg overflow-hidden">
                      {qualConfig.rules.map((rule) => {
                        const needsValue =
                          rule.condition === 'min_amount' ||
                          rule.condition === 'contains_any';
                        return (
                          <div
                            key={rule.id}
                            className={`p-3.5 space-y-2.5 transition-colors ${
                              rule.enabled ? 'bg-white' : 'bg-[#FAF9F7] opacity-75'
                            }`}
                          >
                            <div className="flex items-center gap-2.5">
                              <input
                                type="checkbox"
                                checked={rule.enabled}
                                onChange={(e) =>
                                  handleUpdateRule(rule.id, {
                                    enabled: e.target.checked,
                                  })
                                }
                                aria-label={`Enable ${rule.label}`}
                                className="h-4 w-4 rounded border-zinc-300 accent-zinc-950 shrink-0 cursor-pointer"
                              />
                              <input
                                type="text"
                                value={rule.label}
                                onChange={(e) =>
                                  handleUpdateRule(rule.id, {
                                    label: e.target.value,
                                  })
                                }
                                placeholder="Rule name"
                                className="flex-1 min-w-0 rounded-md border border-zinc-200 bg-[#FAF9F7] px-2.5 py-1.5 text-xs font-medium text-zinc-900 focus:bg-white focus:border-zinc-900 focus:outline-none"
                              />
                              <div className="flex items-center gap-1 shrink-0">
                                <span className="text-[11px] text-zinc-500">
                                  Pts
                                </span>
                                <input
                                  type="number"
                                  min={-50}
                                  max={50}
                                  value={rule.points}
                                  onChange={(e) =>
                                    handleUpdateRule(rule.id, {
                                      points: Number(e.target.value) || 0,
                                    })
                                  }
                                  className={`w-16 rounded-md border border-zinc-200 bg-[#FAF9F7] px-2 py-1.5 text-xs font-mono font-semibold tabular-nums text-right focus:bg-white focus:border-zinc-900 focus:outline-none ${
                                    rule.points >= 0
                                      ? 'text-emerald-700'
                                      : 'text-rose-700'
                                  }`}
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => handleRemoveRule(rule.id)}
                                title="Delete rule"
                                className="p-1.5 rounded-md text-zinc-400 hover:text-rose-600 hover:bg-rose-50 transition-colors shrink-0 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 pl-6">
                              <select
                                value={rule.field}
                                onChange={(e) =>
                                  handleUpdateRule(rule.id, {
                                    field: e.target.value as QualificationRuleField,
                                  })
                                }
                                className="sm:col-span-3 rounded-md border border-zinc-200 bg-[#FAF9F7] px-2 py-1.5 text-[11px] text-zinc-800 focus:bg-white focus:border-zinc-900 focus:outline-none"
                              >
                                <option value="budget">Budget</option>
                                <option value="timeline">Timeline</option>
                                <option value="contact">Contact Info</option>
                                <option value="intent">Property / Intent</option>
                                <option value="keywords">Any Inquiry Text</option>
                              </select>

                              <select
                                value={rule.condition}
                                onChange={(e) =>
                                  handleUpdateRule(rule.id, {
                                    condition: e.target
                                      .value as QualificationRuleCondition,
                                  })
                                }
                                className="sm:col-span-3 rounded-md border border-zinc-200 bg-[#FAF9F7] px-2 py-1.5 text-[11px] text-zinc-800 focus:bg-white focus:border-zinc-900 focus:outline-none"
                              >
                                <option value="min_amount">At least ($)</option>
                                <option value="contains_any">Contains keywords</option>
                                <option value="has_phone_and_email">
                                  Has phone &amp; email
                                </option>
                                <option value="has_phone_or_email">
                                  Has phone or email
                                </option>
                                <option value="not_empty">Is provided</option>
                              </select>

                              <input
                                type="text"
                                disabled={!needsValue}
                                value={needsValue ? rule.value : ''}
                                onChange={(e) =>
                                  handleUpdateRule(rule.id, {
                                    value: e.target.value,
                                  })
                                }
                                placeholder={
                                  rule.condition === 'min_amount'
                                    ? 'e.g. 500000'
                                    : needsValue
                                    ? 'Comma-separated keywords'
                                    : 'No value needed'
                                }
                                className="sm:col-span-3 rounded-md border border-zinc-200 bg-[#FAF9F7] px-2.5 py-1.5 text-[11px] text-zinc-800 disabled:opacity-45 focus:bg-white focus:border-zinc-900 focus:outline-none"
                              />

                              <select
                                value={rule.tag || ''}
                                onChange={(e) =>
                                  handleUpdateRule(rule.id, {
                                    tag: e.target.value || undefined,
                                  })
                                }
                                className="sm:col-span-3 rounded-md border border-zinc-200 bg-[#FAF9F7] px-2 py-1.5 text-[11px] text-zinc-800 focus:bg-white focus:border-zinc-900 focus:outline-none"
                              >
                                <option value="">No auto-tag</option>
                                {qualConfig.availableTags.map((t) => (
                                  <option key={t.id} value={t.name}>
                                    Tag: {t.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Custom Lead Tags Library Column */}
                <div className="lg:col-span-5 space-y-3">
                  <div>
                    <h3 className="text-sm font-semibold text-zinc-950">
                      Lead Tags Library
                    </h3>
                    <p className="text-xs text-zinc-500">
                      Tags can be linked to scoring rules or triggered
                      automatically by buyer keywords.
                    </p>
                  </div>

                  <div className="divide-y divide-zinc-100 border border-zinc-200/80 rounded-lg overflow-hidden">
                    {qualConfig.availableTags.map((tag) => {
                      const style =
                        TAG_COLOR_STYLES[tag.color] || TAG_COLOR_STYLES.slate;
                      return (
                        <div
                          key={tag.id}
                          className="p-3 bg-white flex flex-col gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${style.badge}`}
                            >
                              <Tag className="w-3 h-3" />
                              {tag.name}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <select
                                value={tag.color}
                                onChange={(e) =>
                                  handleUpdateTag(tag.id, {
                                    color: e.target.value as LeadTagColor,
                                  })
                                }
                                aria-label={`Color for ${tag.name}`}
                                className="rounded border border-zinc-200 bg-[#FAF9F7] px-2 py-1 text-[11px] text-zinc-700 focus:outline-none"
                              >
                                <option value="emerald">Emerald</option>
                                <option value="blue">Blue</option>
                                <option value="violet">Violet</option>
                                <option value="amber">Amber</option>
                                <option value="rose">Rose</option>
                                <option value="slate">Slate</option>
                              </select>
                              <button
                                type="button"
                                onClick={() => handleRemoveTag(tag.id)}
                                title="Remove tag"
                                className="p-1 rounded text-zinc-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                          <input
                            type="text"
                            value={tag.keywords || ''}
                            onChange={(e) =>
                              handleUpdateTag(tag.id, {
                                keywords: e.target.value,
                              })
                            }
                            placeholder="Optional auto-apply keywords (e.g. investor, roi)"
                            className="w-full rounded-md border border-zinc-200 bg-[#FAF9F7] px-2.5 py-1.5 text-[11px] text-zinc-800 focus:bg-white focus:border-zinc-900 focus:outline-none"
                          />
                        </div>
                      );
                    })}
                  </div>

                  {/* Add Custom Tag Bar */}
                  <div className="rounded-lg border border-zinc-200/80 bg-[#FAF9F7] p-3 space-y-2">
                    <div className="text-[11px] font-medium text-zinc-700">
                      Create New Tag
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={newTagName}
                        onChange={(e) => setNewTagName(e.target.value)}
                        placeholder="Tag name (e.g. Relocation)"
                        className="flex-1 min-w-0 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 focus:border-zinc-900 focus:outline-none"
                      />
                      <select
                        value={newTagColor}
                        onChange={(e) =>
                          setNewTagColor(e.target.value as LeadTagColor)
                        }
                        className="rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-xs text-zinc-800 focus:border-zinc-900 focus:outline-none"
                      >
                        <option value="emerald">Emerald</option>
                        <option value="blue">Blue</option>
                        <option value="violet">Violet</option>
                        <option value="amber">Amber</option>
                        <option value="rose">Rose</option>
                        <option value="slate">Slate</option>
                      </select>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={newTagKeywords}
                        onChange={(e) => setNewTagKeywords(e.target.value)}
                        placeholder="Auto-apply keywords (optional)"
                        className="flex-1 min-w-0 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 focus:border-zinc-900 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleAddTag}
                        disabled={!newTagName.trim()}
                        className="inline-flex items-center gap-1 rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Tag
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Interactive Test & Existing Lead Matching Grid (Segmented Single Left Panel) */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Column: Segmented CRM Lead Matcher OR Live Form Test */}
              <div className="lg:col-span-5 bg-white border border-zinc-200/80 rounded-xl p-6 space-y-5">
                <div className="inline-flex rounded-lg bg-zinc-100 p-1 w-full">
                  <button
                    type="button"
                    onClick={() => setLeadFormToolMode('match')}
                    className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      leadFormToolMode === 'match'
                        ? 'bg-white text-zinc-950 border border-zinc-200/70'
                        : 'text-zinc-600 hover:text-zinc-950'
                    }`}
                  >
                    Match CRM Lead
                  </button>
                  <button
                    type="button"
                    onClick={() => setLeadFormToolMode('test')}
                    className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      leadFormToolMode === 'test'
                        ? 'bg-white text-zinc-950 border border-zinc-200/70'
                        : 'text-zinc-600 hover:text-zinc-950'
                    }`}
                  >
                    Test Live Form
                  </button>
                </div>

                {leadFormToolMode === 'match' ? (
                  <div className="space-y-4">
                    <div>
                      <h2 className="text-base font-semibold text-zinc-950">
                        Match Existing CRM Lead
                      </h2>
                      <p className="text-xs text-zinc-500 mt-0.5">
                        Score any lead in your pipeline against your{' '}
                        <span className="tabular-nums font-medium text-zinc-700">
                          {properties.length}
                        </span>{' '}
                        properties and draft a ready-to-send reply.
                      </p>
                    </div>

                    <div className="space-y-3">
                      <select
                        value={selectedLeadId}
                        onChange={(e) => setSelectedLeadId(e.target.value)}
                        className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 focus:bg-white focus:border-zinc-900 focus:outline-none"
                      >
                        {leads.length === 0 ? (
                          <option value="">No leads in CRM yet</option>
                        ) : (
                          leads.map((lead) => (
                            <option key={lead.id} value={lead.id}>
                              {lead.name} — {lead.budget} (
                              {lead.propertyInterest})
                            </option>
                          ))
                        )}
                      </select>
                      <button
                        type="button"
                        disabled={matchingExisting || !selectedLeadId}
                        onClick={handleMatchExistingLead}
                        className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-zinc-950 px-3.5 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                        {matchingExisting
                          ? 'Matching...'
                          : 'Match Properties with AI'}
                      </button>
                    </div>

                    {matchError && (
                      <p className="text-xs text-rose-600">{matchError}</p>
                    )}
                  </div>
                ) : (
                  <form onSubmit={handleSubmitTestLead} className="space-y-4">
                    <div>
                      <h2 className="text-base font-semibold text-zinc-950">
                        Test Your Lead Form Live
                      </h2>
                      <p className="text-xs text-zinc-500 mt-0.5">
                        Submits a real inquiry through your public endpoint and
                        adds it to your Leads tab.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-zinc-700 mb-1">
                          Buyer Name
                        </label>
                        <input
                          type="text"
                          required
                          value={testName}
                          onChange={(e) => setTestName(e.target.value)}
                          className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 focus:bg-white focus:border-zinc-900 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-zinc-700 mb-1">
                          Phone / WhatsApp
                        </label>
                        <input
                          type="text"
                          value={testPhone}
                          onChange={(e) => setTestPhone(e.target.value)}
                          className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 focus:bg-white focus:border-zinc-900 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-zinc-700 mb-1">
                          Budget
                        </label>
                        <input
                          type="text"
                          value={testBudget}
                          onChange={(e) => setTestBudget(e.target.value)}
                          className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 focus:bg-white focus:border-zinc-900 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-zinc-700 mb-1">
                          Timeline
                        </label>
                        <select
                          value={testTimeline}
                          onChange={(e) => setTestTimeline(e.target.value)}
                          className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 focus:bg-white focus:border-zinc-900 focus:outline-none"
                        >
                          <option value="Immediate">Immediate</option>
                          <option value="Within 30 Days">Within 30 Days</option>
                          <option value="60–90 Days">60–90 Days</option>
                          <option value="Just Browsing">Just Browsing</option>
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-zinc-700 mb-1">
                          Preferred Area / Property Type
                        </label>
                        <input
                          type="text"
                          value={testInterest}
                          onChange={(e) => setTestInterest(e.target.value)}
                          className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 focus:bg-white focus:border-zinc-900 focus:outline-none"
                        />
                      </div>
                    </div>

                    {testLeadError && (
                      <p className="text-xs text-rose-600">{testLeadError}</p>
                    )}

                    <button
                      type="submit"
                      disabled={runningTestLead || !formConfig}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {runningTestLead
                        ? 'Capturing & Matching...'
                        : 'Run Test Inquiry'}
                    </button>
                  </form>
                )}
              </div>

              {/* Right Column: Live Qualification, Matched Listings & Reply */}
              <div className="lg:col-span-7 bg-white border border-zinc-200/80 rounded-xl p-6 flex flex-col">
                <div className="flex items-center justify-between gap-3 border-b border-zinc-100 pb-4 mb-4">
                  <div>
                    <h2 className="text-base font-semibold text-zinc-950">
                      Qualification &amp; Property Match Result
                    </h2>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Run a test inquiry or match an existing lead to preview
                      shortlisted listings and send a reply.
                    </p>
                  </div>
                  {activeMatch?.qualification.usedAiModel && (
                    <span className="text-xs text-zinc-500 shrink-0">
                      {activeMatch.qualification.usedAiModel}
                    </span>
                  )}
                </div>

                {!activeMatch ? (
                  <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4">
                    <div className="w-11 h-11 rounded-xl bg-[#FAF9F7] border border-zinc-200/80 text-zinc-500 flex items-center justify-center mb-3">
                      <Sparkles className="w-5 h-5" />
                    </div>
                    <p className="text-sm font-medium text-zinc-900">
                      No match run yet
                    </p>
                    <p className="text-xs text-zinc-500 mt-1 max-w-sm">
                      Select an existing lead and click{' '}
                      <strong>Match Properties</strong>, or switch to{' '}
                      <strong>Test Live Form</strong> to preview instant scoring
                      and matched listings.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-5">
                    {/* Score Summary Strip */}
                    <div className="rounded-xl bg-[#FAF9F7] border border-zinc-200/80 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5">
                          <span className="text-sm font-semibold text-zinc-950">
                            {activeMatch.leadName}
                          </span>
                          <span
                            className={`text-xs font-semibold ${
                              activeMatch.qualification.tier === 'Hot'
                                ? 'text-emerald-700'
                                : activeMatch.qualification.tier === 'Warm'
                                ? 'text-amber-700'
                                : 'text-zinc-600'
                            }`}
                          >
                            {activeMatch.qualification.tier} Lead
                          </span>
                        </div>
                        <p className="text-xs text-zinc-600 mt-1">
                          {activeMatch.qualification.summary}
                        </p>
                        {Array.isArray(activeMatch.qualification.tags) &&
                          activeMatch.qualification.tags.length > 0 && (
                            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                              {activeMatch.qualification.tags.map((tagName) => {
                                const matchedDef = qualConfig.availableTags.find(
                                  (t) =>
                                    t.name.toLowerCase() ===
                                    tagName.toLowerCase()
                                );
                                const style =
                                  TAG_COLOR_STYLES[
                                    matchedDef?.color || 'slate'
                                  ] || TAG_COLOR_STYLES.slate;
                                return (
                                  <span
                                    key={tagName}
                                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${style.badge}`}
                                  >
                                    <Tag className="w-2.5 h-2.5" />
                                    {tagName}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        {Array.isArray(
                          activeMatch.qualification.matchedRuleReasons
                        ) &&
                          activeMatch.qualification.matchedRuleReasons.length >
                            0 && (
                            <div className="mt-2 text-[11px] text-zinc-500">
                              <span className="font-medium text-zinc-700">
                                Rules triggered:
                              </span>{' '}
                              {activeMatch.qualification.matchedRuleReasons.join(
                                ' · '
                              )}
                            </div>
                          )}
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-2xl font-semibold text-zinc-950 font-mono tabular-nums">
                          {activeMatch.qualification.score}
                          <span className="text-xs font-normal text-zinc-500">
                            /100
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-500">
                          Readiness Score
                        </div>
                      </div>
                    </div>

                    {/* Matched Properties */}
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 mb-2.5">
                        Top Matched Properties
                      </h3>
                      {activeMatch.qualification.matchedProperties.length ===
                      0 ? (
                        <p className="text-xs text-zinc-500">
                          Add active listings in the Properties tab to match
                          buyers automatically.
                        </p>
                      ) : (
                        <div className="space-y-2.5">
                          {activeMatch.qualification.matchedProperties.map(
                            (prop) => (
                              <div
                                key={prop.id}
                                className="rounded-lg border border-zinc-200/80 p-3.5 flex items-center justify-between gap-3"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="text-sm font-medium text-zinc-950 truncate">
                                      {prop.title}
                                    </span>
                                    <span className="text-xs font-medium text-emerald-700 tabular-nums shrink-0">
                                      {prop.matchScore}% match
                                    </span>
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
                                    <span className="inline-flex items-center gap-1">
                                      <MapPin className="w-3 h-3" />
                                      {[prop.address, prop.neighborhood].filter(Boolean).join(', ')}
                                    </span>
                                    {prop.beds > 0 && (
                                      <span className="inline-flex items-center gap-1 tabular-nums">
                                        <BedDouble className="w-3 h-3" />
                                        {prop.beds} bd
                                      </span>
                                    )}
                                    {prop.baths > 0 && (
                                      <span className="inline-flex items-center gap-1 tabular-nums">
                                        <Bath className="w-3 h-3" />
                                        {prop.baths} ba
                                      </span>
                                    )}
                                    {prop.sqft && (
                                      <span className="tabular-nums">
                                        {prop.sqft} sq ft
                                      </span>
                                    )}
                                  </div>
                                  {((prop.images && prop.images.length > 0) || prop.video) && (
                                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                      {prop.images?.slice(0, 4).map((imgUrl, idx) => (
                                        <img
                                          key={`${prop.id}-thumb-${idx}`}
                                          src={imgUrl}
                                          alt={`${prop.title} ${idx + 1}`}
                                          className="w-10 h-8 rounded object-cover border border-zinc-200"
                                        />
                                      ))}
                                      {prop.video && (
                                        <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-zinc-100 text-zinc-700 border border-zinc-200">
                                          Walkthrough Video Ready
                                        </span>
                                      )}
                                    </div>
                                  )}
                                  <p className="text-xs text-zinc-500 mt-1">
                                    {prop.reason}
                                  </p>
                                </div>
                                <div className="text-sm font-semibold text-zinc-950 font-mono tabular-nums shrink-0">
                                  {prop.priceFormatted}
                                </div>
                              </div>
                            )
                          )}
                        </div>
                      )}
                    </div>

                    {/* Ready-to-Send Reply */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
                          Ready-to-Send Buyer Reply
                        </label>
                        <button
                          type="button"
                          onClick={() => copyText('reply', editableReply)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 hover:text-zinc-950 cursor-pointer"
                        >
                          {copiedKey === 'reply' ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              Copy Reply
                            </>
                          )}
                        </button>
                      </div>
                      <textarea
                        rows={5}
                        value={editableReply}
                        onChange={(e) => setEditableReply(e.target.value)}
                        className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] p-3 text-xs text-zinc-900 leading-relaxed focus:bg-white focus:border-zinc-900 focus:outline-none"
                      />

                      {matchedWaNotice && (
                        <div
                          className={`rounded-lg px-3 py-2 text-xs flex items-center gap-2 ${
                            matchedWaNotice.type === 'success'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-rose-50 text-rose-700 border border-rose-200'
                          }`}
                        >
                          {matchedWaNotice.type === 'success' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          ) : (
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          )}
                          <span>{matchedWaNotice.text}</span>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <span className="text-xs text-zinc-500">
                          Recipient:{' '}
                          <strong className="text-zinc-800 font-medium">
                            {activeMatch.leadPhone ||
                              activeMatch.leadEmail ||
                              'No contact saved'}
                          </strong>
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          {activeMatch.leadEmail &&
                            activeMatch.leadEmail.includes('@') && (
                              <button
                                type="button"
                                onClick={() => {
                                  setGmailPrefill({
                                    to: activeMatch.leadEmail,
                                    recipientName: activeMatch.leadName,
                                    subject: `Shortlisted Properties for ${activeMatch.leadName}`,
                                    body: editableReply,
                                  });
                                  setSection('gmail');
                                }}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <Mail className="w-3.5 h-3.5" />
                                Review in Gmail
                              </button>
                            )}
                          {waStatus?.connected ? (
                            <button
                              type="button"
                              disabled={sendingMatchedWa || !editableReply.trim()}
                              onClick={handleSendMatchedReplyOnWhatsApp}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <MessageSquare className="w-3.5 h-3.5" />
                              {sendingMatchedWa
                                ? 'Sending...'
                                : 'Send on WhatsApp'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setSection('whatsapp')}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <MessageSquare className="w-3.5 h-3.5" />
                              Connect WhatsApp to Send
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* SECTION 2: SIMPLE QR CODE WHATSAPP CONNECTION                     */}
        {/* ================================================================= */}
        {section === 'whatsapp' && (
          <div className="space-y-6">
            {/* QR Pairing + Send Message Row */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* QR Code Pairing Card */}
              <div className="lg:col-span-7 bg-white border border-zinc-200/80 rounded-xl p-6 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-100 pb-4">
                  <div>
                    <h2 className="text-base font-semibold text-zinc-950">
                      Link Your WhatsApp
                    </h2>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Connect with an 8-digit pairing code or QR scan—works with
                      WhatsApp and WhatsApp Business.
                    </p>
                  </div>
                  {loadingWa ? (
                    <span className="text-xs text-zinc-500">Checking...</span>
                  ) : waStatus?.connected ? (
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Connected
                      </span>
                      <button
                        type="button"
                        disabled={disconnectingWa}
                        onClick={handleDisconnectWhatsApp}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 hover:text-rose-700 hover:border-rose-200 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Unplug className="w-3 h-3" />
                        Disconnect
                      </button>
                    </div>
                  ) : waStatus?.status === 'connecting' ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Completing pairing...
                    </span>
                  ) : waStatus?.status === 'qr_ready' ||
                    waStatus?.status === 'pairing_code_ready' ? (
                    <span className="text-xs font-medium text-amber-700">
                      Waiting for phone confirmation
                    </span>
                  ) : (
                    <span className="text-xs font-medium text-zinc-500">
                      Not connected
                    </span>
                  )}
                </div>

                {/* Method Switcher (hidden once connected) */}
                {!waStatus?.connected && (
                  <div className="inline-flex rounded-lg bg-zinc-100 p-1">
                    <button
                      type="button"
                      onClick={() => setWaPairMode('code')}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        waPairMode === 'code'
                          ? 'bg-white text-zinc-950 border border-zinc-200/70'
                          : 'text-zinc-600 hover:text-zinc-950'
                      }`}
                    >
                      8-Digit Phone Code (Recommended)
                    </button>
                    <button
                      type="button"
                      onClick={() => setWaPairMode('qr')}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        waPairMode === 'qr'
                          ? 'bg-white text-zinc-950 border border-zinc-200/70'
                          : 'text-zinc-600 hover:text-zinc-950'
                      }`}
                    >
                      Scan QR Code
                    </button>
                  </div>
                )}

                {/* Main Pairing / Connected Body */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-6 items-center">
                  {/* Left: Connected State OR Phone Code OR QR Box */}
                  <div className="sm:col-span-6 flex flex-col items-center justify-center">
                    {waStatus?.connected ? (
                      <div className="w-full rounded-xl border border-emerald-200 bg-emerald-50/70 p-6 text-center space-y-2.5">
                        <div className="w-11 h-11 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
                          <CheckCircle2 className="w-6 h-6" />
                        </div>
                        <div className="text-sm font-semibold text-emerald-950">
                          {waStatus.displayName || 'WhatsApp Linked'}
                        </div>
                        <div className="text-xs font-mono text-emerald-800">
                          {waStatus.phoneNumber}
                        </div>
                        <p className="text-xs text-emerald-700 pt-1">
                          Incoming buyer messages automatically capture into
                          your CRM Leads tab.
                        </p>
                      </div>
                    ) : waPairMode === 'code' ? (
                      <div className="w-full rounded-xl border border-zinc-200/80 bg-[#FAF9F7] p-5 space-y-4">
                        {waStatus?.status === 'pairing_code_ready' &&
                        waStatus.pairingCode ? (
                          <div className="text-center space-y-3">
                            <p className="text-xs font-medium text-zinc-600">
                              Enter this code in WhatsApp on your phone:
                            </p>
                            <div className="rounded-lg border border-zinc-200 bg-white px-4 py-3 text-2xl font-bold tracking-[0.22em] font-mono text-zinc-950 select-all">
                              {waStatus.pairingCode}
                            </div>
                            <div className="flex items-center justify-center gap-3 pt-1">
                              <button
                                type="button"
                                onClick={() =>
                                  copyText(
                                    'pair_code',
                                    waStatus.pairingCode || ''
                                  )
                                }
                                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                              >
                                {copiedKey === 'pair_code' ? (
                                  <>
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                    Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3.5 h-3.5" />
                                    Copy Code
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setWaStatus((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          status: 'disconnected',
                                          pairingCode: null,
                                        }
                                      : prev
                                  )
                                }
                                className="text-xs font-medium text-zinc-500 hover:text-zinc-950 cursor-pointer"
                              >
                                Change Number
                              </button>
                            </div>
                          </div>
                        ) : (
                          <form
                            onSubmit={handleRequestPairingCode}
                            className="space-y-3"
                          >
                            <div>
                              <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                                Your WhatsApp Number (with country code)
                              </label>
                              <input
                                type="tel"
                                required
                                value={pairPhoneInput}
                                onChange={(e) =>
                                  setPairPhoneInput(e.target.value)
                                }
                                placeholder="e.g. 919876543210 or 13105550199"
                                className="w-full rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-sm font-mono text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none"
                              />
                            </div>
                            <button
                              type="submit"
                              disabled={requestingCode}
                              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
                            >
                              {requestingCode ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  Generating 8-Digit Code...
                                </>
                              ) : (
                                'Get 8-Digit Pairing Code'
                              )}
                            </button>
                          </form>
                        )}
                      </div>
                    ) : waStatus?.status === 'qr_ready' && waStatus.qrDataUrl ? (
                      <div className="flex flex-col items-center gap-3">
                        <div className="p-3 rounded-xl border border-zinc-200 bg-white">
                          <img
                            src={waStatus.qrDataUrl}
                            alt="Scan this QR code with WhatsApp on your phone"
                            className="w-52 h-52 block"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={startingQr}
                          onClick={() => handleStartWhatsAppQr(true)}
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 hover:text-zinc-950 cursor-pointer"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${
                              startingQr ? 'animate-spin' : ''
                            }`}
                          />
                          Refresh QR Code
                        </button>
                      </div>
                    ) : (
                      <div className="w-full rounded-xl border border-dashed border-zinc-300 bg-[#FAF9F7] p-6 text-center space-y-3">
                        <div className="w-12 h-12 rounded-xl bg-white border border-zinc-200 text-zinc-700 flex items-center justify-center mx-auto">
                          {startingQr || waStatus?.status === 'connecting' ? (
                            <Loader2 className="w-6 h-6 animate-spin" />
                          ) : (
                            <QrCode className="w-6 h-6" />
                          )}
                        </div>
                        <div>
                          <p className="text-xs font-medium text-zinc-900">
                            {startingQr || waStatus?.status === 'connecting'
                              ? 'Connecting to WhatsApp...'
                              : 'Link by scanning QR code'}
                          </p>
                          <p className="text-[11px] text-zinc-500 mt-1">
                            If QR scan fails on mobile, switch to the 8-Digit
                            Phone Code tab.
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={startingQr}
                          onClick={() => handleStartWhatsAppQr(false)}
                          className="inline-flex items-center gap-2 rounded-lg bg-zinc-950 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                          {startingQr ? 'Starting...' : 'Generate QR Code'}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Right: 3-Step Instructions */}
                  <div className="sm:col-span-6 space-y-4">
                    <div className="flex items-center gap-2 text-xs font-semibold text-zinc-950">
                      <Smartphone className="w-4 h-4 text-zinc-600" />
                      How to connect
                    </div>
                    {waPairMode === 'code' && !waStatus?.connected ? (
                      <ol className="space-y-2.5 text-xs text-zinc-600 list-decimal list-inside leading-relaxed">
                        <li>
                          Enter your WhatsApp number with country code and click{' '}
                          <strong>Get 8-Digit Pairing Code</strong>.
                        </li>
                        <li>
                          On your phone open <strong>WhatsApp</strong> →{' '}
                          <strong>Linked Devices</strong> →{' '}
                          <strong>Link a Device</strong>.
                        </li>
                        <li>
                          Tap{' '}
                          <strong>Link with phone number instead</strong> at the
                          bottom and type the 8-character code.
                        </li>
                      </ol>
                    ) : (
                      <ol className="space-y-2.5 text-xs text-zinc-600 list-decimal list-inside leading-relaxed">
                        <li>
                          Open <strong>WhatsApp</strong> or{' '}
                          <strong>WhatsApp Business</strong> on your phone.
                        </li>
                        <li>
                          Go to <strong>Settings</strong> (or menu{' '}
                          <strong>⋮</strong>) →{' '}
                          <strong>Linked Devices</strong>.
                        </li>
                        <li>
                          Tap <strong>Link a Device</strong> and point your
                          camera at the QR code.
                        </li>
                      </ol>
                    )}
                    <p className="text-[11px] text-zinc-500 pt-1">
                      This page updates automatically once pairing completes.
                    </p>
                  </div>
                </div>

                {/* Auto-Reply Toggle + AI Instructions */}
                <div className="border-t border-zinc-100 pt-4 space-y-3">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={waAutoReply}
                      onChange={(e) => handleToggleWaAutoReply(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-zinc-300 accent-zinc-950"
                    />
                    <span className="text-xs text-zinc-600 leading-relaxed">
                      <strong className="block text-zinc-900 font-medium">
                        AI conversational auto-reply to incoming buyer messages
                      </strong>
                      Remembers each buyer&apos;s chat history, answers
                      questions naturally using your live property listings, and
                      updates their CRM lead record automatically.
                    </span>
                  </label>

                  <div className="pl-7 space-y-2">
                    <label className="block text-[11px] font-medium text-zinc-600">
                      Assistant Instructions (optional — tone, language,
                      neighborhoods, office hours)
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={waAssistantPrompt}
                        onChange={(e) => setWaAssistantPrompt(e.target.value)}
                        placeholder="e.g. Reply warmly in English or Hinglish. Offer site visits between 10am–6pm."
                        className="flex-1 rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 focus:bg-white focus:border-zinc-900 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={savingWaPrompt}
                        onClick={handleSaveWaAssistantPrompt}
                        className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {savingWaPrompt ? 'Saving...' : 'Save'}
                      </button>
                    </div>
                  </div>
                </div>

                {(waConnectNotice || waStatus?.lastError) && (
                  <div
                    className={`rounded-lg px-3.5 py-2.5 text-xs flex items-center gap-2 ${
                      waConnectNotice?.type === 'success'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                    }`}
                  >
                    {waConnectNotice?.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0" />
                    )}
                    <span>{waConnectNotice?.text || waStatus?.lastError}</span>
                  </div>
                )}
              </div>

              {/* Send WhatsApp Message */}
              <form
                onSubmit={handleSendTestWhatsApp}
                className="lg:col-span-5 bg-white border border-zinc-200/80 rounded-xl p-6 flex flex-col justify-between gap-4"
              >
                <div className="space-y-4">
                  <div>
                    <h2 className="text-base font-semibold text-zinc-950">
                      Send WhatsApp Message
                    </h2>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Send a direct message from your linked WhatsApp number to
                      any buyer.
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                      Recipient Phone (with country code)
                    </label>
                    <input
                      type="tel"
                      required
                      value={sendToPhone}
                      onChange={(e) => setSendToPhone(e.target.value)}
                      placeholder="+91 98765 43210 or +1 310 555 0199"
                      className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3.5 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:bg-white focus:border-zinc-900 focus:outline-none"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-medium text-zinc-700">
                        Message
                      </label>
                      <button
                        type="button"
                        disabled={draftingWaReply}
                        onClick={handleDraftWaMessage}
                        className="inline-flex items-center gap-1 text-xs font-medium text-zinc-700 hover:text-zinc-950 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        {draftingWaReply ? 'Drafting...' : 'AI Draft'}
                      </button>
                    </div>
                    <textarea
                      rows={5}
                      required
                      value={sendMessageText}
                      onChange={(e) => setSendMessageText(e.target.value)}
                      placeholder="Type your message, or type a quick note (e.g. 'follow up on 3BHK visit') and click AI Draft..."
                      className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] p-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:bg-white focus:border-zinc-900 focus:outline-none resize-none"
                    />
                  </div>
                </div>

                <div className="space-y-3">
                  {waSendNotice && (
                    <div
                      className={`rounded-lg px-3 py-2 text-xs flex items-center gap-2 ${
                        waSendNotice.type === 'success'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-rose-50 text-rose-700 border border-rose-200'
                      }`}
                    >
                      {waSendNotice.type === 'success' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{waSendNotice.text}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={sendingWaTest || !waStatus?.connected}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 py-2.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sendingWaTest
                      ? 'Sending...'
                      : waStatus?.connected
                      ? 'Send WhatsApp Message'
                      : 'Link WhatsApp First'}
                  </button>
                </div>
              </form>
            </div>

            {/* Recent WhatsApp Activity */}
            <div className="bg-white border border-zinc-200/80 rounded-xl p-6 flex flex-col">
              <div className="flex items-center justify-between gap-3 border-b border-zinc-100 pb-4 mb-4">
                <div>
                  <h2 className="text-base font-semibold text-zinc-950">
                    Recent WhatsApp Activity
                  </h2>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    Inbound buyer inquiries and outbound replies logged for this
                    workspace.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => fetchWhatsAppStatus(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Refresh
                </button>
              </div>

              {!waStatus?.recentMessages ||
              waStatus.recentMessages.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-8 px-4">
                  <div className="w-10 h-10 rounded-xl bg-[#FAF9F7] border border-zinc-200/80 text-zinc-500 flex items-center justify-center mb-3">
                    <MessageSquare className="w-5 h-5" />
                  </div>
                  <p className="text-sm font-medium text-zinc-900">
                    No WhatsApp messages yet
                  </p>
                  <p className="text-xs text-zinc-500 mt-1 max-w-sm">
                    Once your phone is linked via QR code, incoming buyer
                    messages and replies sent from the CRM will appear here.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-1.5">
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
                          ? waStatus.recentMessages.length
                          : waStatus.recentMessages.filter(
                              (m) => m.classification?.category === tab.id
                            ).length;
                      const active = waActivityFilter === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setWaActivityFilter(tab.id)}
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

                  <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                    {(() => {
                      const filteredWa =
                        waActivityFilter === 'ALL'
                          ? waStatus.recentMessages
                          : waStatus.recentMessages.filter(
                              (m) => m.classification?.category === waActivityFilter
                            );
                      if (filteredWa.length === 0) {
                        return (
                          <div className="py-6 text-center text-xs text-zinc-500">
                            No messages in this category yet.
                          </div>
                        );
                      }
                      return filteredWa.map((msg) => {
                        const cls = msg.classification;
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
                            key={msg.id}
                            className="rounded-lg border border-zinc-200/80 p-3.5 flex items-start justify-between gap-3"
                          >
                            <div className="min-w-0 flex items-start gap-2.5">
                              <div
                                className={`mt-0.5 w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                                  msg.direction === 'inbound'
                                    ? 'bg-blue-50 text-blue-700'
                                    : 'bg-emerald-50 text-emerald-700'
                                }`}
                              >
                                {msg.direction === 'inbound' ? (
                                  <ArrowDownLeft className="w-3.5 h-3.5" />
                                ) : (
                                  <ArrowUpRight className="w-3.5 h-3.5" />
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-xs font-semibold text-zinc-950">
                                    {msg.name}
                                  </span>
                                  {clsLabel && (
                                    <span
                                      title={cls?.reason || ''}
                                      className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider shrink-0 ${clsStyle}`}
                                    >
                                      {clsLabel}
                                    </span>
                                  )}
                                  <span className="text-[11px] font-mono text-zinc-500 tabular-nums">
                                    {msg.phone}
                                  </span>
                                </div>
                                <p className="text-xs text-zinc-600 mt-1 whitespace-pre-wrap break-words">
                                  {msg.body}
                                </p>
                              </div>
                            </div>
                            <span className="text-[11px] font-mono text-zinc-400 tabular-nums shrink-0">
                              {new Date(msg.timestamp).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* SECTION 3: GMAIL INBOX, LEAD IMPORT & AI REPLY                    */}
        {/* ================================================================= */}
        {section === 'gmail' && (
          <GmailChannelPanel
            googleEmail={googleEmail}
            googleToken={googleToken}
            leads={leads}
            properties={properties}
            llmSettings={llmSettings}
            onConnectGoogle={onConnectGoogle}
            onDisconnectGoogle={onDisconnectGoogle}
            onUniversalStatusChange={setUniversalEmailConnected}
            onLeadCaptured={onLeadCaptured}
            onLogActivity={onLogActivity}
            prefillDraft={gmailPrefill}
            onClearPrefillDraft={() => setGmailPrefill(null)}
          />
        )}

        {/* ================================================================= */}
        {/* SECTION 4: INSTAGRAM BUSINESS DMs, REEL COMMENTS & AI REPLIES     */}
        {/* ================================================================= */}
        {section === 'instagram' && (
          <InstagramChannelPanel
            properties={properties}
            llmSettings={llmSettings}
            leadFormUrl={fullFormUrl}
            onConnectionChange={setInstagramConnected}
            onLeadCaptured={onLeadCaptured}
            onLogActivity={onLogActivity}
          />
        )}

        {/* ================================================================= */}
        {/* SECTION 5: FACEBOOK PAGE, MESSENGER DMs, COMMENTS & LEAD ADS      */}
        {/* ================================================================= */}
        {section === 'facebook' && (
          <FacebookChannelPanel
            properties={properties}
            llmSettings={llmSettings}
            leadFormUrl={fullFormUrl}
            onConnectionChange={setFacebookConnected}
            onInstagramAutoConnected={setInstagramConnected}
            onLeadCaptured={onLeadCaptured}
            onLogActivity={onLogActivity}
          />
        )}

        {/* ================================================================= */}
        {/* SECTION 6: NANGO 3RD-PARTY OAUTH & CRM INTEGRATIONS               */}
        {/* ================================================================= */}
        {section === 'nango' && (
          <NangoIntegrationsPanel
            onConnectionsUpdated={(list) => setNangoConnectedCount(list.length)}
            onLogActivity={onLogActivity}
          />
        )}
      </div>
    </div>
  );
};
