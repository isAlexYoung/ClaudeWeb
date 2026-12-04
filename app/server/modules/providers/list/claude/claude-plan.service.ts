import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { ProviderAuthStatus, ProviderModelOption, ProviderModelUnavailableReason } from '@/shared/types.js';
import { readObjectRecord, readOptionalString } from '@/shared/utils.js';

/**
 * The Claude subscription the CLI is signed in with, as Claude Code records
 * it: `subscriptionType` in `~/.claude/.credentials.json` ("pro", "max",
 * "team", ...) and the account's `seatTier` and `organizationType` in
 * `~/.claude.json`. Only these plan fields are read, never the tokens.
 */
export type ClaudePlan = {
  subscriptionType: string | null;
  seatTier: string | null;
  organizationType: string | null;
};

/**
 * Settings and environment that make the CLI use something other than the
 * `claude /login` subscription (an API key, a long-lived token, a cloud
 * provider). The subscription's model rules do not apply to those.
 */
const NON_SUBSCRIPTION_AUTH_VARIABLES = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
];

async function readJson(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    return readObjectRecord(JSON.parse(await readFile(filePath, 'utf8')));
  } catch {
    return null;
  }
}

/** Used by Claude authentication and the model picker to read account metadata without returning credentials. */
export async function readClaudeAccountInfo(
  home: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
) {
  if (NON_SUBSCRIPTION_AUTH_VARIABLES.some((name) => env[name]?.trim())) {
    return null;
  }
  const settingsEnv = readObjectRecord((await readJson(path.join(home, '.claude', 'settings.json')))?.env) ?? {};
  if (NON_SUBSCRIPTION_AUTH_VARIABLES.some((name) => readOptionalString(settingsEnv[name]))) {
    return null;
  }

  const credentials = await readJson(path.join(home, '.claude', '.credentials.json'));
  const oauth = readObjectRecord(credentials?.claudeAiOauth);
  if (!readOptionalString(oauth?.accessToken) && !readOptionalString(oauth?.refreshToken)) {
    return null;
  }
  const account = readObjectRecord((await readJson(path.join(home, '.claude.json')))?.oauthAccount);
  const plan: ClaudePlan = {
    subscriptionType: readOptionalString(oauth?.subscriptionType)?.toLowerCase() ?? null,
    seatTier: readOptionalString(account?.seatTier)?.toLowerCase() ?? null,
    organizationType: readOptionalString(account?.organizationType)?.toLowerCase() ?? null,
  };
  return {
    email: readOptionalString(account?.emailAddress) ?? readOptionalString(account?.email) ?? null,
    plan: plan.subscriptionType || plan.seatTier || plan.organizationType ? plan : null,
  };
}

/** Used by the model picker to read the current Claude subscription, when known. */
export async function readClaudePlan(home?: string, env?: NodeJS.ProcessEnv): Promise<ClaudePlan | null> {
  return (await readClaudeAccountInfo(home, env))?.plan ?? null;
}

/**
 * The seat of a Team or Enterprise member, from the organization's
 * `seat_tier`. The CLI (2.1.335) knows these tiers: standard seats are
 * `team_standard`, `enterprise_standard` and the nonprofit/labs `*_standard`
 * variants; premium seats are `team_tier_1`, `enterprise_tier_1`, `premium`
 * and the `*_premium` variants. Usage-based Enterprise tiers have no seat.
 */
export function claudeSeat(seatTier: string | null | undefined): 'standard' | 'premium' | null {
  if (!seatTier) return null;
  if (/standard/.test(seatTier)) return 'standard';
  if (/premium|(^|_)tier_1$/.test(seatTier)) return 'premium';
  return null;
}

/** Used by Claude authentication to report known seat and plan labels to the account menu. */
export function claudeSubscriptionLabel(plan: ClaudePlan | null | undefined): ProviderAuthStatus['subscription'] {
  const seat = claudeSeat(plan?.seatTier);
  if (seat) return seat;
  const tier = plan?.subscriptionType ?? plan?.organizationType?.replace(/^claude_/, '');
  switch (tier) {
    case 'free':
    case 'pro':
    case 'max':
    case 'team':
    case 'enterprise':
      return tier;
    default:
      return undefined;
  }
}

/**
 * Why Fable cannot be used on this plan, or null when it can: Pro (and Free)
 * subscriptions do not include it, and neither does a standard seat of a Team
 * or Enterprise organization. Max, premium seats and anything the plan does
 * not settle are left alone.
 */
export function fableRestriction(plan: ClaudePlan | null): ProviderModelUnavailableReason | null {
  if (!plan) return null;
  if (claudeSeat(plan.seatTier) === 'standard') return 'seat';
  if (plan.subscriptionType === 'pro' || plan.subscriptionType === 'free') return 'subscription';
  if (!plan.subscriptionType && (plan.organizationType === 'claude_pro' || plan.organizationType === 'claude_free')) {
    return 'subscription';
  }
  return null;
}

/** Fable models by alias (`fable`), id (`claude-fable-5-1`) or name ("Fable 5.2"). */
export function isFableModel(option: Pick<ProviderModelOption, 'value' | 'label'>): boolean {
  return /fable/i.test(option.value) || /fable/i.test(option.label ?? '');
}

/**
 * Marks the models this plan cannot use, so the model menus show them greyed
 * out instead of offering a model every request to which would fail.
 */
export function markPlanUnavailableModels(
  options: ProviderModelOption[],
  plan: ClaudePlan | null,
): ProviderModelOption[] {
  const reason = fableRestriction(plan);
  if (!reason) return options;
  return options.map((option) => (isFableModel(option) ? { ...option, unavailable: reason } : option));
}
