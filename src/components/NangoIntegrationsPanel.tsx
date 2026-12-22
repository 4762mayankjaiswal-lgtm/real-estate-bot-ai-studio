import React, { useCallback, useEffect, useState } from 'react';
import {
  Link2,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  LogOut,
  Loader2,
  Mail,
  Calendar,
  CalendarCheck,
  Instagram,
  Facebook,
} from 'lucide-react';
import {
  fetchNangoConnections,
  launchNangoConnectFlow,
  disconnectNangoConnection,
  NangoSavedConnection,
} from '../services/nangoClient';

interface NangoIntegrationsPanelProps {
  onConnectionsUpdated?: (connections: NangoSavedConnection[]) => void;
  onLogActivity?: (entry: {
    title: string;
    detail: string;
    category: 'WEBSITE_LEAD' | 'CHANNEL_DISPATCH' | 'AI_TASK' | 'SYSTEM';
    channelOrTool: string;
  }) => void;
}

interface CoreAppCard {
  key: string;
  label: string;
  category: string;
  description: string;
  icon: React.ReactNode;
}

const CORE_APPS: CoreAppCard[] = [
  {
    key: 'google-mail',
    label: 'Gmail',
    category: 'Email & Inbox',
    description: 'Read buyer inquiries and send property replies.',
    icon: <Mail className="w-4 h-4 text-zinc-800" />,
  },
  {
    key: 'instagram',
    label: 'Instagram',
    category: 'Social DMs',
    description: 'Sync Instagram Business DMs and post inquiries.',
    icon: <Instagram className="w-4 h-4 text-zinc-800" />,
  },
  {
    key: 'facebook',
    label: 'Facebook',
    category: 'Pages & Leads',
    description: 'Connect your Facebook Page, Messenger, and Lead Ads.',
    icon: <Facebook className="w-4 h-4 text-zinc-800" />,
  },
  {
    key: 'google-calendar',
    label: 'Google Calendar',
    category: 'Tour Scheduling',
    description: 'Sync property showings and agent availability.',
    icon: <Calendar className="w-4 h-4 text-zinc-800" />,
  },
  {
    key: 'calendly',
    label: 'Calendly',
    category: 'Booking Links',
    description: 'Sync scheduled buyer tours and booking slots.',
    icon: <CalendarCheck className="w-4 h-4 text-zinc-800" />,
  },
];

const CORE_KEY_SET = new Set(CORE_APPS.map((a) => a.key));

function getFriendlyAppName(providerConfigKey: string): string {
  const lower = String(providerConfigKey || '').toLowerCase();
  const match = CORE_APPS.find((a) => a.key === lower);
  if (match) return match.label;
  if (lower.includes('gmail') || lower.includes('google-mail')) return 'Gmail';
  if (lower.includes('calendly')) return 'Calendly';
  if (lower.includes('calendar')) return 'Google Calendar';
  if (lower.includes('instagram')) return 'Instagram';
  if (lower.includes('facebook')) return 'Facebook';
  return providerConfigKey;
}

function matchesCoreApp(providerConfigKey: string, cardKey: string): boolean {
  const lower = String(providerConfigKey || '').toLowerCase();
  if (lower === cardKey.toLowerCase()) return true;
  if (cardKey === 'google-mail') {
    return lower.includes('gmail') || lower.includes('google-mail');
  }
  if (cardKey === 'instagram') return lower.includes('instagram');
  if (cardKey === 'facebook') return lower.includes('facebook');
  if (cardKey === 'google-calendar') {
    return lower.includes('calendar') && !lower.includes('calendly');
  }
  if (cardKey === 'calendly') return lower.includes('calendly');
  return false;
}

export const NangoIntegrationsPanel: React.FC<NangoIntegrationsPanelProps> = ({
  onConnectionsUpdated,
  onLogActivity,
}) => {
  const [connections, setConnections] = useState<NangoSavedConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [connectingKey, setConnectingKey] = useState<string | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const loadConnections = useCallback(async () => {
    setLoading(true);
    try {
      const connRes = await fetchNangoConnections();
      const filtered = connRes.connections.filter((c) => {
        const key = String(c.providerConfigKey || '').toLowerCase();
        return (
          CORE_KEY_SET.has(key) ||
          key.includes('gmail') ||
          key.includes('google-mail') ||
          key.includes('calendar') ||
          key.includes('calendly') ||
          key.includes('instagram') ||
          key.includes('facebook')
        );
      });
      setConnections(filtered);
      onConnectionsUpdated?.(filtered);
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Could not load connected apps.',
      });
    } finally {
      setLoading(false);
    }
  }, [onConnectionsUpdated]);

  useEffect(() => {
    void loadConnections();
    const handleUpdated = () => {
      void loadConnections();
    };
    window.addEventListener('atelier:nango-connections-updated', handleUpdated);
    return () => {
      window.removeEventListener(
        'atelier:nango-connections-updated',
        handleUpdated
      );
    };
  }, [loadConnections]);

  const handleConnectProvider = async (providerConfigKey: string) => {
    setConnectingKey(providerConfigKey);
    setNotice(null);
    const label = getFriendlyAppName(providerConfigKey);
    try {
      const result = await launchNangoConnectFlow({
        purpose: 'channel',
        providerConfigKey,
      });
      await loadConnections();
      const conn = result.connection as NangoSavedConnection | undefined;
      setNotice({
        type: 'success',
        text: conn
          ? `Connected ${label} (${conn.accountHandle}).`
          : `Connected ${label}.`,
      });
      if (conn) {
        onLogActivity?.({
          title: `${label} Connected`,
          detail: `Authorized ${conn.accountHandle}.`,
          category: 'SYSTEM',
          channelOrTool: label,
        });
      }
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || `Could not connect ${label}. Please try again.`,
      });
    } finally {
      setConnectingKey(null);
    }
  };

  const handleDisconnect = async (conn: NangoSavedConnection) => {
    setDisconnectingId(conn.connectionId);
    setNotice(null);
    const label = getFriendlyAppName(conn.providerConfigKey);
    try {
      await disconnectNangoConnection(
        conn.connectionId,
        conn.providerConfigKey
      );
      await loadConnections();
      setNotice({
        type: 'success',
        text: `Disconnected ${label} (${conn.accountHandle}).`,
      });
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || `Failed to disconnect ${label}.`,
      });
    } finally {
      setDisconnectingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Core 5 Apps Directory */}
      <div className="bg-white border border-zinc-200/80 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-zinc-100 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Link2 className="w-4 h-4 text-zinc-900" />
              <h2 className="text-base font-semibold text-zinc-950">
                Connected Apps &amp; Calendars
              </h2>
            </div>
            <p className="text-xs text-zinc-500">
              Sign in and connect your Gmail, Instagram, Facebook, Google
              Calendar, and Calendly in one click.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void loadConnections()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 self-start sm:self-auto cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
            />
            <span>Refresh Status</span>
          </button>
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

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5 items-stretch">
          {CORE_APPS.map((card) => {
            const linked = connections.find((c) =>
              matchesCoreApp(c.providerConfigKey, card.key)
            );
            const isConnecting = connectingKey === card.key;
            return (
              <div
                key={card.key}
                className="rounded-xl border border-zinc-200 p-4 flex flex-col justify-between gap-4 bg-[#FAF9F7]/50"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="w-8 h-8 rounded-lg bg-white border border-zinc-200 flex items-center justify-center shrink-0">
                      {card.icon}
                    </div>
                    {linked && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 whitespace-nowrap">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Connected</span>
                      </span>
                    )}
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-zinc-950">
                      {card.label}
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      {card.category}
                    </div>
                  </div>
                  <p className="text-[11px] text-zinc-600 leading-relaxed break-words">
                    {linked ? linked.accountHandle : card.description}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={Boolean(connectingKey)}
                  onClick={() => void handleConnectProvider(card.key)}
                  className={`w-full rounded-lg py-2 px-3 text-xs font-medium disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap flex items-center justify-center gap-1.5 ${
                    linked
                      ? 'border border-zinc-300 bg-white hover:bg-zinc-50 text-zinc-900'
                      : 'bg-zinc-950 hover:bg-zinc-800 text-white'
                  }`}
                >
                  {isConnecting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Connecting...</span>
                    </>
                  ) : linked ? (
                    <span>Reconnect</span>
                  ) : (
                    <span>Connect</span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Active Connected Accounts */}
      {connections.length > 0 && (
        <div className="bg-white border border-zinc-200/80 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-zinc-950">
              Active Connections ({connections.length})
            </h3>
            <span className="text-xs text-zinc-500">
              Secured via Nango OAuth
            </span>
          </div>

          <div className="divide-y divide-zinc-200 border border-zinc-200 rounded-xl overflow-hidden">
            {connections.map((conn) => {
              const appLabel = getFriendlyAppName(conn.providerConfigKey);
              return (
                <div
                  key={`${conn.providerConfigKey}_${conn.connectionId}`}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span className="text-sm font-medium text-zinc-950 truncate">
                        {appLabel}
                      </span>
                      <span className="text-xs text-zinc-500 truncate">
                        · {conn.accountHandle}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-500 tabular-nums">
                      Connected {new Date(conn.connectedAt).toLocaleDateString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={disconnectingId === conn.connectionId}
                    onClick={() => void handleDisconnect(conn)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 whitespace-nowrap shrink-0 self-start sm:self-auto cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>
                      {disconnectingId === conn.connectionId
                        ? 'Disconnecting...'
                        : 'Disconnect'}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
