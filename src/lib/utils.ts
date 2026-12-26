import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { differenceInYears, format, parseISO, isValid } from 'date-fns';

// ── Tailwind class utility ────────────────────────────────────
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ── Date helpers ──────────────────────────────────────────────
export function calcAge(dob: string | null, dod?: string | null): number | null {
  if (!dob) return null;
  try {
    const birth = parseISO(dob);
    const end = dod ? parseISO(dod) : new Date();
    if (!isValid(birth)) return null;
    return differenceInYears(end, birth);
  } catch {
    return null;
  }
}

export function formatDate(date: string | null, fmt = 'dd MMM yyyy'): string {
  if (!date) return '—';
  try {
    const d = parseISO(date);
    return isValid(d) ? format(d, fmt) : '—';
  } catch {
    return '—';
  }
}

export function yearOnly(date: string | null): string {
  if (!date) return '—';
  try {
    const d = parseISO(date);
    return isValid(d) ? format(d, 'yyyy') : '—';
  } catch {
    return '—';
  }
}

// ── String helpers ────────────────────────────────────────────
export function initials(name: string): string {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0].toUpperCase())
    .join('');
}

export function truncate(str: string, max: number): string {
  if (str.length <= max) return str;
  return str.slice(0, max).trimEnd() + '…';
}

// ── Build Supabase public URL ─────────────────────────────────
export function storageUrl(bucket: string, path: string): string {
  const base = import.meta.env.VITE_SUPABASE_URL;
  return `${base}/storage/v1/object/public/${bucket}/${path}`;
}

// ── Placeholder avatar colour (deterministic from name) ───────
const PALETTE = [
  '#c8871f', '#855511', '#a66c17', '#6b420d',
  '#8B6914', '#D4A853', '#7c5c10', '#b07d25',
];
export function avatarColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return PALETTE[Math.abs(hash) % PALETTE.length];
}

// ── Member sorting helpers ─────────────────────────────────────
export interface SortableMemberLike {
  birth_order?: number | null;
  sort_order?: number | null;
  dob?: string | null;
  created_at?: string | null;
  full_name?: string;
  name?: string;
}

function compareNullableNumbers(a: number | null | undefined, b: number | null | undefined): number {
  const aValid = typeof a === 'number' && Number.isFinite(a);
  const bValid = typeof b === 'number' && Number.isFinite(b);
  if (aValid && bValid) return (a as number) - (b as number);
  if (aValid) return -1;
  if (bValid) return 1;
  return 0;
}

function compareNullableDatesAsc(a: string | null | undefined, b: string | null | undefined): number {
  if (a && b) return a.localeCompare(b);
  if (a) return -1;
  if (b) return 1;
  return 0;
}

/** Sort children / siblings by birth order: explicit birth_order -> DOB (oldest first) -> sort_order -> created_at -> name */
export function compareByBirthOrder(a: SortableMemberLike, b: SortableMemberLike): number {
  const birthCmp = compareNullableNumbers(a.birth_order, b.birth_order);
  if (birthCmp !== 0) return birthCmp;

  const dobCmp = compareNullableDatesAsc(a.dob, b.dob);
  if (dobCmp !== 0) return dobCmp;

  const sortCmp = compareNullableNumbers(a.sort_order, b.sort_order);
  if (sortCmp !== 0) return sortCmp;

  const createdCmp = compareNullableDatesAsc(a.created_at, b.created_at);
  if (createdCmp !== 0) return createdCmp;

  return (a.full_name ?? a.name ?? '').localeCompare(b.full_name ?? b.name ?? '');
}

/** Sort general member lists by explicit sort_order (nulls last) -> created_at -> birth_order -> DOB -> name */
export function compareBySortOrder(a: SortableMemberLike, b: SortableMemberLike): number {
  const sortCmp = compareNullableNumbers(a.sort_order, b.sort_order);
  if (sortCmp !== 0) return sortCmp;

  const createdCmp = compareNullableDatesAsc(a.created_at, b.created_at);
  if (createdCmp !== 0) return createdCmp;

  const birthCmp = compareNullableNumbers(a.birth_order, b.birth_order);
  if (birthCmp !== 0) return birthCmp;

  const dobCmp = compareNullableDatesAsc(a.dob, b.dob);
  if (dobCmp !== 0) return dobCmp;

  return (a.full_name ?? a.name ?? '').localeCompare(b.full_name ?? b.name ?? '');
}


