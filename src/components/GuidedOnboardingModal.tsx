import React, { useState, useEffect, useCallback } from 'react';
import {
  X,
  KeyRound,
  Trash2,
  ShieldCheck,
  Loader2,
  Eye,
  EyeOff,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';

export type LlmProviderId =
  | 'openai'
  | 'anthropic'
  | 'xai'
  | 'groq'
  | 'deepseek'
  | 'glm'
  | 'gemini'
  | 'nvidia'
  | 'custom';

export interface LlmProviderSettings {
  provider: LlmProviderId;
  model: string;
  apiKey: string;
  baseUrl?: string;
}

export const LLM_PROVIDER_CATALOG: {
  id: LlmProviderId;
  name: string;
  badge: string;
  keyPlaceholder: string;
  defaultModel: string;
  baseUrlPlaceholder?: string;
  helpText: string;
}[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    badge: 'GPT models',
    keyPlaceholder: 'sk-proj-...',
    defaultModel: 'gpt-4o-mini',
    helpText: 'OpenAI API Key',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    badge: 'Claude models',
    keyPlaceholder: 'sk-ant-...',
    defaultModel: 'claude-3-7-sonnet-latest',
    helpText: 'Anthropic Claude API Key',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    badge: 'Gemini models',
    keyPlaceholder: 'AIzaSy...',
    defaultModel: 'gemini-2.5-flash',
    helpText: 'Google Gemini API Key',
  },
  {
    id: 'groq',
    name: 'Groq',
    badge: 'Fast inference',
    keyPlaceholder: 'gsk_...',
    defaultModel: 'llama-3.3-70b-versatile',
    helpText: 'Groq Cloud API Key',
  },
  {
    id: 'xai',
    name: 'xAI Grok',
    badge: 'Grok models',
    keyPlaceholder: 'xai-...',
    defaultModel: 'grok-2-latest',
    helpText: 'xAI Grok API Key',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    badge: 'DeepSeek models',
    keyPlaceholder: 'sk-...',
    defaultModel: 'deepseek-chat',
    helpText: 'DeepSeek API Key',
  },
  {
    id: 'glm',
    name: 'GLM (Zhipu)',
    badge: 'GLM models',
    keyPlaceholder: 'Paste GLM API Key',
    defaultModel: 'glm-4-flash',
    helpText: 'Zhipu GLM API Key',
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    badge: 'NIM models',
    keyPlaceholder: 'nvapi-...',
    defaultModel: 'meta/llama-3.1-70b-instruct',
    helpText: 'NVIDIA NIM API Key',
  },
  {
    id: 'custom',
    name: 'Other / Universal',
    badge: 'Auto-detected',
    keyPlaceholder: 'Paste any AI API key...',
    defaultModel: 'openai/gpt-4o-mini',
    helpText:
      'Auto-detects OpenRouter, Mistral, Together, Fireworks, Cerebras, Perplexity & more.',
  },
];

interface GuidedOnboardingModalProps {
  isOpen: boolean;
  onClose: () => void;
  llmSettings: LlmProviderSettings;
  onUpdateLlmSettings: (settings: LlmProviderSettings) => Promise<void>;
  onVaultStatusChanged?: () => Promise<void> | void;
}

function getTenantHeaders(): Record<string, string> {
  const token =
    typeof window !== 'undefined'
      ? localStorage.getItem('atelier_license_token_v1') || ''
      : '';
  return token ? { 'X-Tenant-Session': token } : {};
}

export const GuidedOnboardingModal: React.FC<GuidedOnboardingModalProps> = ({
  isOpen,
  onClose,
  llmSettings,
  onUpdateLlmSettings,
  onVaultStatusChanged,
}) => {
  const [providerChoice, setProviderChoice] = useState<LlmProviderId>(
    llmSettings.provider
  );
  const [modelChoice, setModelChoice] = useState<string>(llmSettings.model);
  const [apiKeyInput, setApiKeyInput] = useState<string>(llmSettings.apiKey);
  const [baseUrlInput, setBaseUrlInput] = useState<string>(
    llmSettings.baseUrl || ''
  );
  const [showLlmKey, setShowLlmKey] = useState(false);

  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [detectingModels, setDetectingModels] = useState(false);
  const [detectionBanner, setDetectionBanner] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const [vaultStatus, setVaultStatus] = useState<
    Record<string, { configured: boolean; masked: string }>
  >({});
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    setProviderChoice(llmSettings.provider);
    setModelChoice(llmSettings.model);
    setApiKeyInput(llmSettings.apiKey || '');
    setBaseUrlInput(llmSettings.baseUrl || '');
  }, [llmSettings]);

  const refreshVaultStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/vault/status', {
        credentials: 'include',
        headers: getTenantHeaders(),
      });
      const data = await resp.json();
      if (data.entries) setVaultStatus(data.entries);
      return data;
    } catch {
      return null;
    }
  }, []);

  const discoverModelsForKey = useCallback(
    async (
      keyToTest: string,
      prefProvider?: LlmProviderId,
      customBase?: string,
      preserveCurrentModel?: boolean,
      allowVaultFallback?: boolean
    ) => {
      const cleanKey = keyToTest.trim();
      if (cleanKey.length < 8 && !allowVaultFallback) {
        setFetchedModels([]);
        setDetectionBanner(null);
        return;
      }

      setDetectingModels(true);
      setDetectionBanner({
        type: 'info',
        text: 'Verifying API key and fetching available models...',
      });

      try {
        const resp = await fetch('/api/ai/discover-models', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...getTenantHeaders(),
          },
          body: JSON.stringify({
            apiKey: cleanKey,
            preferredProvider: prefProvider || providerChoice,
            customBaseUrl: customBase ?? baseUrlInput,
          }),
        });
        const data = await resp.json();

        if (!resp.ok || !data.ok) {
          setFetchedModels([]);
          setDetectionBanner({
            type: 'error',
            text:
              data.error ||
              'Could not verify this API key or fetch models from provider.',
          });
          return;
        }

        const liveModels: string[] = Array.isArray(data.models)
          ? data.models
          : [];
        setFetchedModels(liveModels);

        if (data.detectedProvider) {
          setProviderChoice(data.detectedProvider as LlmProviderId);
          if (data.detectedProvider !== 'custom') {
            setBaseUrlInput('');
          }
        }
        if (data.resolvedBaseUrl) {
          setBaseUrlInput(data.resolvedBaseUrl);
        }

        if (liveModels.length > 0) {
          setModelChoice((prevModel) => {
            if (preserveCurrentModel && liveModels.includes(prevModel)) {
              return prevModel;
            }
            return data.recommendedModel || liveModels[0];
          });
        }

        setDetectionBanner({
          type: 'success',
          text: `Connected to ${data.providerName} — ${liveModels.length} live models available.`,
        });
      } catch (err: any) {
        setDetectionBanner({
          type: 'error',
          text: err?.message || 'Error connecting to model discovery endpoint.',
        });
      } finally {
        setDetectingModels(false);
      }
    },
    [providerChoice, baseUrlInput]
  );

  useEffect(() => {
    if (!isOpen) return;
    setFeedback(null);
    refreshVaultStatus().then((data) => {
      const vaultConfigured = Boolean(
        data?.entries?.CUSTOM_LLM_API_KEY?.configured
      );
      if (llmSettings.apiKey?.trim() || vaultConfigured) {
        discoverModelsForKey(
          llmSettings.apiKey || '',
          llmSettings.provider,
          llmSettings.baseUrl,
          true,
          vaultConfigured
        );
      }
    });
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const trimmed = apiKeyInput.trim();
    if (trimmed.length < 10) return;
    const timer = setTimeout(() => {
      discoverModelsForKey(trimmed, providerChoice, baseUrlInput, false);
    }, 450);
    return () => clearTimeout(timer);
  }, [apiKeyInput, baseUrlInput]);

  if (!isOpen) return null;

  const activeProviderMeta =
    LLM_PROVIDER_CATALOG.find((p) => p.id === providerChoice) ||
    LLM_PROVIDER_CATALOG[0];

  const llmKeySavedMask = vaultStatus?.CUSTOM_LLM_API_KEY?.masked || '';
  const hasLlmKey = Boolean(
    llmSettings.apiKey?.trim() || vaultStatus?.CUSTOM_LLM_API_KEY?.configured
  );

  const handleSaveLlmKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const chosenModel =
        modelChoice.trim() ||
        fetchedModels[0] ||
        activeProviderMeta.defaultModel;
      await onUpdateLlmSettings({
        provider: providerChoice,
        model: chosenModel,
        apiKey: apiKeyInput.trim(),
        baseUrl: baseUrlInput.trim(),
      });
      await refreshVaultStatus();
      if (onVaultStatusChanged) await onVaultStatusChanged();
      setFeedback({
        type: 'success',
        text: `Saved. AI Employees are now using ${activeProviderMeta.name} (${chosenModel}).`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Failed to save AI API key.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleClearLlmKey = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      setApiKeyInput('');
      setFetchedModels([]);
      setDetectionBanner(null);
      await onUpdateLlmSettings({
        provider: providerChoice,
        model: '',
        apiKey: '',
        baseUrl: '',
      });
      await fetch('/api/vault/clear', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantHeaders(),
        },
        body: JSON.stringify({ keyNames: ['CUSTOM_LLM_API_KEY'] }),
      });
      await refreshVaultStatus();
      if (onVaultStatusChanged) await onVaultStatusChanged();
      setFeedback({
        type: 'success',
        text: 'Cleared saved AI API key.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
              <KeyRound className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-900 truncate">
                AI API Connection
              </h2>
              <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5">
                <span>
                  {hasLlmKey
                    ? `Active (${llmKeySavedMask || activeProviderMeta.name})`
                    : 'Not configured'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="truncate">{activeProviderMeta.name}</span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI API modal"
            className="p-2 rounded-lg text-slate-400 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <form
          onSubmit={handleSaveLlmKey}
          className="flex-1 overflow-y-auto p-6 space-y-6"
        >
          {/* Step 1: API Key */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-900">
                1. API Key
              </label>
              <button
                type="button"
                onClick={() =>
                  discoverModelsForKey(
                    apiKeyInput,
                    providerChoice,
                    baseUrlInput,
                    false,
                    Boolean(vaultStatus?.CUSTOM_LLM_API_KEY?.configured)
                  )
                }
                disabled={detectingModels || (!apiKeyInput.trim() && !hasLlmKey)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${
                    detectingModels ? 'animate-spin' : ''
                  }`}
                />
                <span>{detectingModels ? 'Detecting...' : 'Fetch Models'}</span>
              </button>
            </div>

            <div className="relative">
              <input
                type={showLlmKey ? 'text' : 'password'}
                value={apiKeyInput}
                onChange={(e) => {
                  const nextKey = e.target.value;
                  setApiKeyInput(nextKey);
                  const trimmed = nextKey.trim();
                  if (
                    trimmed.startsWith('nvapi-') ||
                    trimmed.startsWith('gsk_') ||
                    trimmed.startsWith('sk-ant-') ||
                    trimmed.startsWith('xai-') ||
                    trimmed.startsWith('AIza') ||
                    trimmed.startsWith('sk-or-') ||
                    trimmed.startsWith('fw_') ||
                    trimmed.startsWith('pplx-') ||
                    trimmed.startsWith('csk-') ||
                    trimmed.startsWith('hf_') ||
                    trimmed.startsWith('tgp_v1_') ||
                    trimmed.startsWith('sk-proj-')
                  ) {
                    setBaseUrlInput('');
                  }
                }}
                placeholder={
                  llmKeySavedMask
                    ? `Saved key (${llmKeySavedMask}) — paste a new key to replace`
                    : 'Paste any AI API key (OpenAI, NVIDIA, Claude, Gemini, Groq, OpenRouter, etc.)'
                }
                autoComplete="off"
                className="w-full pl-3.5 pr-10 py-2.5 text-xs bg-white border border-slate-300 rounded-lg font-mono text-slate-900 focus:outline-none focus:border-slate-900"
              />
              <button
                type="button"
                onClick={() => setShowLlmKey((prev) => !prev)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                title={showLlmKey ? 'Hide API Key' : 'Show API Key'}
              >
                {showLlmKey ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>

            {detectionBanner && (
              <div
                className={`px-3 py-2 rounded-lg text-xs flex items-center gap-2 border ${
                  detectionBanner.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : detectionBanner.type === 'error'
                    ? 'bg-rose-50 border-rose-200 text-rose-800'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
                }`}
              >
                {detectionBanner.type === 'info' && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                )}
                {detectionBanner.type === 'success' && (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                )}
                {detectionBanner.type === 'error' && (
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                )}
                <span>{detectionBanner.text}</span>
              </div>
            )}
          </div>

          {/* Step 2: Model Selection */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-900">
                2. Model
              </label>
              <span className="text-xs text-slate-500 tabular-nums">
                {fetchedModels.length > 0
                  ? `${fetchedModels.length} models loaded`
                  : 'Auto-populated when key is verified'}
              </span>
            </div>

            {fetchedModels.length > 0 ? (
              <select
                value={modelChoice}
                onChange={(e) => setModelChoice(e.target.value)}
                className="w-full px-3.5 py-2.5 text-xs bg-white border border-slate-300 rounded-lg font-mono text-slate-900 focus:outline-none focus:border-slate-900"
              >
                {fetchedModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={modelChoice}
                onChange={(e) => setModelChoice(e.target.value)}
                placeholder={activeProviderMeta.defaultModel}
                className="w-full px-3.5 py-2.5 text-xs bg-white border border-slate-300 rounded-lg font-mono text-slate-900 focus:outline-none focus:border-slate-900"
              />
            )}
          </div>

          {/* Step 3: Provider */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-900 shrink-0">
                3. Provider
              </label>
              <span className="text-xs text-slate-500 text-right truncate">
                {activeProviderMeta.helpText}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {LLM_PROVIDER_CATALOG.map((prov) => {
                const active = providerChoice === prov.id;
                return (
                  <button
                    key={prov.id}
                    type="button"
                    onClick={() => {
                      setProviderChoice(prov.id);
                      const nextBase = prov.id === 'custom' ? baseUrlInput : '';
                      if (prov.id !== 'custom') {
                        setBaseUrlInput('');
                      }
                      if (apiKeyInput.trim()) {
                        discoverModelsForKey(
                          apiKeyInput,
                          prov.id,
                          nextBase,
                          false
                        );
                      }
                    }}
                    className={`px-3 py-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-semibold truncate">
                      {prov.name}
                    </div>
                    <div
                      className={`text-[11px] mt-0.5 truncate ${
                        active ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {prov.badge}
                    </div>
                  </button>
                );
              })}
            </div>

            {providerChoice === 'custom' && (
              <div className="pt-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Endpoint Base URL (auto-filled for detected providers)
                </label>
                <input
                  type="url"
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                  placeholder="Optional custom endpoint URL"
                  className="w-full px-3.5 py-2 text-xs bg-white border border-slate-300 rounded-lg font-mono text-slate-900 focus:outline-none focus:border-slate-900"
                />
              </div>
            )}
          </div>

          {feedback && (
            <div
              className={`px-3.5 py-2.5 rounded-lg border text-xs flex items-center gap-2 ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              {feedback.type === 'success' ? (
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* Footer Actions */}
          <div className="pt-4 border-t border-slate-200 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={handleClearLlmKey}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear Key</span>
            </button>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save AI API Key</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
