import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Clock, X } from 'lucide-react';
import type { ConnectedKey } from '../data/models';

export interface ApiLowInfo {
  key: ConnectedKey;
  severity: 'warn' | 'error';
  reason: string;
  shortCountdown: string;
  resetText: string;
}

function formatRemaining(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS > 0 ? `${m}m ${remS}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

function formatClock(timestampMs: number): string {
  try {
    return new Date(timestampMs).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: timestampMs - Date.now() < 120_000 ? '2-digit' : undefined,
    });
  } catch {
    return '';
  }
}

function getNextUtcMidnightMs(nowMs: number): number {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
}

export function getApiLowInfo(key: ConnectedKey, nowMs: number): ApiLowInfo | null {
  if (!key.enabled) return null;

  // Temporary rate-limit / RPM / TPM cooldown
  if (key.status === 'cooldown' && key.cooldownUntil && key.cooldownUntil > nowMs) {
    const remainingSec = (key.cooldownUntil - nowMs) / 1000;
    const shortCountdown = formatRemaining(remainingSec);
    const clock = formatClock(key.cooldownUntil);
    return {
      key,
      severity: 'warn',
      reason: 'Rate limit low',
      shortCountdown,
      resetText: clock ? `Resets in ${shortCountdown} (${clock})` : `Resets in ${shortCountdown}`,
    };
  }

  const errText = key.lastError || '';
  const isBillingError = /billing|credit balance|out of credits|402|payment required|spend limit/i.test(
    errText
  );
  const isQuotaOrLimitError =
    /quota|resource_exhausted|insufficient_quota|rate.?limit|429|daily|per day|rpd|rpm|tpm/i.test(
      errText
    );

  // Exhausted due to daily quota / credits
  if (key.status === 'exhausted' && (isBillingError || isQuotaOrLimitError)) {
    if (isBillingError && !/daily|per day|rpd|quota.*reset/i.test(errText)) {
      return {
        key,
        severity: 'error',
        reason: 'Credits low',
        shortCountdown: 'Low',
        resetText: 'Credits depleted — top up or switch key',
      };
    }

    const nextResetMs =
      key.cooldownUntil && key.cooldownUntil > nowMs
        ? key.cooldownUntil
        : getNextUtcMidnightMs(nowMs);
    const remainingSec = (nextResetMs - nowMs) / 1000;
    const shortCountdown = formatRemaining(remainingSec);
    const resetClock = new Date(nextResetMs).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
    return {
      key,
      severity: 'error',
      reason: 'Daily quota low',
      shortCountdown,
      resetText: `Resets in ${shortCountdown} (at ${resetClock})`,
    };
  }

  // Transient error with quota/rate-limit hint
  if (key.status === 'error' && (isQuotaOrLimitError || isBillingError)) {
    return {
      key,
      severity: 'warn',
      reason: 'API limit hit',
      shortCountdown: 'Soon',
      resetText: 'Retrying soon — check quota or reset time',
    };
  }

  return null;
}

interface ApiQuotaWarningToastProps {
  keys: ConnectedKey[];
  nowMs: number;
}

export function ApiQuotaWarningToast({ keys, nowMs }: ApiQuotaWarningToastProps) {
  const warnings = useMemo(() => {
    const list: ApiLowInfo[] = [];
    for (const k of keys) {
      const info = getApiLowInfo(k, nowMs);
      if (info) list.push(info);
    }
    return list;
  }, [keys, nowMs]);

  const signature = warnings.map((w) => `${w.key.id}:${w.key.status}:${w.key.cooldownUntil || 0}`).join('|');
  const [dismissedSig, setDismissedSig] = useState<string>('');

  // Auto-reappear when a new key runs low or its cooldown changes
  useEffect(() => {
    if (!signature && dismissedSig) {
      setDismissedSig('');
    }
  }, [signature, dismissedSig]);

  if (warnings.length === 0 || dismissedSig === signature) {
    return null;
  }

  const visible = warnings.slice(0, 3);
  const extraCount = warnings.length - visible.length;
  const hasError = warnings.some((w) => w.severity === 'error');

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-4 left-4 z-40 w-[calc(100vw-2rem)] max-w-xs sm:max-w-sm rounded-xl border px-3 py-2.5 shadow-2xl backdrop-blur-md ${
        hasError
          ? 'bg-zinc-950/95 border-red-500/45 shadow-red-950/40'
          : 'bg-zinc-950/95 border-amber-500/45 shadow-amber-950/35'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-300">
          <AlertTriangle
            className={`w-3.5 h-3.5 shrink-0 ${hasError ? 'text-red-400' : 'text-amber-400'}`}
          />
          <span className={hasError ? 'text-red-300' : 'text-amber-300'}>
            {warnings.length === 1 ? 'API Limit Warning' : `${warnings.length} API Limits Low`}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setDismissedSig(signature)}
          aria-label="Dismiss API warning"
          className="p-0.5 rounded text-zinc-400 hover:text-white cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="mt-1.5 space-y-1.5">
        {visible.map((w) => (
          <div
            key={w.key.id}
            className="rounded-lg bg-white/[0.04] border border-white/[0.07] px-2.5 py-1.5 text-[11px]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-zinc-100 truncate">{w.key.label}</span>
              <span
                className={`font-mono text-[10px] shrink-0 ${
                  w.severity === 'error' ? 'text-red-300' : 'text-amber-300'
                }`}
              >
                {w.reason}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-1 text-[10.5px] text-zinc-300 tabular-nums">
              <Clock
                className={`w-3 h-3 shrink-0 ${
                  w.severity === 'error' ? 'text-red-400' : 'text-amber-400'
                }`}
              />
              <span>{w.resetText}</span>
            </div>
          </div>
        ))}
        {extraCount > 0 && (
          <p className="text-[10.5px] text-zinc-400 pl-0.5">
            +{extraCount} more API key{extraCount > 1 ? 's' : ''} waiting to reset
          </p>
        )}
      </div>
    </div>
  );
}
