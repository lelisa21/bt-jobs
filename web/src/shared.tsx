import React, { createContext, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError, api, type Session } from './api';

export const SessionContext = createContext<{
  session: Session | null;
  setSession: (session: Session | null) => void;
}>({ session: null, setSession: () => {} });

export const useSession = () => useContext(SessionContext);

export const sourcePayload = (source: any) => ({
  name: source.name,
  type: source.type,
  url: source.url,
  enabled: source.enabled,
  categories: source.categories,
  channel_id: source.channel_id || null,
  interval_minutes: Number(source.interval_minutes),
  max_items_per_run: Number(source.max_items_per_run),
  freshness_hours: Number(source.freshness_hours),
  respect_robots: source.respect_robots !== false,
  config: source.config || {},
});

export const categories = [
  'job',
  'internship',
  'scholarship',
  'hackathon',
  'event',
  'opensource',
];

export const titleCase = (value: string) =>
  value.replace(/_/g, ' ').replace(/\b\w/g, (character) => character.toUpperCase());

export const safeWebUrl = (value: any): string | undefined => {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : undefined;
  } catch {
    return;
  }
};

export const useApiQuery = <T,>(key: unknown[], path: string, enabled = true) =>
  useQuery<T>({
    queryKey: key,
    queryFn: () => api<T>(path),
    enabled,
  });

export function Toast({
  message,
  onClose,
}: {
  message: string;
  onClose: () => void;
}) {
  if (!message) return null;
  return (
    <div className="toast" role="status">
      <span>{message}</span>
      <button onClick={onClose} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const value = error as Error;
  return (
    <div className="notice error" role="alert">
      {value.message}
      {value instanceof ApiError && value.status === 0 ? (
        <span> The API will retry when you reload this page.</span>
      ) : null}
    </div>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="loading" role="status">
      {label}
    </div>
  );
}

export function Empty({ text }: { text: string }) {
  return (
    <div className="empty-state">
      <span className="empty-mark">✳</span>
      <p>{text}</p>
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  action,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {action && <div>{action}</div>}
    </div>
  );
}
