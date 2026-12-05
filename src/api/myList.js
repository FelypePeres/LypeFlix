// src/api/myList.js
import { getServerUrl } from './jellyfin.js';

const MY_LIST_KEY_PREFIX = 'lypeflix_my_list_v1_';
const listeners = new Set();

// Cache de snapshot para manter referência estável no useSyncExternalStore
let cachedScopeKey = null;
let cachedRawValue = null;
let cachedEntries = [];

function resolveServerUrl(serverUrl) {
  const resolved = serverUrl || getServerUrl() || 'default';
  return String(resolved).replace(/\/+$/, '');
}

function resolveUserId(userId) {
  if (userId) return String(userId);
  if (typeof localStorage !== 'undefined') {
    const stored = localStorage.getItem('jellyfin_user_id');
    if (stored) return String(stored);
  }
  return 'anon';
}

export function getMyListStorageKey(userId, serverUrl) {
  const srv = encodeURIComponent(resolveServerUrl(serverUrl));
  const usr = encodeURIComponent(resolveUserId(userId));
  return `${MY_LIST_KEY_PREFIX}${srv}_${usr}`;
}

export function pickMyListItemSnapshot(item, resolvedType) {
  if (!item || typeof item !== 'object') return null;
  const type = resolvedType || item.Type || 'Movie';
  return {
    Id: item.Id,
    Name: item.Name || '',
    Type: type,
    ProductionYear: item.ProductionYear ?? null,
    Genres: Array.isArray(item.Genres) ? item.Genres : [],
    OfficialRating: item.OfficialRating ?? null,
    CommunityRating: item.CommunityRating ?? null,
    Overview: item.Overview ?? '',
    PrimaryImageAspectRatio: item.PrimaryImageAspectRatio ?? null,
    ImageTags: item.ImageTags && typeof item.ImageTags === 'object' ? { ...item.ImageTags } : undefined,
    BackdropImageTags: Array.isArray(item.BackdropImageTags) ? [...item.BackdropImageTags] : undefined,
    ParentBackdropItemId: item.ParentBackdropItemId ?? undefined,
    ParentBackdropImageTags: Array.isArray(item.ParentBackdropImageTags)
      ? [...item.ParentBackdropImageTags]
      : undefined,
    SeriesId: item.SeriesId ?? undefined,
    SeriesPrimaryImageTag: item.SeriesPrimaryImageTag ?? undefined,
    UserData: item.UserData && typeof item.UserData === 'object' ? { ...item.UserData } : undefined,
  };
}

/**
 * Resolve o alvo canônico para Minha lista:
 * - Filmes são salvos pelo próprio Id.
 * - Séries são salvas pela série inteira (Type === 'Series').
 * - Episódios com SeriesId são resolvidos para a série pai.
 */
export function resolveMyListTarget(itemOrId) {
  if (!itemOrId) return null;
  if (typeof itemOrId === 'string') {
    const trimmed = itemOrId.trim();
    return trimmed ? { id: trimmed, type: null, item: null } : null;
  }
  if (typeof itemOrId !== 'object') return null;

  if (itemOrId.Type === 'Episode') {
    if (!itemOrId.SeriesId) return null;
    const seriesSnapshot = {
      Id: itemOrId.SeriesId,
      Name: itemOrId.SeriesName || itemOrId.Name || 'Série',
      Type: 'Series',
      ProductionYear: itemOrId.ProductionYear ?? null,
      ImageTags: itemOrId.SeriesPrimaryImageTag
        ? { Primary: itemOrId.SeriesPrimaryImageTag }
        : undefined,
      BackdropImageTags: Array.isArray(itemOrId.ParentBackdropImageTags)
        ? [...itemOrId.ParentBackdropImageTags]
        : Array.isArray(itemOrId.BackdropImageTags)
          ? [...itemOrId.BackdropImageTags]
          : undefined,
    };
    return {
      id: String(itemOrId.SeriesId),
      type: 'Series',
      item: seriesSnapshot,
    };
  }

  if (itemOrId.Type === 'Series' || itemOrId.Type === 'Movie') {
    if (!itemOrId.Id) return null;
    return {
      id: String(itemOrId.Id),
      type: itemOrId.Type,
      item: pickMyListItemSnapshot(itemOrId, itemOrId.Type),
    };
  }

  if (!itemOrId.Type && itemOrId.Id) {
    return {
      id: String(itemOrId.Id),
      type: 'Movie',
      item: pickMyListItemSnapshot(itemOrId, 'Movie'),
    };
  }

  return null;
}

function normalizeStoredEntries(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const normalized = [];

  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object' || !entry.id) continue;
    const id = String(entry.id);
    if (seen.has(id)) continue;
    seen.add(id);

    const type = entry.type === 'Series' ? 'Series' : 'Movie';
    const addedAt = Number.isFinite(Number(entry.addedAt)) ? Number(entry.addedAt) : 0;
    const item = entry.item && typeof entry.item === 'object'
      ? { ...entry.item, Id: id, Type: entry.item.Type || type }
      : { Id: id, Name: '', Type: type };

    normalized.push({ id, type, addedAt, item });
  }

  // Mais recentemente salvos primeiro
  normalized.sort((a, b) => b.addedAt - a.addedAt);
  return normalized;
}

function readRawFromStorage(key) {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeEntriesToStorage(key, entries) {
  const serialized = JSON.stringify(entries);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, serialized);
    }
  } catch {
    // Ignora falhas de quota/storage
  }
  cachedScopeKey = key;
  cachedRawValue = serialized;
  cachedEntries = entries;
  notifyMyListListeners();
}

export function notifyMyListListeners() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Isola falhas de ouvintes individuais
    }
  }
}

export function subscribeMyList(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);

  const handleStorage = (event) => {
    if (!event || !event.key || event.key.startsWith(MY_LIST_KEY_PREFIX)) {
      cachedScopeKey = null;
      cachedRawValue = null;
      listener();
    }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', handleStorage);
  }

  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', handleStorage);
    }
  };
}

export function getMyListEntries(userId, serverUrl) {
  const key = getMyListStorageKey(userId, serverUrl);
  const raw = readRawFromStorage(key);

  if (key === cachedScopeKey && raw === cachedRawValue) {
    return cachedEntries;
  }

  let parsed = [];
  if (raw) {
    try {
      parsed = normalizeStoredEntries(JSON.parse(raw));
    } catch {
      parsed = [];
    }
  }

  cachedScopeKey = key;
  cachedRawValue = raw;
  cachedEntries = parsed;
  return cachedEntries;
}

export function isInMyList(itemOrId, userId, serverUrl) {
  const target = resolveMyListTarget(itemOrId);
  if (!target) return false;
  const entries = getMyListEntries(userId, serverUrl);
  return entries.some((entry) => entry.id === target.id);
}

export function addToMyList(item, userId, serverUrl, nowFn = Date.now) {
  const target = resolveMyListTarget(item);
  if (!target || !target.type) {
    return getMyListEntries(userId, serverUrl);
  }

  const key = getMyListStorageKey(userId, serverUrl);
  const current = getMyListEntries(userId, serverUrl);

  // Evita duplicatas mantendo o registro existente
  if (current.some((entry) => entry.id === target.id)) {
    return current;
  }

  const newEntry = {
    id: target.id,
    type: target.type,
    addedAt: Number(nowFn()) || Date.now(),
    item: target.item,
  };

  const next = [newEntry, ...current];
  writeEntriesToStorage(key, next);
  return next;
}

export function removeFromMyList(itemOrId, userId, serverUrl) {
  const target = resolveMyListTarget(itemOrId);
  if (!target) {
    return getMyListEntries(userId, serverUrl);
  }

  const key = getMyListStorageKey(userId, serverUrl);
  const current = getMyListEntries(userId, serverUrl);
  if (!current.some((entry) => entry.id === target.id)) {
    return current;
  }

  const next = current.filter((entry) => entry.id !== target.id);
  writeEntriesToStorage(key, next);
  return next;
}

export function toggleMyList(item, userId, serverUrl, nowFn = Date.now) {
  const target = resolveMyListTarget(item);
  if (!target) {
    return { saved: false, entries: getMyListEntries(userId, serverUrl) };
  }

  const currentlySaved = isInMyList(target.id, userId, serverUrl);
  if (currentlySaved) {
    const entries = removeFromMyList(target.id, userId, serverUrl);
    return { saved: false, entries };
  }

  const entries = addToMyList(item, userId, serverUrl, nowFn);
  return { saved: true, entries };
}

export function updateMyListItemUserData(itemId, userData, userId, serverUrl) {
  if (!itemId || !userData) return getMyListEntries(userId, serverUrl);
  const key = getMyListStorageKey(userId, serverUrl);
  const current = getMyListEntries(userId, serverUrl);

  let changed = false;
  const next = current.map((entry) => {
    if (entry.id !== String(itemId)) return entry;
    changed = true;
    return {
      ...entry,
      item: {
        ...entry.item,
        UserData: {
          ...(entry.item?.UserData || {}),
          ...userData,
        },
      },
    };
  });

  if (changed) {
    writeEntriesToStorage(key, next);
  }
  return changed ? next : current;
}

export function refreshMyListItems(fetchedItems, userId, serverUrl) {
  if (!Array.isArray(fetchedItems) || fetchedItems.length === 0) {
    return getMyListEntries(userId, serverUrl);
  }

  const byId = new Map();
  for (const item of fetchedItems) {
    if (item && item.Id) {
      byId.set(String(item.Id), item);
    }
  }

  const key = getMyListStorageKey(userId, serverUrl);
  const current = getMyListEntries(userId, serverUrl);

  let changed = false;
  const next = current.map((entry) => {
    const fresh = byId.get(entry.id);
    if (!fresh) return entry;
    changed = true;
    const resolvedType = fresh.Type === 'Series' ? 'Series' : entry.type;
    return {
      ...entry,
      type: resolvedType,
      item: pickMyListItemSnapshot(fresh, resolvedType),
    };
  });

  if (changed) {
    writeEntriesToStorage(key, next);
  }
  return changed ? next : current;
}
