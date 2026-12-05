// src/api/itemPreparation.js
// Acompanhamento por título da preparação de filmes e séries recém-adicionados no Jellyfin.
// Combina sinais reais do servidor (WebSocket RefreshProgress, LibraryChanged, ImageTags,
// RecursiveItemCount/ChildCount, MediaSources, DateCreated) com janela finita por item.

import {
  fetchItemsByIds,
  buildJellyfinSocketUrl,
  bumpImageCacheBuster,
  getServerUrl,
} from './jellyfin.js';

export const RECENT_ITEM_THRESHOLD_MS = 10 * 60 * 1000; // 10 min para considerar recém-adicionado
export const MOVIE_PREP_WINDOW_MS = 90 * 1000; // 90s de janela curta para capa/mídia de filme novo
export const SERIES_PREP_WINDOW_MS = 180 * 1000; // 3 min de janela inicial para episódios/capa de série nova
export const REFRESH_PROGRESS_STALE_MS = 60 * 1000; // 60s sem atualização de RefreshProgress encerra sinal ativo
export const POLL_INTERVAL_MS = 4000; // Sondagem em lote apenas enquanto houver itens pendentes
export const MAX_CONSECUTIVE_POLL_ERRORS = 3;
const MAX_BATCH_SIZE = 40;
const CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000;
const SESSION_STORAGE_PREFIX = 'lypeflix_item_prep_v1_';

// ============================================================================
// FUNÇÕES PURAS DE AVALIAÇÃO (EXPORTADAS PARA REUSO E TESTES UNITÁRIOS)
// ============================================================================

export function hasPrimaryArtwork(item) {
  if (!item) return false;
  return Boolean(item.ImageTags?.Primary || (item.SeriesId && item.SeriesPrimaryImageTag));
}

export function hasBackdropArtwork(item) {
  if (!item) return false;
  return Boolean(
    (Array.isArray(item.BackdropImageTags) && item.BackdropImageTags.length > 0) ||
      item.ImageTags?.Backdrop ||
      (item.ParentBackdropItemId &&
        Array.isArray(item.ParentBackdropImageTags) &&
        item.ParentBackdropImageTags.length > 0)
  );
}

/**
 * Determina se um filme ou episódio possui mídia reproduzível disponível no Jellyfin.
 * Não depende de capa, backdrop ou sinopse.
 */
export function hasPlayableMedia(item) {
  if (!item || !item.Id) return false;
  if (item.Type === 'Series') return false;
  if (item.LocationType === 'Virtual') return false;

  if (Array.isArray(item.MediaSources)) {
    return item.MediaSources.some((src) => src && src.LocationType !== 'Virtual');
  }

  return Boolean(
    (typeof item.RunTimeTicks === 'number' && item.RunTimeTicks > 0) ||
      (typeof item.Path === 'string' && item.Path.trim().length > 0)
  );
}

/**
 * Indica se uma série está explicitamente sem episódios segundo os contadores do Jellyfin.
 */
export function isSeriesWithoutEpisodes(item) {
  if (!item || item.Type !== 'Series') return false;
  if (typeof item.RecursiveItemCount === 'number') {
    return item.RecursiveItemCount === 0;
  }
  if (typeof item.ChildCount === 'number') {
    return item.ChildCount === 0;
  }
  return false;
}

/**
 * Verifica se o item foi criado recentemente no banco do Jellyfin (DateCreated).
 * Títulos antigos nunca entram em estado de preparação por falta de capa ou metadados.
 */
export function isRecentlyCreated(item, now = Date.now(), thresholdMs = RECENT_ITEM_THRESHOLD_MS) {
  if (!item || !item.DateCreated) return false;
  const createdMs = Date.parse(item.DateCreated);
  if (!Number.isFinite(createdMs)) return false;
  const ageMs = now - createdMs;
  return ageMs >= -CLOCK_SKEW_TOLERANCE_MS && ageMs <= thresholdMs;
}

/**
 * Verifica se existe sinal ativo de RefreshProgress (< 100%) para o item.
 */
export function hasActiveRefreshProgress(record, now = Date.now()) {
  if (!record || typeof record.refreshProgress !== 'number') return false;
  if (record.refreshProgress >= 100) return false;
  const updatedAt = record.refreshProgressUpdatedAt || 0;
  return now - updatedAt < REFRESH_PROGRESS_STALE_MS;
}

/**
 * Avalia o estado de preparação de um único título de forma determinística.
 *
 * @returns {{
 *   isPreparing: boolean,
 *   reason: string,
 *   isError: boolean,
 *   isTimedOut: boolean,
 *   shouldPoll: boolean,
 *   hasArtwork: boolean,
 *   playable: boolean
 * }}
 */
export function evaluateItemPreparation(item, record = null, now = Date.now()) {
  const hasArtwork = hasPrimaryArtwork(item);
  const playable = hasPlayableMedia(item);

  if (!item || !item.Id || (item.Type !== 'Movie' && item.Type !== 'Series')) {
    return {
      isPreparing: false,
      reason: 'unsupported',
      isError: false,
      isTimedOut: false,
      shouldPoll: false,
      hasArtwork,
      playable,
    };
  }

  // 1. Sinal direto do Jellyfin (WebSocket RefreshProgress < 100%) tem prioridade
  if (hasActiveRefreshProgress(record, now)) {
    return {
      isPreparing: true,
      reason: 'refresh_progress',
      isError: false,
      isTimedOut: false,
      shouldPoll: true,
      hasArtwork,
      playable,
    };
  }

  // 2. Diferencia falha de consulta de preparação
  if (record?.queryError) {
    return {
      isPreparing: false,
      reason: 'query_error',
      isError: true,
      isTimedOut: false,
      shouldPoll: false,
      hasArtwork,
      playable,
    };
  }

  // 3. Janela encerrada/concluída anteriormente não deve reiniciar ao reabrir telas
  if (record?.settled) {
    return {
      isPreparing: false,
      reason: record.timedOut ? 'timeout' : 'settled',
      isError: false,
      isTimedOut: Boolean(record.timedOut),
      shouldPoll: false,
      hasArtwork,
      playable,
    };
  }

  if (record?.deadlineAt && now >= record.deadlineAt) {
    return {
      isPreparing: false,
      reason: 'timeout',
      isError: false,
      isTimedOut: true,
      shouldPoll: false,
      hasArtwork,
      playable,
    };
  }

  // 4. Apenas itens recém-detectados (DateCreated recente ou evento LibraryChanged) entram na janela
  const isNew = Boolean(record?.detectedViaLibraryEvent || isRecentlyCreated(item, now));
  if (!isNew) {
    return {
      isPreparing: false,
      reason: 'not_recent',
      isError: false,
      isTimedOut: false,
      shouldPoll: false,
      hasArtwork,
      playable,
    };
  }

  // 5. Regras específicas por tipo
  if (item.Type === 'Series') {
    const confirmedHasEpisodes =
      record?.confirmedEpisodeCount > 0 ||
      (typeof item.RecursiveItemCount === 'number' && item.RecursiveItemCount > 0);
    const missingEpisodes =
      !confirmedHasEpisodes &&
      (record?.confirmedZeroEpisodes === true || isSeriesWithoutEpisodes(item));

    if (missingEpisodes) {
      return {
        isPreparing: true,
        reason: 'awaiting_episodes',
        isError: false,
        isTimedOut: false,
        shouldPoll: true,
        hasArtwork,
        playable: false,
      };
    }

    if (!hasArtwork) {
      const artworkDeadline = record?.artworkDeadlineAt || (record?.firstTrackedAt ? record.firstTrackedAt + MOVIE_PREP_WINDOW_MS : null);
      if (artworkDeadline && now >= artworkDeadline) {
        return {
          isPreparing: false,
          reason: 'artwork_timeout',
          isError: false,
          isTimedOut: true,
          shouldPoll: false,
          hasArtwork: false,
          playable: false,
        };
      }
      return {
        isPreparing: true,
        reason: 'awaiting_artwork',
        isError: false,
        isTimedOut: false,
        shouldPoll: true,
        hasArtwork: false,
        playable: false,
      };
    }

    return {
      isPreparing: false,
      reason: 'ready',
      isError: false,
      isTimedOut: false,
      shouldPoll: false,
      hasArtwork: true,
      playable: false,
    };
  }

  // Movie
  const explicitlyMissingMedia = Array.isArray(item.MediaSources) && !playable;
  if (explicitlyMissingMedia) {
    return {
      isPreparing: true,
      reason: 'awaiting_media',
      isError: false,
      isTimedOut: false,
      shouldPoll: true,
      hasArtwork,
      playable: false,
    };
  }

  if (!hasArtwork) {
    return {
      isPreparing: true,
      reason: 'awaiting_artwork',
      isError: false,
      isTimedOut: false,
      shouldPoll: true,
      hasArtwork: false,
      playable,
    };
  }

  return {
    isPreparing: false,
    reason: 'ready',
    isError: false,
    isTimedOut: false,
    shouldPoll: false,
    hasArtwork: true,
    playable,
  };
}

/**
 * Mescla uma atualização vinda do Jellyfin preservando campos existentes não retornados.
 */
export function mergeItemUpdate(existingItem, freshItem) {
  if (!existingItem) return freshItem;
  if (!freshItem) return existingItem;

  return {
    ...existingItem,
    ...freshItem,
    ImageTags: freshItem.ImageTags || existingItem.ImageTags,
    BackdropImageTags: Array.isArray(freshItem.BackdropImageTags)
      ? freshItem.BackdropImageTags
      : existingItem.BackdropImageTags,
    UserData: freshItem.UserData
      ? { ...existingItem.UserData, ...freshItem.UserData }
      : existingItem.UserData,
    MediaSources: Array.isArray(freshItem.MediaSources)
      ? freshItem.MediaSources
      : existingItem.MediaSources,
    ProviderIds: freshItem.ProviderIds || existingItem.ProviderIds,
  };
}

// ============================================================================
// GERENCIADOR DE SESSÃO (TRACKER + BATCH POLLING + WEBSOCKET JELLYFIN)
// ============================================================================

const state = {
  userId: null,
  serverUrl: null,
  token: null,
  records: new Map(), // itemId -> record
  latestItems: new Map(), // itemId -> último DTO conhecido
  pendingIds: new Set(),
  pollTimer: null,
  isPolling: false,
  consecutiveErrors: 0,
  socket: null,
  keepAliveTimer: null,
  reconnectTimer: null,
  reconnectAttempts: 0,
  libraryDebounceTimer: null,
  queuedLibraryIds: new Set(),
  monitorActive: false,
  stateListeners: new Set(),
  itemUpdateListeners: new Set(),
  libraryChangedListeners: new Set(),
};

function getStorageKey(serverUrl, userId) {
  const srv = encodeURIComponent(serverUrl || 'default');
  const usr = encodeURIComponent(userId || 'anon');
  return `${SESSION_STORAGE_PREFIX}${srv}_${usr}`;
}

function loadPersistedRecords(serverUrl, userId) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const raw = sessionStorage.getItem(getStorageKey(serverUrl, userId));
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;
    const now = Date.now();
    for (const [id, rec] of Object.entries(parsed)) {
      if (!rec || typeof rec !== 'object') continue;
      // Limpa entradas muito antigas (> 2h) para manter storage enxuto
      if (rec.firstTrackedAt && now - rec.firstTrackedAt > 2 * 60 * 60 * 1000) continue;
      state.records.set(id, {
        itemId: id,
        firstTrackedAt: rec.firstTrackedAt || now,
        deadlineAt: rec.deadlineAt || now,
        artworkDeadlineAt: rec.artworkDeadlineAt || rec.deadlineAt || now,
        settled: Boolean(rec.settled),
        timedOut: Boolean(rec.timedOut),
        detectedViaLibraryEvent: Boolean(rec.detectedViaLibraryEvent),
        confirmedZeroEpisodes: Boolean(rec.confirmedZeroEpisodes),
        confirmedEpisodeCount: typeof rec.confirmedEpisodeCount === 'number' ? rec.confirmedEpisodeCount : 0,
        refreshProgress: null,
        refreshProgressUpdatedAt: 0,
        queryError: false,
      });
    }
  } catch {
    // Ignora falha de sessionStorage indisponível
  }
}

function persistRecords() {
  try {
    if (typeof sessionStorage === 'undefined' || !state.serverUrl || !state.userId) return;
    const payload = {};
    for (const [id, rec] of state.records.entries()) {
      payload[id] = {
        firstTrackedAt: rec.firstTrackedAt,
        deadlineAt: rec.deadlineAt,
        artworkDeadlineAt: rec.artworkDeadlineAt,
        settled: rec.settled,
        timedOut: rec.timedOut,
        detectedViaLibraryEvent: rec.detectedViaLibraryEvent,
        confirmedZeroEpisodes: rec.confirmedZeroEpisodes,
        confirmedEpisodeCount: rec.confirmedEpisodeCount,
      };
    }
    sessionStorage.setItem(getStorageKey(state.serverUrl, state.userId), JSON.stringify(payload));
  } catch {
    // Ignora erro de quota
  }
}

function ensureSessionScope(userId = null, serverUrl = null) {
  const resolvedUserId =
    userId || (typeof localStorage !== 'undefined' ? localStorage.getItem('jellyfin_user_id') : null);
  const resolvedServerUrl = serverUrl || (typeof localStorage !== 'undefined' ? getServerUrl() : '');

  if (
    (state.userId && resolvedUserId && state.userId !== resolvedUserId) ||
    (state.serverUrl && resolvedServerUrl && state.serverUrl !== resolvedServerUrl)
  ) {
    resetPreparationTracker();
  }

  const isFirstInit = !state.userId && !state.serverUrl && Boolean(resolvedUserId || resolvedServerUrl);
  if (resolvedUserId) state.userId = resolvedUserId;
  if (resolvedServerUrl) state.serverUrl = resolvedServerUrl;

  if (isFirstInit) {
    loadPersistedRecords(state.serverUrl, state.userId);
  }
}

function notifyStateListeners() {
  for (const listener of state.stateListeners) {
    try {
      listener();
    } catch (err) {
      console.error('Erro em listener de preparação:', err);
    }
  }
}

function notifyItemUpdates(updatedItems) {
  if (!Array.isArray(updatedItems) || updatedItems.length === 0) return;
  for (const listener of state.itemUpdateListeners) {
    try {
      listener(updatedItems);
    } catch (err) {
      console.error('Erro em listener de atualização de item:', err);
    }
  }
}

function notifyLibraryChanged(eventData) {
  for (const listener of state.libraryChangedListeners) {
    try {
      listener(eventData);
    } catch (err) {
      console.error('Erro em listener de LibraryChanged:', err);
    }
  }
}

function getOrCreateRecord(itemId, itemType, now = Date.now(), detectedViaLibraryEvent = false) {
  let rec = state.records.get(itemId);
  if (!rec) {
    const windowMs = itemType === 'Series' ? SERIES_PREP_WINDOW_MS : MOVIE_PREP_WINDOW_MS;
    rec = {
      itemId,
      firstTrackedAt: now,
      deadlineAt: now + windowMs,
      artworkDeadlineAt: now + MOVIE_PREP_WINDOW_MS,
      settled: false,
      timedOut: false,
      detectedViaLibraryEvent: Boolean(detectedViaLibraryEvent),
      confirmedZeroEpisodes: false,
      confirmedEpisodeCount: 0,
      refreshProgress: null,
      refreshProgressUpdatedAt: 0,
      queryError: false,
    };
    state.records.set(itemId, rec);
    persistRecords();
  } else if (detectedViaLibraryEvent && !rec.settled && !rec.detectedViaLibraryEvent) {
    rec.detectedViaLibraryEvent = true;
    persistRecords();
  }
  return rec;
}

function stopPollTimer() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
}

function scheduleNextPoll(delayMs = POLL_INTERVAL_MS) {
  stopPollTimer();
  if (state.pendingIds.size === 0) return;
  state.pollTimer = setTimeout(() => {
    state.pollTimer = null;
    pollPendingItems();
  }, delayMs);
}

/**
 * Executa uma consulta em lote para os IDs pendentes atuais.
 * Encerra automaticamente quando todos concluírem ou atingirem o limite de espera.
 */
export async function pollPendingItems(explicitIds = null) {
  ensureSessionScope();
  if (state.isPolling) return;

  const now = Date.now();
  let stateChanged = false;

  // 1. Verifica expiração de janelas antes de consultar a rede
  for (const id of Array.from(state.pendingIds)) {
    const rec = state.records.get(id);
    if (!rec) {
      state.pendingIds.delete(id);
      continue;
    }
    if (!hasActiveRefreshProgress(rec, now) && rec.deadlineAt && now >= rec.deadlineAt) {
      rec.settled = true;
      rec.timedOut = true;
      state.pendingIds.delete(id);
      stateChanged = true;
    }
  }

  if (stateChanged) {
    persistRecords();
    notifyStateListeners();
  }

  const targetIds = Array.isArray(explicitIds) && explicitIds.length > 0
    ? Array.from(new Set(explicitIds.filter(Boolean)))
    : Array.from(state.pendingIds);

  if (targetIds.length === 0 || !state.userId) {
    stopPollTimer();
    return;
  }

  state.isPolling = true;
  try {
    const fetchedAll = [];
    for (let i = 0; i < targetIds.length; i += MAX_BATCH_SIZE) {
      const batch = targetIds.slice(i, i + MAX_BATCH_SIZE);
      const items = await fetchItemsByIds(state.userId, batch);
      fetchedAll.push(...items);
    }

    state.consecutiveErrors = 0;
    const checkNow = Date.now();
    const updatedItems = [];

    for (const fresh of fetchedAll) {
      if (!fresh || !fresh.Id) continue;
      const prev = state.latestItems.get(fresh.Id);
      const prevPrimaryTag = prev?.ImageTags?.Primary || null;
      const nextPrimaryTag = fresh.ImageTags?.Primary || null;

      if (nextPrimaryTag && nextPrimaryTag !== prevPrimaryTag) {
        bumpImageCacheBuster(fresh.Id);
      }

      const merged = mergeItemUpdate(prev, fresh);
      state.latestItems.set(fresh.Id, merged);
      updatedItems.push(merged);

      const rec = state.records.get(fresh.Id);
      if (rec) {
        rec.queryError = false;
        if (fresh.Type === 'Series' && typeof fresh.RecursiveItemCount === 'number' && fresh.RecursiveItemCount > 0) {
          rec.confirmedZeroEpisodes = false;
          rec.confirmedEpisodeCount = fresh.RecursiveItemCount;
        }
        const evalResult = evaluateItemPreparation(merged, rec, checkNow);
        if (!evalResult.shouldPoll) {
          rec.settled = true;
          rec.timedOut = evalResult.isTimedOut;
          state.pendingIds.delete(fresh.Id);
        } else {
          state.pendingIds.add(fresh.Id);
        }
      }
    }

    persistRecords();
    if (updatedItems.length > 0) {
      notifyItemUpdates(updatedItems);
    }
    notifyStateListeners();
  } catch (err) {
    console.warn('Falha ao consultar itens em preparação no Jellyfin:', err);
    state.consecutiveErrors += 1;
    if (state.consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
      for (const id of targetIds) {
        const rec = state.records.get(id);
        if (rec) {
          rec.queryError = true;
        }
        state.pendingIds.delete(id);
      }
      stopPollTimer();
      notifyStateListeners();
    }
  } finally {
    state.isPolling = false;
    if (state.pendingIds.size > 0) {
      scheduleNextPoll(POLL_INTERVAL_MS);
    }
  }
}

/**
 * Registra uma lista de itens visíveis (Catálogo, Home, Busca, Detalhes) para acompanhamento.
 * Apenas itens elegíveis entram na fila de sondagem; janelas já encerradas nunca são reiniciadas.
 */
export function observeItems(items = [], now = Date.now()) {
  ensureSessionScope();
  if (!Array.isArray(items) || items.length === 0) return;

  let changed = false;

  for (const item of items) {
    if (!item || !item.Id || (item.Type !== 'Movie' && item.Type !== 'Series')) continue;

    const prev = state.latestItems.get(item.Id);
    const merged = mergeItemUpdate(prev, item);
    state.latestItems.set(item.Id, merged);

    let rec = state.records.get(item.Id) || null;
    const isCandidate = Boolean(rec || isRecentlyCreated(merged, now));
    if (!isCandidate) continue;

    if (!rec) {
      const preEval = evaluateItemPreparation(merged, null, now);
      if (!preEval.shouldPoll) continue;
      rec = getOrCreateRecord(item.Id, item.Type, now, false);
      changed = true;
    }

    if (merged.Type === 'Series' && typeof merged.RecursiveItemCount === 'number' && merged.RecursiveItemCount > 0) {
      rec.confirmedZeroEpisodes = false;
      rec.confirmedEpisodeCount = merged.RecursiveItemCount;
    }

    const evalResult = evaluateItemPreparation(merged, rec, now);
    if (evalResult.shouldPoll) {
      if (!state.pendingIds.has(item.Id)) {
        state.pendingIds.add(item.Id);
        changed = true;
      }
    } else if (state.pendingIds.has(item.Id) || (!rec.settled && !evalResult.isError)) {
      state.pendingIds.delete(item.Id);
      if (!evalResult.isError) {
        rec.settled = true;
        rec.timedOut = evalResult.isTimedOut;
      }
      changed = true;
    }
  }

  if (changed) {
    persistRecords();
    notifyStateListeners();
  }

  if (state.pendingIds.size > 0 && !state.pollTimer && !state.isPolling) {
    scheduleNextPoll(POLL_INTERVAL_MS);
  }
}

/**
 * Retorna o estado de preparação atual de um item.
 */
export function getItemPreparationState(item, now = Date.now()) {
  if (!item || !item.Id) {
    return evaluateItemPreparation(item, null, now);
  }
  const latest = state.latestItems.get(item.Id);
  const effectiveItem = latest ? mergeItemUpdate(item, latest) : item;
  const rec = state.records.get(item.Id) || null;
  return evaluateItemPreparation(effectiveItem, rec, now);
}

/**
 * Informa ao tracker a contagem confirmada de episódios de uma série aberta na tela de detalhes.
 */
export function reportSeriesEpisodesState(seriesItem, episodeCount, now = Date.now()) {
  if (!seriesItem || !seriesItem.Id || seriesItem.Type !== 'Series') return;
  ensureSessionScope();

  let rec = state.records.get(seriesItem.Id);
  const isNew = Boolean(rec?.detectedViaLibraryEvent || isRecentlyCreated(seriesItem, now));

  if (episodeCount === 0) {
    if (!isNew && !hasActiveRefreshProgress(rec, now)) return;
    rec = getOrCreateRecord(seriesItem.Id, 'Series', now, Boolean(rec?.detectedViaLibraryEvent));
    if (!rec.settled) {
      rec.confirmedZeroEpisodes = true;
      rec.confirmedEpisodeCount = 0;
      const evalResult = evaluateItemPreparation(seriesItem, rec, now);
      if (evalResult.shouldPoll) {
        state.pendingIds.add(seriesItem.Id);
        if (!state.pollTimer && !state.isPolling) {
          scheduleNextPoll(POLL_INTERVAL_MS);
        }
      }
      persistRecords();
      notifyStateListeners();
    }
    return;
  }

  if (episodeCount > 0 && rec) {
    rec.confirmedZeroEpisodes = false;
    rec.confirmedEpisodeCount = episodeCount;
    const merged = mergeItemUpdate(state.latestItems.get(seriesItem.Id), {
      ...seriesItem,
      RecursiveItemCount: Math.max(seriesItem.RecursiveItemCount || 0, episodeCount),
    });
    state.latestItems.set(seriesItem.Id, merged);

    const evalResult = evaluateItemPreparation(merged, rec, now);
    if (!evalResult.shouldPoll) {
      rec.settled = true;
      rec.timedOut = evalResult.isTimedOut;
      state.pendingIds.delete(seriesItem.Id);
    }
    persistRecords();
    notifyStateListeners();
  }
}

export function clearItemQueryError(itemId) {
  if (!itemId) return;
  const rec = state.records.get(itemId);
  if (rec && rec.queryError) {
    rec.queryError = false;
    state.consecutiveErrors = 0;
    notifyStateListeners();
  }
}

// ============================================================================
// PROCESSAMENTO DE EVENTOS WEBSOCKET DO JELLYFIN
// ============================================================================

export function handleJellyfinSocketMessage(rawMessage, now = Date.now()) {
  if (!rawMessage || typeof rawMessage !== 'object') return;
  const messageType = rawMessage.MessageType;
  const data = rawMessage.Data || {};

  if (messageType === 'RefreshProgress') {
    const itemId = data.ItemId || data.itemId;
    const rawProgress = data.Progress ?? data.progress;
    const progress = typeof rawProgress === 'number' ? rawProgress : parseFloat(rawProgress);

    if (!itemId || !Number.isFinite(progress)) return;

    const existingItem = state.latestItems.get(itemId);
    const rec = getOrCreateRecord(itemId, existingItem?.Type || 'Movie', now, false);
    rec.refreshProgress = progress;
    rec.refreshProgressUpdatedAt = now;
    rec.queryError = false;

    if (progress < 100) {
      rec.settled = false;
      rec.timedOut = false;
      state.pendingIds.add(itemId);
      if (!state.pollTimer && !state.isPolling) {
        scheduleNextPoll(POLL_INTERVAL_MS);
      }
      notifyStateListeners();
    } else {
      // Ao atingir 100%, consulta o item afetado para confirmar arte/episódios
      queueTargetedRefresh([itemId]);
    }
    return;
  }

  if (messageType === 'LibraryChanged') {
    const itemsAdded = Array.isArray(data.ItemsAdded) ? data.ItemsAdded.filter(Boolean) : [];
    const itemsUpdated = Array.isArray(data.ItemsUpdated) ? data.ItemsUpdated.filter(Boolean) : [];
    const itemsRemoved = Array.isArray(data.ItemsRemoved) ? data.ItemsRemoved.filter(Boolean) : [];

    for (const id of itemsAdded) {
      const existingRec = state.records.get(id);
      if (!existingRec) {
        const existingItem = state.latestItems.get(id);
        getOrCreateRecord(id, existingItem?.Type || 'Movie', now, true);
      }
    }

    const relevantToFetch = [];
    for (const id of [...itemsAdded, ...itemsUpdated]) {
      if (state.pendingIds.has(id) || state.latestItems.has(id) || state.records.has(id)) {
        relevantToFetch.push(id);
      }
    }

    if (relevantToFetch.length > 0) {
      queueTargetedRefresh(relevantToFetch);
    }

    if (itemsAdded.length > 0 || itemsUpdated.length > 0 || itemsRemoved.length > 0) {
      notifyLibraryChanged({ itemsAdded, itemsUpdated, itemsRemoved });
    }
  }
}

function queueTargetedRefresh(itemIds = []) {
  for (const id of itemIds) {
    if (id) state.queuedLibraryIds.add(id);
  }
  if (state.libraryDebounceTimer) {
    clearTimeout(state.libraryDebounceTimer);
  }
  state.libraryDebounceTimer = setTimeout(() => {
    state.libraryDebounceTimer = null;
    const ids = Array.from(state.queuedLibraryIds);
    state.queuedLibraryIds.clear();
    if (ids.length > 0) {
      pollPendingItems(ids);
    }
  }, 800);
}

function clearSocketTimers() {
  if (state.keepAliveTimer) {
    clearInterval(state.keepAliveTimer);
    state.keepAliveTimer = null;
  }
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
}

function connectSocket() {
  if (!state.monitorActive || typeof WebSocket === 'undefined') return;
  const socketUrl = buildJellyfinSocketUrl(state.serverUrl, state.token);
  if (!socketUrl) return;

  try {
    clearSocketTimers();
    if (state.socket) {
      const prevSocket = state.socket;
      state.socket = null;
      try {
        prevSocket.close();
      } catch {}
    }

    const ws = new WebSocket(socketUrl);
    state.socket = ws;

    ws.onopen = () => {
      if (state.socket !== ws) return;
      state.reconnectAttempts = 0;
    };

    ws.onmessage = (event) => {
      if (state.socket !== ws) return;
      try {
        const parsed = JSON.parse(event.data);
        if (parsed?.MessageType === 'ForceKeepAlive') {
          const intervalSec = Math.max(10, Number(parsed.Data) || 30);
          if (state.keepAliveTimer) clearInterval(state.keepAliveTimer);
          state.keepAliveTimer = setInterval(() => {
            if (state.socket === ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ MessageType: 'KeepAlive' }));
            }
          }, Math.floor((intervalSec * 1000) / 2));
          return;
        }
        if (parsed?.MessageType === 'KeepAlive') {
          // Resposta/ack do servidor Jellyfin ao KeepAlive periódico do cliente;
          // não reenviar imediatamente para evitar loop infinito de ping-pong.
          return;
        }
        handleJellyfinSocketMessage(parsed);
      } catch {
        // Ignora payloads não-JSON
      }
    };

    ws.onerror = () => {
      // Fechamento tratado em onclose
    };

    ws.onclose = () => {
      if (state.socket !== ws) return;
      state.socket = null;
      if (state.keepAliveTimer) {
        clearInterval(state.keepAliveTimer);
        state.keepAliveTimer = null;
      }
      if (state.monitorActive) {
        if (state.reconnectTimer) {
          clearTimeout(state.reconnectTimer);
          state.reconnectTimer = null;
        }
        const delay = Math.min(30000, 2000 * Math.pow(1.8, state.reconnectAttempts));
        state.reconnectAttempts += 1;
        state.reconnectTimer = setTimeout(connectSocket, delay);
      }
    };
  } catch (err) {
    console.warn('WebSocket do Jellyfin indisponível; usando apenas sondagem limitada:', err);
  }
}

export function startPreparationMonitor({ userId, serverUrl, token } = {}) {
  ensureSessionScope(userId, serverUrl);
  state.token = token || (typeof localStorage !== 'undefined' ? localStorage.getItem('jellyfin_token') : null);
  if (state.monitorActive) return;
  state.monitorActive = true;
  connectSocket();
}

export function stopPreparationMonitor() {
  state.monitorActive = false;
  clearSocketTimers();
  stopPollTimer();
  if (state.libraryDebounceTimer) {
    clearTimeout(state.libraryDebounceTimer);
    state.libraryDebounceTimer = null;
  }
  if (state.socket) {
    try {
      state.socket.close();
    } catch {}
    state.socket = null;
  }
}

export function resetPreparationTracker() {
  stopPreparationMonitor();
  state.records.clear();
  state.latestItems.clear();
  state.pendingIds.clear();
  state.queuedLibraryIds.clear();
  state.consecutiveErrors = 0;
  state.isPolling = false;
  state.userId = null;
  state.serverUrl = null;
  state.token = null;
  notifyStateListeners();
}

// ============================================================================
// ASSINATURAS REATIVAS
// ============================================================================

export function subscribePreparationState(listener) {
  state.stateListeners.add(listener);
  return () => state.stateListeners.delete(listener);
}

export function subscribeItemUpdates(listener) {
  state.itemUpdateListeners.add(listener);
  return () => state.itemUpdateListeners.delete(listener);
}

export function subscribeLibraryChanged(listener) {
  state.libraryChangedListeners.add(listener);
  return () => state.libraryChangedListeners.delete(listener);
}

export function getPendingPreparationIds() {
  return Array.from(state.pendingIds);
}
