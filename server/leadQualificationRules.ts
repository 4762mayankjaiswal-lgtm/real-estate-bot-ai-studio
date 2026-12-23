export type QualificationRuleField =
  | 'budget'
  | 'timeline'
  | 'contact'
  | 'intent'
  | 'keywords';

export type QualificationRuleCondition =
  | 'min_amount'
  | 'contains_any'
  | 'has_phone_and_email'
  | 'has_phone_or_email'
  | 'not_empty';

export type LeadTagColor =
  | 'emerald'
  | 'amber'
  | 'blue'
  | 'violet'
  | 'rose'
  | 'slate';

export interface LeadQualificationRule {
  id: string;
  label: string;
  field: QualificationRuleField;
  condition: QualificationRuleCondition;
  value: string;
  points: number;
  tag?: string;
  enabled: boolean;
}

export interface LeadTagDefinition {
  id: string;
  name: string;
  color: LeadTagColor;
  keywords?: string;
}

export interface LeadQualificationConfig {
  baseScore: number;
  hotThreshold: number;
  warmThreshold: number;
  customAiCriteria: string;
  rules: LeadQualificationRule[];
  availableTags: LeadTagDefinition[];
}

export const DEFAULT_QUALIFICATION_CONFIG: LeadQualificationConfig = {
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
    {
      id: 'tag_verified',
      name: 'Verified Contact',
      color: 'slate',
      keywords: '',
    },
    {
      id: 'tag_investor',
      name: 'Investor',
      color: 'violet',
      keywords: 'investor, investment, roi, rental yield, portfolio',
    },
    { id: 'tag_nurture', name: 'Nurture', color: 'amber', keywords: '' },
  ],
};

function sanitizeStr(val: unknown, maxLen = 200): string {
  return String(val ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function parseBudgetNumber(raw?: string | number | null): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const text = String(raw || '')
    .trim()
    .toLowerCase();
  if (!text) return 0;
  const mMatch = text.match(/([\d.,]+)\s*m\b/);
  if (mMatch) {
    const num = parseFloat(mMatch[1].replace(/,/g, ''));
    return Number.isFinite(num) ? num * 1_000_000 : 0;
  }
  const crMatch = text.match(/([\d.,]+)\s*(cr|crore)\b/);
  if (crMatch) {
    const num = parseFloat(crMatch[1].replace(/,/g, ''));
    return Number.isFinite(num) ? num * 10_000_000 : 0;
  }
  const kMatch = text.match(/([\d.,]+)\s*k\b/);
  if (kMatch) {
    const num = parseFloat(kMatch[1].replace(/,/g, ''));
    return Number.isFinite(num) ? num * 1_000 : 0;
  }
  const digits = text.replace(/[^\d.]/g, '');
  const parsed = parseFloat(digits);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizePhoneDigits(phone?: string | null): string {
  return String(phone || '').replace(/[^\d]/g, '');
}

const VALID_FIELDS = new Set<QualificationRuleField>([
  'budget',
  'timeline',
  'contact',
  'intent',
  'keywords',
]);

const VALID_CONDITIONS = new Set<QualificationRuleCondition>([
  'min_amount',
  'contains_any',
  'has_phone_and_email',
  'has_phone_or_email',
  'not_empty',
]);

const VALID_COLORS = new Set<LeadTagColor>([
  'emerald',
  'amber',
  'blue',
  'violet',
  'rose',
  'slate',
]);

export function normalizeQualificationConfig(
  raw: unknown
): LeadQualificationConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_QUALIFICATION_CONFIG,
      rules: DEFAULT_QUALIFICATION_CONFIG.rules.map((r) => ({ ...r })),
      availableTags: DEFAULT_QUALIFICATION_CONFIG.availableTags.map((t) => ({
        ...t,
      })),
    };
  }
  const obj = raw as Record<string, any>;
  const baseScoreRaw = Number(obj.baseScore);
  const baseScore = Number.isFinite(baseScoreRaw)
    ? Math.min(80, Math.max(10, Math.round(baseScoreRaw)))
    : DEFAULT_QUALIFICATION_CONFIG.baseScore;

  const hotRaw = Number(obj.hotThreshold);
  const warmRaw = Number(obj.warmThreshold);
  const hotThreshold = Number.isFinite(hotRaw)
    ? Math.min(99, Math.max(40, Math.round(hotRaw)))
    : DEFAULT_QUALIFICATION_CONFIG.hotThreshold;
  const warmThreshold = Number.isFinite(warmRaw)
    ? Math.min(hotThreshold - 5, Math.max(20, Math.round(warmRaw)))
    : Math.min(hotThreshold - 5, DEFAULT_QUALIFICATION_CONFIG.warmThreshold);

  const customAiCriteria =
    typeof obj.customAiCriteria === 'string'
      ? sanitizeStr(obj.customAiCriteria, 600)
      : DEFAULT_QUALIFICATION_CONFIG.customAiCriteria;

  const rules: LeadQualificationRule[] = Array.isArray(obj.rules)
    ? obj.rules
        .slice(0, 20)
        .map((r: any, idx: number): LeadQualificationRule | null => {
          if (!r || typeof r !== 'object') return null;
          const label = sanitizeStr(r.label, 80);
          if (!label) return null;
          const field: QualificationRuleField = VALID_FIELDS.has(r.field)
            ? r.field
            : 'keywords';
          const condition: QualificationRuleCondition = VALID_CONDITIONS.has(
            r.condition
          )
            ? r.condition
            : 'contains_any';
          const rawPoints = Number(r.points);
          const points = Number.isFinite(rawPoints)
            ? Math.min(50, Math.max(-50, Math.round(rawPoints)))
            : 10;
          return {
            id: sanitizeStr(r.id, 60) || `rule_${idx}_${Date.now()}`,
            label,
            field,
            condition,
            value: sanitizeStr(r.value, 240),
            points,
            tag: sanitizeStr(r.tag, 40) || undefined,
            enabled: r.enabled !== false,
          };
        })
        .filter((r: LeadQualificationRule | null): r is LeadQualificationRule =>
          Boolean(r)
        )
    : DEFAULT_QUALIFICATION_CONFIG.rules.map((r) => ({ ...r }));

  const seenTagNames = new Set<string>();
  const availableTags: LeadTagDefinition[] = Array.isArray(obj.availableTags)
    ? obj.availableTags
        .slice(0, 20)
        .map((t: any, idx: number): LeadTagDefinition | null => {
          if (!t || typeof t !== 'object') return null;
          const name = sanitizeStr(t.name, 40);
          if (!name) return null;
          const key = name.toLowerCase();
          if (seenTagNames.has(key)) return null;
          seenTagNames.add(key);
          const color: LeadTagColor = VALID_COLORS.has(t.color)
            ? t.color
            : 'slate';
          return {
            id: sanitizeStr(t.id, 60) || `tag_${idx}_${Date.now()}`,
            name,
            color,
            keywords: sanitizeStr(t.keywords, 200) || undefined,
          };
        })
        .filter((t: LeadTagDefinition | null): t is LeadTagDefinition =>
          Boolean(t)
        )
    : DEFAULT_QUALIFICATION_CONFIG.availableTags.map((t) => ({ ...t }));

  return {
    baseScore,
    hotThreshold,
    warmThreshold,
    customAiCriteria,
    rules,
    availableTags,
  };
}

function splitKeywords(raw: string): string[] {
  return String(raw || '')
    .split(/[,;\n]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 2);
}

export interface EvaluatedLeadQualification {
  score: number;
  tier: 'Hot' | 'Warm' | 'Cold';
  tags: string[];
  matchedRuleReasons: string[];
}

export function evaluateQualificationRules(
  lead: {
    name?: string;
    email?: string;
    phone?: string;
    budget?: string;
    timeline?: string;
    propertyInterest?: string;
    notes?: string;
  },
  config: LeadQualificationConfig
): EvaluatedLeadQualification {
  const budgetStr = String(lead.budget || '').trim();
  const budgetNum = parseBudgetNumber(budgetStr);
  const timelineStr = String(lead.timeline || '').trim().toLowerCase();
  const intentStr = String(lead.propertyInterest || '').trim().toLowerCase();
  const notesStr = String(lead.notes || '').trim().toLowerCase();
  const allTextLower = `${budgetStr} ${timelineStr} ${intentStr} ${notesStr}`.toLowerCase();

  const hasPhone =
    Boolean(lead.phone) &&
    lead.phone !== 'Not provided' &&
    normalizePhoneDigits(lead.phone).length >= 7;
  const hasEmail =
    Boolean(lead.email) &&
    lead.email !== 'Not provided' &&
    String(lead.email).includes('@');

  let score = config.baseScore;
  const tagSet = new Set<string>();
  const matchedRuleReasons: string[] = [];

  for (const rule of config.rules) {
    if (!rule.enabled) continue;

    let fieldText = allTextLower;
    if (rule.field === 'budget') fieldText = budgetStr.toLowerCase();
    else if (rule.field === 'timeline') fieldText = timelineStr;
    else if (rule.field === 'intent') fieldText = `${intentStr} ${notesStr}`;
    else if (rule.field === 'contact') {
      fieldText = `${lead.email || ''} ${lead.phone || ''}`.toLowerCase();
    }

    let matched = false;
    if (rule.condition === 'min_amount') {
      const minNum = parseBudgetNumber(rule.value);
      if (minNum > 0 && budgetNum >= minNum) {
        matched = true;
      }
    } else if (rule.condition === 'has_phone_and_email') {
      matched = hasPhone && hasEmail;
    } else if (rule.condition === 'has_phone_or_email') {
      matched = hasPhone || hasEmail;
    } else if (rule.condition === 'not_empty') {
      matched = fieldText.trim().length > 0 && fieldText.trim() !== 'not provided';
    } else if (rule.condition === 'contains_any') {
      const kws = splitKeywords(rule.value);
      matched = kws.some((kw) => fieldText.includes(kw));
    }

    if (matched) {
      score += rule.points;
      const sign = rule.points >= 0 ? `+${rule.points}` : `${rule.points}`;
      matchedRuleReasons.push(`${rule.label} (${sign})`);
      if (rule.tag && rule.tag.trim()) {
        tagSet.add(rule.tag.trim());
      }
    }
  }

  // Apply keyword-triggered tags from tag library
  for (const tagDef of config.availableTags) {
    if (!tagDef.keywords) continue;
    const kws = splitKeywords(tagDef.keywords);
    if (kws.some((kw) => allTextLower.includes(kw))) {
      tagSet.add(tagDef.name);
    }
  }

  score = Math.min(99, Math.max(15, Math.round(score)));
  const tier: 'Hot' | 'Warm' | 'Cold' =
    score >= config.hotThreshold
      ? 'Hot'
      : score >= config.warmThreshold
      ? 'Warm'
      : 'Cold';

  return {
    score,
    tier,
    tags: Array.from(tagSet),
    matchedRuleReasons,
  };
}
