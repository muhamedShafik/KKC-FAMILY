// src/lib/queries.ts
// Full data-layer for KKKC Family – Supabase + Cloudinary
import { uploadToCloudinary } from '@/lib/cloudinary';
import supabase, { isSupabaseConfigured } from './supabase';
import { compareByBirthOrder, compareBySortOrder } from '@/lib/utils';
import type {
  FamilyMember,
  FamilyMemberWithRelations,
  GalleryItem,
  FamilyHistoryEntry,
  Relationship,
  TreeNode,
  RelationshipType,
  MemberStatus,
} from '@/types';

// ─────────────────────────────────────────────────────────────────────────────
// Cloudinary upload (with Supabase storage fallback)
// ─────────────────────────────────────────────────────────────────────────────
export async function uploadFile(
  _bucket: string,
  _path: string,
  file: File
): Promise<string> {
  try {
    const secureUrl = await uploadToCloudinary(file, { bucket: _bucket });
    return secureUrl;
  } catch (err: any) {
    console.warn('Cloudinary upload error:', err);
    if (isSupabaseConfigured) {
      try {
        const { error } = await supabase.storage.from(_bucket).upload(_path, file, { upsert: true });
        if (!error) {
          const { data } = supabase.storage.from(_bucket).getPublicUrl(_path);
          if (data?.publicUrl) return data.publicUrl;
        }
      } catch (sbErr) {
        console.warn('Supabase storage fallback failed:', sbErr);
      }
    }
    throw err;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Family stats cache (localStorage for instant first-paint)
// ─────────────────────────────────────────────────────────────────────────────
export interface FamilyStats {
  totalMembers: number;
  totalGenerations: number;
  totalBranches: number;
}

const STATS_KEY = 'kkkc_family_stats';

export function getCachedFamilyStats(): FamilyStats | null {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as FamilyStats;
  } catch {
    return null;
  }
}

export function setCachedFamilyStats(stats: FamilyStats): void {
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(stats));
  } catch {}
}

/**
 * Synchronize and invalidate all localStorage caches when members are added, updated, or deleted
 */
export function invalidateMemberLocalCaches(
  updatedMember?: Partial<FamilyMember> & { id: string },
  deletedMemberId?: string
): void {
  try {
    // 1. Published members cache
    const rawPub = localStorage.getItem('kkc_published_members_cache_v2');
    if (rawPub) {
      let pubList: FamilyMember[] = JSON.parse(rawPub);
      if (deletedMemberId) {
        pubList = pubList.filter(m => m.id !== deletedMemberId);
      }
      if (updatedMember) {
        const idx = pubList.findIndex(m => m.id === updatedMember.id);
        const isPub = updatedMember.status === 'published';
        if (isPub) {
          if (idx >= 0) {
            pubList[idx] = { ...pubList[idx], ...updatedMember } as FamilyMember;
          } else {
            pubList.push(updatedMember as FamilyMember);
          }
        } else if (updatedMember.status && idx >= 0) {
          pubList.splice(idx, 1);
        }
      }
      localStorage.setItem('kkc_published_members_cache_v2', JSON.stringify(pubList));
    }

    // 2. Founders cache (first published members, oldest first)
    const rawFounders = localStorage.getItem('kkc_founders_cache_v2');
    if (rawFounders) {
      let foundersList: FamilyMember[] = JSON.parse(rawFounders);
      if (deletedMemberId) {
        foundersList = foundersList.filter(m => m.id !== deletedMemberId);
      }
      if (updatedMember) {
        const idx = foundersList.findIndex(m => m.id === updatedMember.id);
        const isFounder = updatedMember.status === 'published' && idx >= 0;
        if (isFounder) {
          foundersList[idx] = { ...foundersList[idx], ...updatedMember } as FamilyMember;
        } else if (idx >= 0) {
          foundersList.splice(idx, 1);
        }
      }
      localStorage.setItem('kkc_founders_cache_v2', JSON.stringify(foundersList));
    }

    // 3. Fallback members cache
    const rawAll = localStorage.getItem('kkc_members_v1');
    if (rawAll) {
      let allList: FamilyMember[] = JSON.parse(rawAll);
      if (deletedMemberId) {
        allList = allList.filter(m => m.id !== deletedMemberId);
      }
      if (updatedMember) {
        const idx = allList.findIndex(m => m.id === updatedMember.id);
        if (idx >= 0) {
          allList[idx] = { ...allList[idx], ...updatedMember } as FamilyMember;
        } else {
          allList.push(updatedMember as FamilyMember);
        }
      }
      localStorage.setItem('kkc_members_v1', JSON.stringify(allList));
    }

    // 4. Invalidate family tree cache so the hierarchy updates immediately
    localStorage.removeItem('kkc_cached_family_tree_v2');

    // 5. Invalidate relations cache
    const relsRaw = localStorage.getItem('kkc_member_relations_cache_v2');
    if (relsRaw) {
      try {
        const rels = JSON.parse(relsRaw) as Record<string, unknown>;
        if (deletedMemberId) delete rels[deletedMemberId];
        if (updatedMember?.id) delete rels[updatedMember.id];
        localStorage.setItem('kkc_member_relations_cache_v2', JSON.stringify(rels));
      } catch {}
    }

    // 6. Reset family stats cache
    localStorage.removeItem(STATS_KEY);
  } catch (err) {
    console.warn('Failed to update local storage caches:', err);
  }
}

export function clearRelationsLocalCache(idA?: string, idB?: string): void {
  try {
    localStorage.removeItem('kkc_cached_family_tree_v2');
    const raw = localStorage.getItem('kkc_member_relations_cache_v2');
    if (raw) {
      const cache = JSON.parse(raw) as Record<string, unknown>;
      if (idA) delete cache[idA];
      if (idB) delete cache[idB];
      localStorage.setItem('kkc_member_relations_cache_v2', JSON.stringify(cache));
    }
  } catch {}
}

// ─────────────────────────────────────────────────────────────────────────────
// Order overrides fallback (if DB migration hasn't been applied yet)
// ─────────────────────────────────────────────────────────────────────────────
const ORDER_OVERRIDES_KEY = 'kkkc_member_orders_v1';
const LOCAL_RELS_KEY = 'kkc_relationships_v1';

interface OrderOverride {
  birth_order?: number | null;
  sort_order?: number | null;
}

function getLocalOrderOverrides(): Record<string, OrderOverride> {
  try {
    return JSON.parse(localStorage.getItem(ORDER_OVERRIDES_KEY) || '{}') as Record<string, OrderOverride>;
  } catch {
    return {};
  }
}

function saveLocalOrderOverride(id: string, override: OrderOverride): void {
  try {
    const map = getLocalOrderOverrides();
    map[id] = override;
    localStorage.setItem(ORDER_OVERRIDES_KEY, JSON.stringify(map));
  } catch {}
}

function removeLocalOrderOverride(id: string): void {
  try {
    const map = getLocalOrderOverrides();
    if (id in map) {
      delete map[id];
      localStorage.setItem(ORDER_OVERRIDES_KEY, JSON.stringify(map));
    }
  } catch {}
}

function applyOrderOverride(
  member: FamilyMember,
  overrides: Record<string, OrderOverride> = getLocalOrderOverrides()
): FamilyMember {
  const ov = overrides[member.id];
  if (!ov) return member;
  return {
    ...member,
    birth_order: member.birth_order !== undefined ? member.birth_order : (ov.birth_order ?? null),
    sort_order: member.sort_order !== undefined ? member.sort_order : (ov.sort_order ?? null),
  };
}

function applyOrderOverrides(members: FamilyMember[]): FamilyMember[] {
  const overrides = getLocalOrderOverrides();
  if (!Object.keys(overrides).length) return members;
  return members.map(m => applyOrderOverride(m, overrides));
}

function normalizeOrderNumber(val: unknown): number | null {
  if (val === '' || val === null || val === undefined) return null;
  const num = Number(val);
  return Number.isFinite(num) ? Math.trunc(num) : null;
}

function isMissingOrderColumnError(err: any): boolean {
  const msg = String(err?.message || err?.details || '');
  return (
    err?.code === 'PGRST204' ||
    err?.code === '42703' ||
    /birth_order|sort_order/i.test(msg)
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Members
// ─────────────────────────────────────────────────────────────────────────────

/** Earliest published members (founders — sorted by sort_order then created_at) */
export async function fetchFounders(): Promise<FamilyMember[]> {
  if (!isSupabaseConfigured) {
    return applyOrderOverrides(getLocalMembers())
      .filter(m => m.status === 'published')
      .sort(compareBySortOrder)
      .slice(0, 4);
  }
  const { data, error } = await supabase
    .from('family_members')
    .select('*')
    .eq('status', 'published')
    .order('created_at', { ascending: true });
  if (error) throw error;
  const members = applyOrderOverrides(data as FamilyMember[])
    .sort(compareBySortOrder)
    .slice(0, 4);
  if (members.length) {
    try { localStorage.setItem('kkc_founders_cache_v2', JSON.stringify(members)); } catch {}
  }
  return members;
}

/** All published members */
export async function fetchPublishedMembers(): Promise<FamilyMember[]> {
  if (!isSupabaseConfigured) {
    return applyOrderOverrides(getLocalMembers())
      .filter(m => m.status === 'published')
      .sort(compareBySortOrder);
  }
  const { data, error } = await supabase
    .from('family_members')
    .select('*')
    .eq('status', 'published')
    .order('created_at', { ascending: true });
  if (error) throw error;
  const members = applyOrderOverrides(data as FamilyMember[]).sort(compareBySortOrder);
  try { localStorage.setItem('kkc_published_members_cache_v2', JSON.stringify(members)); } catch {}
  return members;
}

/** All members (admin) */
export async function fetchAllMembers(): Promise<FamilyMember[]> {
  if (!isSupabaseConfigured) {
    return applyOrderOverrides(getLocalMembers()).sort(compareBySortOrder);
  }
  const { data, error } = await supabase
    .from('family_members')
    .select('*')
    .order('created_at', { ascending: true });
  if (error) throw error;
  return applyOrderOverrides(data as FamilyMember[]).sort(compareBySortOrder);
}

/** Single member by ID */
export async function fetchMemberById(id: string): Promise<FamilyMember | null> {
  if (!isSupabaseConfigured) {
    const found = getLocalMembers().find(m => m.id === id);
    return found ? applyOrderOverride(found) : null;
  }
  const { data, error } = await supabase
    .from('family_members')
    .select('*')
    .eq('id', id)
    .single();
  if (error) return null;
  return applyOrderOverride(data as FamilyMember);
}

function classifyMemberRelationships(id: string, rels: Relationship[]) {
  const parentIds = new Set<string>();
  const spouseIds = new Set<string>();
  const childIds = new Set<string>();
  const siblingIds = new Set<string>();

  for (const r of rels) {
    if (r.member_id === id) {
      if (r.relationship_type === 'parent') parentIds.add(r.related_member_id);
      else if (r.relationship_type === 'spouse') spouseIds.add(r.related_member_id);
      else if (r.relationship_type === 'child') childIds.add(r.related_member_id);
      else if (r.relationship_type === 'sibling') siblingIds.add(r.related_member_id);
    } else if (r.related_member_id === id) {
      if (r.relationship_type === 'parent') childIds.add(r.member_id);
      else if (r.relationship_type === 'child') parentIds.add(r.member_id);
      else if (r.relationship_type === 'spouse') spouseIds.add(r.member_id);
      else if (r.relationship_type === 'sibling') siblingIds.add(r.member_id);
    }
  }

  return { parentIds, spouseIds, childIds, siblingIds };
}

/** Member with related members (parents, spouses, children, siblings sorted by birth order) */
export async function fetchMemberWithRelations(id: string): Promise<FamilyMemberWithRelations | null> {
  if (!isSupabaseConfigured) {
    const all = applyOrderOverrides(getLocalMembers());
    const member = all.find(m => m.id === id);
    if (!member) return null;
    const rels = getLocalRelationships().filter(r => r.member_id === id || r.related_member_id === id);
    const { parentIds, spouseIds, childIds, siblingIds } = classifyMemberRelationships(id, rels);
    const result: FamilyMemberWithRelations = {
      ...member,
      parents: all.filter(m => parentIds.has(m.id)).sort(compareBySortOrder),
      spouses: all.filter(m => spouseIds.has(m.id)).sort(compareBySortOrder),
      children: all.filter(m => childIds.has(m.id)).sort(compareByBirthOrder),
      siblings: all.filter(m => siblingIds.has(m.id)).sort(compareByBirthOrder),
    };
    return result;
  }

  const { data: member, error } = await supabase
    .from('family_members')
    .select('*')
    .eq('id', id)
    .single();
  if (error || !member) return null;

  const { data: rels } = await supabase
    .from('relationships')
    .select('*')
    .or(`member_id.eq.${id},related_member_id.eq.${id}`);

  const typedRels = (rels ?? []) as Relationship[];
  const { parentIds, spouseIds, childIds, siblingIds } = classifyMemberRelationships(id, typedRels);
  const relIds = [...new Set([...parentIds, ...spouseIds, ...childIds, ...siblingIds])];

  let relatedMembers: FamilyMember[] = [];
  if (relIds.length) {
    const { data: rm } = await supabase
      .from('family_members')
      .select('*')
      .in('id', relIds);
    relatedMembers = applyOrderOverrides((rm ?? []) as FamilyMember[]);
  }

  const result: FamilyMemberWithRelations = {
    ...applyOrderOverride(member as FamilyMember),
    parents: relatedMembers.filter(m => parentIds.has(m.id)).sort(compareBySortOrder),
    spouses: relatedMembers.filter(m => spouseIds.has(m.id)).sort(compareBySortOrder),
    children: relatedMembers.filter(m => childIds.has(m.id)).sort(compareByBirthOrder),
    siblings: relatedMembers.filter(m => siblingIds.has(m.id)).sort(compareByBirthOrder),
  };

  // Cache for instant re-use
  try {
    const cache = JSON.parse(localStorage.getItem('kkc_member_relations_cache_v2') || '{}');
    cache[id] = result;
    localStorage.setItem('kkc_member_relations_cache_v2', JSON.stringify(cache));
  } catch {}

  return result;
}

/** Read from member-with-relations cache synchronously */
export function getCachedMemberWithRelations(id: string): FamilyMemberWithRelations | null {
  try {
    const raw = localStorage.getItem('kkc_member_relations_cache_v2');
    if (!raw) return null;
    const cache = JSON.parse(raw) as Record<string, FamilyMemberWithRelations>;
    return cache[id] ?? null;
  } catch {
    return null;
  }
}

/** Create or update a member */
export async function upsertMember(
  member: Partial<FamilyMemberWithRelations> & { full_name: string }
): Promise<FamilyMember> {
  // Strip relational or non-column fields so Supabase schema doesn't reject them
  const {
    parents: _parents,
    spouses: _spouses,
    children: _children,
    siblings: _siblings,
    ...rawPayload
  } = member as any;

  const birthOrder = normalizeOrderNumber(rawPayload.birth_order);
  const sortOrder = normalizeOrderNumber(rawPayload.sort_order);

  const memberPayload = {
    ...rawPayload,
    birth_order: birthOrder,
    sort_order: sortOrder,
  };

  if (!isSupabaseConfigured) {
    const members = getLocalMembers();
    const existing = members.findIndex(m => m.id === memberPayload.id);
    const now = new Date().toISOString();
    const saved: FamilyMember = {
      id: memberPayload.id ?? crypto.randomUUID(),
      full_name: memberPayload.full_name,
      gender: memberPayload.gender ?? 'male',
      dob: memberPayload.dob ?? null,
      dod: memberPayload.dod ?? null,
      bio: memberPayload.bio ?? null,
      occupation: memberPayload.occupation ?? null,
      hometown: memberPayload.hometown ?? null,
      branch: memberPayload.branch ?? null,
      birth_order: birthOrder,
      sort_order: sortOrder,
      status: memberPayload.status ?? 'draft',
      profile_photo_url: memberPayload.profile_photo_url ?? null,
      is_public: memberPayload.is_public ?? true,
      private_notes: memberPayload.private_notes ?? null,
      phone: memberPayload.phone ?? null,
      email: memberPayload.email ?? null,
      created_at: memberPayload.id ? (members[existing]?.created_at ?? now) : now,
      updated_at: now,
    };
    if (existing >= 0) members[existing] = saved; else members.push(saved);
    saveLocalMembers(members);
    invalidateMemberLocalCaches(saved);
    return saved;
  }

  const { data, error } = await supabase
    .from('family_members')
    .upsert({ ...memberPayload, updated_at: new Date().toISOString() })
    .select()
    .single();

  if (error) {
    if (isMissingOrderColumnError(error)) {
      console.warn(
        '[KKKC Family] birth_order/sort_order column missing in Supabase; saving order locally until birth-order-migration.sql is run.'
      );
      const { birth_order: _bo, sort_order: _so, ...fallbackPayload } = memberPayload;
      const { data: fallbackData, error: fallbackError } = await supabase
        .from('family_members')
        .upsert({ ...fallbackPayload, updated_at: new Date().toISOString() })
        .select()
        .single();
      if (fallbackError) throw fallbackError;
      const fallbackSaved = fallbackData as FamilyMember;
      saveLocalOrderOverride(fallbackSaved.id, { birth_order: birthOrder, sort_order: sortOrder });
      const merged: FamilyMember = { ...fallbackSaved, birth_order: birthOrder, sort_order: sortOrder };
      invalidateMemberLocalCaches(merged);
      return merged;
    }
    throw error;
  }

  const saved = data as FamilyMember;
  removeLocalOrderOverride(saved.id);
  invalidateMemberLocalCaches(saved);
  return saved;
}

/** Update birth_order / sort_order for a member (supports inline reordering) */
export async function updateMemberOrder(
  id: string,
  order: { birth_order?: number | null; sort_order?: number | null }
): Promise<FamilyMember> {
  const birthOrder = order.birth_order !== undefined ? normalizeOrderNumber(order.birth_order) : undefined;
  const sortOrder = order.sort_order !== undefined ? normalizeOrderNumber(order.sort_order) : undefined;

  if (!isSupabaseConfigured) {
    const members = getLocalMembers();
    const idx = members.findIndex(m => m.id === id);
    if (idx < 0) throw new Error('Member not found');
    const updated: FamilyMember = {
      ...members[idx],
      ...(birthOrder !== undefined ? { birth_order: birthOrder } : {}),
      ...(sortOrder !== undefined ? { sort_order: sortOrder } : {}),
      updated_at: new Date().toISOString(),
    };
    members[idx] = updated;
    saveLocalMembers(members);
    invalidateMemberLocalCaches(updated);
    return updated;
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (birthOrder !== undefined) patch.birth_order = birthOrder;
  if (sortOrder !== undefined) patch.sort_order = sortOrder;

  const { data, error } = await supabase
    .from('family_members')
    .update(patch)
    .eq('id', id)
    .select()
    .single();

  if (error) {
    if (isMissingOrderColumnError(error)) {
      const current = getLocalOrderOverrides()[id] ?? {};
      const nextOverride: OrderOverride = {
        birth_order: birthOrder !== undefined ? birthOrder : current.birth_order ?? null,
        sort_order: sortOrder !== undefined ? sortOrder : current.sort_order ?? null,
      };
      saveLocalOrderOverride(id, nextOverride);
      const existing = await fetchMemberById(id);
      if (existing) {
        const merged = { ...existing, ...nextOverride };
        invalidateMemberLocalCaches(merged);
        return merged;
      }
      throw new Error('Member not found');
    }
    throw error;
  }

  const saved = data as FamilyMember;
  removeLocalOrderOverride(saved.id);
  invalidateMemberLocalCaches(saved);
  return saved;
}

/** Update birth_order for an ordered list of children (1-based) */
export async function updateChildrenBirthOrder(orderedChildIds: string[]): Promise<void> {
  await Promise.all(
    orderedChildIds.map((childId, index) =>
      updateMemberOrder(childId, { birth_order: index + 1 })
    )
  );
  clearRelationsLocalCache();
}

/** Archive (soft-delete) a member */
export async function archiveMember(id: string): Promise<void> {
  await updateMemberStatus(id, 'archived');
}

/** Permanently delete a member */
export async function deleteMember(id: string): Promise<void> {
  removeLocalOrderOverride(id);
  if (!isSupabaseConfigured) {
    saveLocalMembers(getLocalMembers().filter(m => m.id !== id));
    saveLocalRelationships(
      getLocalRelationships().filter(r => r.member_id !== id && r.related_member_id !== id)
    );
    invalidateMemberLocalCaches(undefined, id);
    return;
  }
  const { error } = await supabase.from('family_members').delete().eq('id', id);
  if (error) throw error;
  invalidateMemberLocalCaches(undefined, id);
}

/** Update member status */
export async function updateMemberStatus(
  id: string,
  status: MemberStatus
): Promise<void> {
  if (!isSupabaseConfigured) {
    const members = getLocalMembers();
    const idx = members.findIndex(m => m.id === id);
    if (idx >= 0) {
      members[idx].status = status;
      saveLocalMembers(members);
      invalidateMemberLocalCaches(members[idx]);
    }
    return;
  }
  const { data, error } = await supabase
    .from('family_members')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  invalidateMemberLocalCaches(data as FamilyMember);
}

// ─────────────────────────────────────────────────────────────────────────────
// Relationships
// ─────────────────────────────────────────────────────────────────────────────

function getInverseRelationType(type: RelationshipType): RelationshipType {
  if (type === 'parent') return 'child';
  if (type === 'child') return 'parent';
  return type;
}

export async function addRelationship(
  memberId: string,
  relatedId: string,
  type: RelationshipType
): Promise<void> {
  if (memberId === relatedId) return;
  const reverseType = getInverseRelationType(type);
  const rows = [
    { member_id: memberId, related_member_id: relatedId, relationship_type: type },
    { member_id: relatedId, related_member_id: memberId, relationship_type: reverseType },
  ];

  if (!isSupabaseConfigured) {
    const existing = getLocalRelationships();
    const now = new Date().toISOString();
    for (const row of rows) {
      const dup = existing.some(
        r =>
          r.member_id === row.member_id &&
          r.related_member_id === row.related_member_id &&
          r.relationship_type === row.relationship_type
      );
      if (!dup) {
        existing.push({
          id: crypto.randomUUID(),
          ...row,
          created_at: now,
        });
      }
    }
    saveLocalRelationships(existing);
    clearRelationsLocalCache(memberId, relatedId);
    return;
  }

  const { error } = await supabase
    .from('relationships')
    .upsert(rows, { onConflict: 'member_id,related_member_id,relationship_type', ignoreDuplicates: true });
  if (error && error.code !== '23505') throw error;
  clearRelationsLocalCache(memberId, relatedId);
}

export async function removeRelationship(
  memberId: string,
  relatedId: string
): Promise<void> {
  if (!isSupabaseConfigured) {
    const filtered = getLocalRelationships().filter(
      r =>
        !(
          (r.member_id === memberId && r.related_member_id === relatedId) ||
          (r.member_id === relatedId && r.related_member_id === memberId)
        )
    );
    saveLocalRelationships(filtered);
    clearRelationsLocalCache(memberId, relatedId);
    return;
  }
  const { error } = await supabase
    .from('relationships')
    .delete()
    .or(`and(member_id.eq.${memberId},related_member_id.eq.${relatedId}),and(member_id.eq.${relatedId},related_member_id.eq.${memberId})`);
  if (error) throw error;
  clearRelationsLocalCache(memberId, relatedId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Family Tree builder
// ─────────────────────────────────────────────────────────────────────────────

export async function buildFamilyTree(rootId?: string): Promise<TreeNode | null> {
  const members = await fetchAllMembers();
  if (!members.length) return null;

  let relationships: Relationship[] = [];
  if (!isSupabaseConfigured) {
    relationships = getLocalRelationships();
  } else {
    const { data: rels } = await supabase.from('relationships').select('*');
    relationships = (rels ?? []) as Relationship[];
  }

  const memberMap = new Map(members.map(m => [m.id, m]));

  // Track members who have at least one parent so we pick an ancestor as default root
  const membersWithParents = new Set<string>();
  for (const r of relationships) {
    if (r.relationship_type === 'parent') membersWithParents.add(r.member_id);
    else if (r.relationship_type === 'child') membersWithParents.add(r.related_member_id);
  }

  const toNode = (m: FamilyMember, visited = new Set<string>()): TreeNode => {
    if (visited.has(m.id)) {
      return {
        id: m.id,
        name: m.full_name,
        gender: m.gender,
        dob: m.dob,
        dod: m.dod,
        profile_photo_url: m.profile_photo_url,
        branch: m.branch,
        birth_order: m.birth_order ?? null,
        sort_order: m.sort_order ?? null,
        spouses: [],
        children: [],
      };
    }
    visited.add(m.id);

    const spouseIds = [
      ...new Set(
        relationships
          .filter(r => (r.member_id === m.id || r.related_member_id === m.id) && r.relationship_type === 'spouse')
          .map(r => r.member_id === m.id ? r.related_member_id : r.member_id)
      ),
    ];

    const parentsToCheck = [m.id, ...spouseIds];
    const rawChildIds = new Set<string>();
    for (const r of relationships) {
      if (parentsToCheck.includes(r.member_id) && r.relationship_type === 'child') {
        rawChildIds.add(r.related_member_id);
      } else if (parentsToCheck.includes(r.related_member_id) && r.relationship_type === 'parent') {
        rawChildIds.add(r.member_id);
      }
    }

    const validChildren = [...rawChildIds]
      .filter(cid => {
        if (cid === m.id || spouseIds.includes(cid)) return false;
        if (visited.has(cid)) return false;
        const isParentOfCurrent = relationships.some(
          r =>
            (r.member_id === m.id && r.related_member_id === cid && r.relationship_type === 'parent') ||
            (r.member_id === cid && r.related_member_id === m.id && r.relationship_type === 'child')
        );
        return !isParentOfCurrent;
      })
      .map(cid => memberMap.get(cid))
      .filter((c): c is FamilyMember => Boolean(c))
      .sort(compareByBirthOrder);

    const validSpouses = spouseIds
      .map(sid => memberMap.get(sid))
      .filter((s): s is FamilyMember => Boolean(s))
      .filter(s => !visited.has(s.id))
      .sort(compareBySortOrder);

    return {
      id: m.id,
      name: m.full_name,
      gender: m.gender,
      dob: m.dob,
      dod: m.dod,
      profile_photo_url: m.profile_photo_url,
      branch: m.branch,
      birth_order: m.birth_order ?? null,
      sort_order: m.sort_order ?? null,
      spouses: validSpouses.map(s => toNode(s, new Set(visited))),
      children: validChildren.map(c => toNode(c, new Set(visited))),
    };
  };

  let root: FamilyMember | undefined = rootId ? memberMap.get(rootId) : undefined;
  if (!root) {
    const published = members.filter(m => m.status === 'published');
    const rootCandidates = published.filter(m => !membersWithParents.has(m.id));
    root = rootCandidates[0] ?? published[0] ?? members.filter(m => !membersWithParents.has(m.id))[0] ?? members[0];
  }
  if (!root) return null;

  const tree = toNode(root);
  if (!rootId) {
    try { localStorage.setItem('kkc_cached_family_tree_v2', JSON.stringify(tree)); } catch {}
  }
  return tree;
}

// ─────────────────────────────────────────────────────────────────────────────
// Gallery
// ─────────────────────────────────────────────────────────────────────────────

export async function fetchGallery(publishedOnly = true): Promise<GalleryItem[]> {
  if (!isSupabaseConfigured) return [];
  let q = supabase.from('gallery_items').select('*').order('created_at', { ascending: false });
  if (publishedOnly) q = q.eq('is_published', true);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as GalleryItem[];
}

export async function upsertGalleryItem(item: Partial<GalleryItem>): Promise<GalleryItem> {
  if (!isSupabaseConfigured) throw new Error('Supabase not connected');
  const { data, error } = await supabase
    .from('gallery_items')
    .upsert(item)
    .select()
    .single();
  if (error) throw error;
  return data as GalleryItem;
}

export async function deleteGalleryItem(id: string): Promise<void> {
  if (!isSupabaseConfigured) return;
  const { error } = await supabase.from('gallery_items').delete().eq('id', id);
  if (error) throw error;
}

// ─────────────────────────────────────────────────────────────────────────────
// History
// ─────────────────────────────────────────────────────────────────────────────

export async function fetchHistory(publishedOnly = true): Promise<FamilyHistoryEntry[]> {
  if (!isSupabaseConfigured) return [];
  let q = supabase.from('life_events').select('*').order('created_at', { ascending: false });
  if (publishedOnly) q = q.eq('is_published', true);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as FamilyHistoryEntry[];
}

export async function upsertHistoryEntry(entry: Partial<FamilyHistoryEntry>): Promise<FamilyHistoryEntry> {
  if (!isSupabaseConfigured) throw new Error('Supabase not connected');
  const { data, error } = await supabase
    .from('life_events')
    .upsert(entry)
    .select()
    .single();
  if (error) throw error;
  return data as FamilyHistoryEntry;
}

export async function deleteHistoryEntry(id: string): Promise<void> {
  if (!isSupabaseConfigured) return;
  const { error } = await supabase.from('life_events').delete().eq('id', id);
  if (error) throw error;
}

// ─────────────────────────────────────────────────────────────────────────────
// Founders setup wizard
// ─────────────────────────────────────────────────────────────────────────────

export interface FoundersSetupPayload {
  headId?: string;
  headName: string;
  headGender: 'male' | 'female' | 'other';
  headDob: string | null;
  headDod: string | null;
  headOccupation: string | null;
  headHometown: string | null;
  headBio: string | null;
  headPhotoUrl: string | null;

  partnerId?: string;
  partnerName: string;
  partnerGender: 'male' | 'female' | 'other';
  partnerDob: string | null;
  partnerDod: string | null;
  partnerOccupation: string | null;
  partnerHometown: string | null;
  partnerBio: string | null;
  partnerPhotoUrl: string | null;

  branchName: string;
}

export async function setupFounders(data: FoundersSetupPayload): Promise<{ head: FamilyMember; partner?: FamilyMember }> {
  const head = await upsertMember({
    ...(data.headId ? { id: data.headId } : {}),
    full_name: data.headName,
    gender: data.headGender,
    dob: data.headDob,
    dod: data.headDod,
    occupation: data.headOccupation,
    hometown: data.headHometown,
    bio: data.headBio,
    profile_photo_url: data.headPhotoUrl || '/uploads/founders.jpg',
    branch: data.branchName || 'Founding Roots',
    status: 'published',
    is_public: true,
  });

  let partner: FamilyMember | undefined;
  if (data.partnerName?.trim()) {
    partner = await upsertMember({
      ...(data.partnerId ? { id: data.partnerId } : {}),
      full_name: data.partnerName,
      gender: data.partnerGender,
      dob: data.partnerDob,
      dod: data.partnerDod,
      occupation: data.partnerOccupation,
      hometown: data.partnerHometown,
      bio: data.partnerBio,
      profile_photo_url: data.partnerPhotoUrl || '/uploads/founders.jpg',
      branch: data.branchName || 'Founding Roots',
      status: 'published',
      is_public: true,
    });
    await addRelationship(head.id, partner.id, 'spouse');
  }

  return { head, partner };
}

// ─────────────────────────────────────────────────────────────────────────────
// Export
// ─────────────────────────────────────────────────────────────────────────────

export async function exportFamilyData() {
  const members = await fetchAllMembers();
  const gallery = await fetchGallery(false);
  const history = await fetchHistory(false);
  return { members, gallery, history, exportedAt: new Date().toISOString() };
}

// ─────────────────────────────────────────────────────────────────────────────
// Local-storage helpers (offline / no-Supabase mode)
// ─────────────────────────────────────────────────────────────────────────────

function getLocalMembers(): FamilyMember[] {
  try {
    return JSON.parse(localStorage.getItem('kkc_members_v1') || '[]') as FamilyMember[];
  } catch {
    return [];
  }
}

function saveLocalMembers(members: FamilyMember[]): void {
  try {
    localStorage.setItem('kkc_members_v1', JSON.stringify(members));
  } catch {}
}

function getLocalRelationships(): Relationship[] {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_RELS_KEY) || '[]') as Relationship[];
  } catch {
    return [];
  }
}

function saveLocalRelationships(rels: Relationship[]): void {
  try {
    localStorage.setItem(LOCAL_RELS_KEY, JSON.stringify(rels));
  } catch {}
}
