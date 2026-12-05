// src/api/homeRows.js
import { fetchWithAuth, getServerUrl, IMAGE_FIELDS, PREPARATION_FIELDS } from './jellyfin.js';
import { getCachedOmdbCriticScores, normalizeImdbId } from './omdb.js';

const HOME_MOVIE_FIELDS = `PrimaryImageAspectRatio,Overview,BackdropImageTags,RunTimeTicks,ProductionYear,Genres,OfficialRating,UserData,${PREPARATION_FIELDS},${IMAGE_FIELDS}`;
const ACCLAIMED_SCAN_FIELDS = 'ProviderIds,CriticRating,Genres,ProductionYear,RunTimeTicks,UserData';

const MAX_ROW_ITEMS = 16;
const MAX_MOVIE_NIGHT_ITEMS = 6;
const MAX_ROTATING_GENRE_ROWS = 4;
const MIN_ACCLAIMED_SCORE = 75;
const MIN_FRESH_SCORE = 60;
const MIN_ACCLAIMED_POOL_FOR_STRICT = 4;
const GENRE_ROTATION_KEY_PREFIX = 'lypeflix_home_genre_rot_v1_';
const GENRE_MOVIE_ROTATION_KEY_PREFIX = 'lypeflix_home_genre_movies_rot_v1_';
const ACCLAIMED_ROTATION_KEY_PREFIX = 'lypeflix_home_acclaimed_rot_v1_';
const MOVIE_NIGHT_ROTATION_KEY_PREFIX = 'lypeflix_home_movie_night_rot_v1_';
const REDISCOVER_ROTATION_KEY_PREFIX = 'lypeflix_home_rediscover_rot_v1_';
const HOME_EXPOSURE_KEY_PREFIX = 'lypeflix_home_exposure_v1_';
const GENRE_CATALOG_PAGE_SIZE = 500;
const MAX_GENRE_CATALOG_PAGES = 50;
const DETAIL_BATCH_SIZE = 64;
const EXCLUDED_HOME_ROTATING_GENRES = new Set(['cinema tv', 'documentario']);

function normalizeGenreKey(genreName) {
  return typeof genreName === 'string' ? genreName.trim().toLowerCase() : '';
}

function isExcludedHomeGenre(genreName) {
  const key = normalizeGenreKey(genreName)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return EXCLUDED_HOME_ROTATING_GENRES.has(key);
}

function shuffleArray(array, randomFn = Math.random) {
  const copy = [...array];
  const safeRandom = typeof randomFn === 'function' ? randomFn : Math.random;
  for (let i = copy.length - 1; i > 0; i--) {
    const r = Math.max(0, Math.min(0.999999999999, Number(safeRandom()) || 0));
    const j = Math.floor(r * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function getGenreRotationStorageKey(userId, serverUrl) {
  const srv = encodeURIComponent(serverUrl || getServerUrl() || 'default');
  const usr = encodeURIComponent(userId || 'anon');
  return `${GENRE_ROTATION_KEY_PREFIX}${srv}_${usr}`;
}

function getGenreMovieRotationStorageKey(userId, serverUrl) {
  const srv = encodeURIComponent(serverUrl || getServerUrl() || 'default');
  const usr = encodeURIComponent(userId || 'anon');
  return `${GENRE_MOVIE_ROTATION_KEY_PREFIX}${srv}_${usr}`;
}

function readGenreRotationState(userId, serverUrl) {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(getGenreRotationStorageKey(userId, serverUrl));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveGenreRotationState(userId, serverUrl, state) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(getGenreRotationStorageKey(userId, serverUrl), JSON.stringify(state));
  } catch {
    // Ignora falhas de storage
  }
}

function readGenreMovieRotationState(userId, serverUrl) {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(getGenreMovieRotationStorageKey(userId, serverUrl));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveGenreMovieRotationState(userId, serverUrl, state) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(getGenreMovieRotationStorageKey(userId, serverUrl), JSON.stringify(state));
  } catch {
    // Ignora falhas de storage
  }
}

function getAcclaimedRotationStorageKey(userId, serverUrl) {
  const srv = encodeURIComponent(serverUrl || getServerUrl() || 'default');
  const usr = encodeURIComponent(userId || 'anon');
  return `${ACCLAIMED_ROTATION_KEY_PREFIX}${srv}_${usr}`;
}

function readAcclaimedRotationState(userId, serverUrl) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(getAcclaimedRotationStorageKey(userId, serverUrl));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function saveAcclaimedRotationState(userId, serverUrl, state) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(getAcclaimedRotationStorageKey(userId, serverUrl), JSON.stringify(state));
  } catch {
    // Ignora falhas de storage
  }
}

function buildScopedStorageKey(prefix, userId, serverUrl) {
  const srv = encodeURIComponent(serverUrl || getServerUrl() || 'default');
  const usr = encodeURIComponent(userId || 'anon');
  return `${prefix}${srv}_${usr}`;
}

function readJsonStorage(key, fallback = null) {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function saveJsonStorage(key, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignora falhas de storage
  }
}

function collectPartialSeenMovieIds(userId, serverUrl) {
  const seenSet = new Set();

  const genreStates = readGenreMovieRotationState(userId, serverUrl);
  for (const state of Object.values(genreStates || {})) {
    if (Array.isArray(state?.seen)) {
      for (const id of state.seen) {
        if (typeof id === 'string' && id) seenSet.add(id);
      }
    }
  }

  const acclaimedState = readAcclaimedRotationState(userId, serverUrl);
  if (Array.isArray(acclaimedState?.seen)) {
    for (const id of acclaimedState.seen) {
      if (typeof id === 'string' && id) seenSet.add(id);
    }
  }

  const movieNightState = readJsonStorage(
    buildScopedStorageKey(MOVIE_NIGHT_ROTATION_KEY_PREFIX, userId, serverUrl),
    null
  );
  if (Array.isArray(movieNightState?.seen)) {
    for (const id of movieNightState.seen) {
      if (typeof id === 'string' && id) seenSet.add(id);
    }
  }

  return seenSet;
}

/**
 * Extrai a nota de críticos de um filme (0..100).
 * Prioriza o Tomatometer (rt_score) do cache local da OMDb e usa o CriticRating do Jellyfin
 * como fonte complementar de críticos. Nunca usa nota do IMDb ou CommunityRating (público).
 */
export function extractCriticScore(item, omdbCriticScoresMap = new Map()) {
  if (!item || item.Type !== 'Movie') return null;

  const rawImdb = item.ProviderIds?.Imdb || item.ProviderIds?.imdb || null;
  const imdbId = normalizeImdbId(rawImdb);
  if (imdbId && omdbCriticScoresMap instanceof Map && omdbCriticScoresMap.has(imdbId)) {
    const rtScore = Number(omdbCriticScoresMap.get(imdbId));
    if (Number.isFinite(rtScore) && rtScore >= 0 && rtScore <= 100) {
      return rtScore;
    }
  }

  if (typeof item.CriticRating === 'number' && Number.isFinite(item.CriticRating) && item.CriticRating > 0) {
    return Math.min(100, Math.max(0, item.CriticRating));
  }

  return null;
}

function getEligibleCriticallyAcclaimedPool(
  candidates = [],
  omdbCriticScoresMap = new Map(),
  {
    minAcclaimedScore = MIN_ACCLAIMED_SCORE,
    minFreshScore = MIN_FRESH_SCORE,
  } = {}
) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];

  const seenIds = new Set();
  const scored = [];

  for (const item of candidates) {
    if (!item || !item.Id || item.Type !== 'Movie' || item.IsFolder) continue;
    if (seenIds.has(item.Id)) continue;

    const criticScore = extractCriticScore(item, omdbCriticScoresMap);
    if (criticScore === null || criticScore < minFreshScore) continue;

    seenIds.add(item.Id);
    scored.push({ item, criticScore });
  }

  if (scored.length === 0) return [];

  const acclaimed = scored.filter((entry) => entry.criticScore >= minAcclaimedScore);
  return acclaimed.length >= MIN_ACCLAIMED_POOL_FOR_STRICT ? acclaimed : scored;
}

/**
 * Seleciona e ordena filmes elegíveis para "Filmes aclamados pela crítica" pela nota de críticos.
 */
export function selectCriticallyAcclaimedMovies(
  candidates = [],
  omdbCriticScoresMap = new Map(),
  {
    maxItems = MAX_ROW_ITEMS,
    minAcclaimedScore = MIN_ACCLAIMED_SCORE,
    minFreshScore = MIN_FRESH_SCORE,
  } = {}
) {
  const pool = getEligibleCriticallyAcclaimedPool(candidates, omdbCriticScoresMap, {
    minAcclaimedScore,
    minFreshScore,
  });
  if (pool.length === 0) return [];

  const sorted = [...pool].sort((a, b) => {
    if (b.criticScore !== a.criticScore) return b.criticScore - a.criticScore;
    const yearDiff = (b.item.ProductionYear || 0) - (a.item.ProductionYear || 0);
    if (yearDiff !== 0) return yearDiff;
    return String(a.item.Name || '').localeCompare(String(b.item.Name || ''), 'pt-BR', {
      sensitivity: 'base',
    });
  });

  return sorted.slice(0, maxItems).map((entry) => entry.item);
}

/**
 * Seleciona até `maxItems` filmes elegíveis para "Filmes aclamados pela crítica"
 * usando rotação sem reposição em ciclo próprio persistido por servidor e perfil.
 */
export function selectNextCriticallyAcclaimedMovies(
  candidates = [],
  omdbCriticScoresMap = new Map(),
  savedState = null,
  {
    maxItems = MAX_ROW_ITEMS,
    minAcclaimedScore = MIN_ACCLAIMED_SCORE,
    minFreshScore = MIN_FRESH_SCORE,
    randomFn = Math.random,
  } = {}
) {
  const pool = getEligibleCriticallyAcclaimedPool(candidates, omdbCriticScoresMap, {
    minAcclaimedScore,
    minFreshScore,
  });
  if (pool.length === 0) {
    return { items: [], nextState: { queue: [], seen: [] }, eligibleCount: 0 };
  }

  const byId = new Map(pool.map((entry) => [entry.item.Id, entry.item]));
  const eligibleIds = pool.map((entry) => entry.item.Id);
  const { selectedIds, nextState } = selectNextGenreMovies(eligibleIds, savedState, {
    maxItems,
    randomFn,
  });

  const items = selectedIds.map((id) => byId.get(id)).filter(Boolean);
  return { items, nextState, eligibleCount: eligibleIds.length };
}

/**
 * Varre todas as páginas de filmes acessíveis ao usuário com apenas os campos
 * necessários para avaliar elegibilidade de "Filmes aclamados pela crítica".
 */
export async function fetchAllMoviesForAcclaimedScan(
  userId,
  ts = Date.now(),
  { fetchFn = fetchWithAuth, pageSize = GENRE_CATALOG_PAGE_SIZE } = {}
) {
  if (!userId) return [];

  const safePageSize = Math.max(1, Math.min(2000, Number(pageSize) || GENRE_CATALOG_PAGE_SIZE));
  const seenIds = new Set();
  const allMovies = [];
  let startIndex = 0;

  try {
    for (let page = 0; page < MAX_GENRE_CATALOG_PAGES; page++) {
      const endpoint = `/Users/${userId}/Items?Recursive=true&IncludeItemTypes=Movie&Filters=IsNotFolder&SortBy=SortName&SortOrder=Ascending&StartIndex=${startIndex}&Limit=${safePageSize}&Fields=${ACCLAIMED_SCAN_FIELDS}&EnableImages=false&_t=${ts}`;
      const data = await fetchFn(endpoint);
      const pageItems = Array.isArray(data?.Items) ? data.Items : [];

      for (let i = 0; i < pageItems.length; i++) {
        const item = pageItems[i];
        if (!item || !item.Id || item.Type !== 'Movie' || item.IsFolder) continue;
        if (seenIds.has(item.Id)) continue;
        seenIds.add(item.Id);
        allMovies.push(item);
      }

      if (pageItems.length === 0) break;

      const totalCount =
        typeof data?.TotalRecordCount === 'number' && Number.isFinite(data.TotalRecordCount)
          ? data.TotalRecordCount
          : null;

      startIndex += pageItems.length;

      if (totalCount !== null) {
        if (startIndex >= totalCount) break;
      } else if (pageItems.length < safePageSize) {
        break;
      }
    }
  } catch (err) {
    console.error('Erro ao buscar filmes para Aclamados pela Crítica:', err);
    return [];
  }

  return allMovies;
}

/**
 * Carrega "Filmes aclamados pela crítica" reaproveitando o cache local da OMDb
 * e o campo CriticRating do Jellyfin (sem consultar a OMDb em massa), com rotação
 * sem reposição sobre todo o catálogo elegível e ciclo próprio por servidor e perfil.
 */
export async function loadCriticallyAcclaimedMovies(
  userId,
  ts = Date.now(),
  {
    serverUrl = null,
    maxItems = MAX_ROW_ITEMS,
    fetchFn = fetchWithAuth,
    pageSize = GENRE_CATALOG_PAGE_SIZE,
    omdbScores = null,
    randomFn = Math.random,
  } = {}
) {
  const resolvedServerUrl = serverUrl || getServerUrl();
  const [resolvedOmdbScores, rawMovies] = await Promise.all([
    omdbScores instanceof Map ? Promise.resolve(omdbScores) : getCachedOmdbCriticScores(),
    fetchAllMoviesForAcclaimedScan(userId, ts, { fetchFn, pageSize }),
  ]);

  const savedState = readAcclaimedRotationState(userId, resolvedServerUrl);
  const { items: selectedItems, nextState, eligibleCount } = selectNextCriticallyAcclaimedMovies(
    rawMovies,
    resolvedOmdbScores,
    savedState,
    { maxItems, randomFn }
  );

  if (selectedItems.length === 0) {
    return { items: [], fallbackMovies: rawMovies, eligibleCount: 0 };
  }

  const selectedIds = selectedItems.map((item) => item.Id);
  const hydratedById = await fetchHomeMoviesByIds(userId, selectedIds, ts, { fetchFn });
  const items = selectedIds
    .map((id) => hydratedById.get(id) || selectedItems.find((item) => item.Id === id))
    .filter(Boolean);

  saveAcclaimedRotationState(userId, resolvedServerUrl, nextState);

  return { items, fallbackMovies: rawMovies, eligibleCount };
}

function normalizeUniqueGenres(genres = []) {
  const seen = new Set();
  const result = [];
  for (const raw of genres) {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(name);
  }
  return result;
}

/**
 * Seleciona até `maxRows` gêneros distintos usando um ciclo embaralhado persistido.
 * - Nunca repete gênero na mesma abertura.
 * - Percorre todos os gêneros elegíveis em ordem embaralhada antes de iniciar novo ciclo.
 * - Evita repetir o mesmo gênero na primeira posição em duas aberturas seguidas quando há alternativas.
 * - Quando há <= maxRows gêneros, exibe todos (cada um uma vez) variando a ordem.
 */
export function selectNextGenreBatch(
  eligibleGenres = [],
  savedState = {},
  maxRows = MAX_ROTATING_GENRE_ROWS
) {
  const uniqueGenres = normalizeUniqueGenres(eligibleGenres).filter((g) => !isExcludedHomeGenre(g));
  const total = uniqueGenres.length;
  const lastFirstGenre = typeof savedState?.lastFirstGenre === 'string' ? savedState.lastFirstGenre : null;
  const lastSelected = Array.isArray(savedState?.lastSelected) ? savedState.lastSelected : [];

  if (total === 0) {
    return {
      selected: [],
      nextState: { remaining: [], lastFirstGenre: null, lastSelected: [] },
    };
  }

  if (total === 1) {
    return {
      selected: [uniqueGenres[0]],
      nextState: {
        remaining: [],
        lastFirstGenre: uniqueGenres[0],
        lastSelected: [uniqueGenres[0]],
      },
    };
  }

  const ensureDifferentFirst = (arr) => {
    if (arr.length <= 1 || !lastFirstGenre || arr[0] !== lastFirstGenre) return arr;
    const copy = [...arr];
    const swapIdx = 1 + Math.floor(Math.random() * (copy.length - 1));
    [copy[0], copy[swapIdx]] = [copy[swapIdx], copy[0]];
    return copy;
  };

  if (total <= maxRows) {
    let selected = ensureDifferentFirst(shuffleArray(uniqueGenres));
    const sameFullOrder =
      selected.length === lastSelected.length &&
      selected.every((g, idx) => g === lastSelected[idx]);

    if (sameFullOrder && selected.length > 1) {
      selected = [...selected.slice(1), selected[0]];
    }

    return {
      selected,
      nextState: {
        remaining: [],
        lastFirstGenre: selected[0],
        lastSelected: selected,
      },
    };
  }

  const validByLower = new Map(uniqueGenres.map((g) => [g.toLowerCase(), g]));
  const rawRemaining = Array.isArray(savedState?.remaining) ? savedState.remaining : [];
  const seenRemaining = new Set();
  let remaining = [];

  for (const g of rawRemaining) {
    if (typeof g !== 'string') continue;
    const canonical = validByLower.get(g.trim().toLowerCase());
    if (!canonical || seenRemaining.has(canonical)) continue;
    seenRemaining.add(canonical);
    remaining.push(canonical);
  }

  if (remaining.length === 0) {
    remaining = shuffleArray(uniqueGenres);
  }

  let batch = [];
  let nextRemaining = [];

  if (remaining.length >= maxRows) {
    batch = remaining.slice(0, maxRows);
    nextRemaining = remaining.slice(maxRows);
  } else {
    const fromCurrentCycle = [...remaining];
    const currentSet = new Set(fromCurrentCycle);
    const newCyclePool = shuffleArray(uniqueGenres.filter((g) => !currentSet.has(g)));
    const needed = maxRows - fromCurrentCycle.length;
    const fromNewCycle = newCyclePool.slice(0, needed);

    batch = [...fromCurrentCycle, ...fromNewCycle];
    nextRemaining = shuffleArray([...newCyclePool.slice(needed), ...fromCurrentCycle]);
  }

  batch = ensureDifferentFirst(batch);

  return {
    selected: batch,
    nextState: {
      remaining: nextRemaining,
      lastFirstGenre: batch[0],
      lastSelected: batch,
    },
  };
}

/**
 * Seleciona até `maxItems` IDs de filmes para um gênero usando uma fila embaralhada
 * persistida por gênero, servidor e perfil.
 * - Percorre todo o catálogo elegível antes de iniciar novo ciclo.
 * - Completa com o próximo ciclo caso o atual termine no meio da fileira, sem repetir na mesma fileira.
 * - Prioriza filmes que ainda não apareceram em `usedIds` na mesma Home, mantendo os adiados na fila.
 * - Sincroniza adições e remoções na biblioteca preservando o progresso do ciclo.
 */
export function selectNextGenreMovies(
  eligibleIds = [],
  savedGenreState = null,
  { maxItems = MAX_ROW_ITEMS, usedIds = new Set(), randomFn = Math.random } = {}
) {
  const eligibleSet = new Set();
  const uniqueEligibleIds = [];
  if (Array.isArray(eligibleIds)) {
    for (const rawId of eligibleIds) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id || eligibleSet.has(id)) continue;
      eligibleSet.add(id);
      uniqueEligibleIds.push(id);
    }
  }

  if (uniqueEligibleIds.length === 0) {
    return {
      selectedIds: [],
      nextState: { queue: [], seen: [] },
    };
  }

  const cleanQueue = [];
  const cleanQueueSet = new Set();
  if (Array.isArray(savedGenreState?.queue)) {
    for (const rawId of savedGenreState.queue) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id || !eligibleSet.has(id) || cleanQueueSet.has(id)) continue;
      cleanQueueSet.add(id);
      cleanQueue.push(id);
    }
  }

  const cleanSeen = [];
  const cleanSeenSet = new Set();
  if (Array.isArray(savedGenreState?.seen)) {
    for (const rawId of savedGenreState.seen) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id || !eligibleSet.has(id) || cleanQueueSet.has(id) || cleanSeenSet.has(id)) continue;
      cleanSeenSet.add(id);
      cleanSeen.push(id);
    }
  }

  const newIds = uniqueEligibleIds.filter((id) => !cleanQueueSet.has(id) && !cleanSeenSet.has(id));
  let queue;
  let seen;

  if (cleanQueue.length === 0 && cleanSeen.length === 0) {
    queue = shuffleArray(uniqueEligibleIds, randomFn);
    seen = [];
  } else {
    seen = [...cleanSeen];
    queue = [...cleanQueue, ...shuffleArray(newIds, randomFn)];
  }

  const targetCount = Math.min(Math.max(0, Number(maxItems) || 0), uniqueEligibleIds.length);
  if (targetCount === 0) {
    return {
      selectedIds: [],
      nextState: { queue, seen },
    };
  }

  const usedSet = usedIds instanceof Set ? usedIds : new Set(Array.isArray(usedIds) ? usedIds : []);
  const selectedIds = [];
  const selectedSet = new Set();
  const pass1Picked = [];
  const deferred = [];
  const remainingQueue = [];

  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (selectedIds.length >= targetCount) {
      remainingQueue.push(id);
      continue;
    }
    if (selectedSet.has(id)) continue;
    if (usedSet.has(id)) {
      deferred.push(id);
      continue;
    }
    selectedIds.push(id);
    selectedSet.add(id);
    pass1Picked.push(id);
    seen.push(id);
  }

  queue = [...deferred, ...remainingQueue];

  // Se o ciclo atual terminou no meio da fileira, inicia o próximo ciclo para completar
  if (selectedIds.length < targetCount && remainingQueue.length === 0) {
    const deferredSet = new Set(deferred);
    const newCyclePool = shuffleArray(
      uniqueEligibleIds.filter((id) => !selectedSet.has(id) && !deferredSet.has(id)),
      randomFn
    );
    const newCyclePicked = [];
    const newCycleDeferred = [];
    const newCycleRemaining = [];

    for (let i = 0; i < newCyclePool.length; i++) {
      const id = newCyclePool[i];
      if (selectedIds.length >= targetCount) {
        newCycleRemaining.push(id);
        continue;
      }
      if (selectedSet.has(id)) continue;
      if (usedSet.has(id)) {
        newCycleDeferred.push(id);
        continue;
      }
      selectedIds.push(id);
      selectedSet.add(id);
      newCyclePicked.push(id);
    }

    seen = [...newCyclePicked];
    queue = [
      ...deferred,
      ...newCycleDeferred,
      ...newCycleRemaining,
      ...shuffleArray(pass1Picked, randomFn),
    ];
  }

  // Fallback caso não haja candidatos fora de `usedIds` suficientes para preencher a fileira
  if (selectedIds.length < targetCount && queue.length > 0) {
    const stillNeeded = targetCount - selectedIds.length;
    let fallbackPicked = 0;
    const nextQueue = [];

    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      if (fallbackPicked < stillNeeded && !selectedSet.has(id)) {
        selectedIds.push(id);
        selectedSet.add(id);
        seen.push(id);
        fallbackPicked += 1;
      } else {
        nextQueue.push(id);
      }
    }

    queue = nextQueue;
  }

  return {
    selectedIds,
    nextState: { queue, seen },
  };
}

/**
 * Busca todos os IDs de filmes elegíveis de um gênero percorrendo todas as páginas no Jellyfin.
 */
export async function fetchEligibleMovieIdsForGenre(
  userId,
  genreName,
  ts = Date.now(),
  { fetchFn = fetchWithAuth, pageSize = GENRE_CATALOG_PAGE_SIZE } = {}
) {
  if (!userId || !genreName) return [];

  const encodedGenre = encodeURIComponent(genreName);
  const safePageSize = Math.max(1, Math.min(2000, Number(pageSize) || GENRE_CATALOG_PAGE_SIZE));
  const seenIds = new Set();
  const eligibleIds = [];
  let startIndex = 0;

  try {
    for (let page = 0; page < MAX_GENRE_CATALOG_PAGES; page++) {
      const endpoint = `/Users/${userId}/Items?Recursive=true&IncludeItemTypes=Movie&Filters=IsNotFolder&Genres=${encodedGenre}&SortBy=SortName&SortOrder=Ascending&StartIndex=${startIndex}&Limit=${safePageSize}&EnableImages=false&EnableUserData=false&_t=${ts}`;
      const data = await fetchFn(endpoint);
      const pageItems = Array.isArray(data?.Items) ? data.Items : [];

      for (let i = 0; i < pageItems.length; i++) {
        const item = pageItems[i];
        if (!item || !item.Id || item.Type !== 'Movie' || item.IsFolder) continue;
        if (seenIds.has(item.Id)) continue;
        seenIds.add(item.Id);
        eligibleIds.push(item.Id);
      }

      if (pageItems.length === 0) break;

      const totalCount =
        typeof data?.TotalRecordCount === 'number' && Number.isFinite(data.TotalRecordCount)
          ? data.TotalRecordCount
          : null;

      startIndex += pageItems.length;

      if (totalCount !== null) {
        if (startIndex >= totalCount) break;
      } else if (pageItems.length < safePageSize) {
        break;
      }
    }
  } catch (err) {
    console.error(`Erro ao buscar catálogo de IDs do gênero "${genreName}":`, err);
    return [];
  }

  return eligibleIds;
}

/**
 * Busca os metadados necessários para a Home apenas dos IDs selecionados em lote.
 */
export async function fetchHomeMoviesByIds(
  userId,
  itemIds = [],
  ts = Date.now(),
  { fetchFn = fetchWithAuth } = {}
) {
  const movieById = new Map();
  const uniqueIds = Array.from(new Set((itemIds || []).filter((id) => typeof id === 'string' && id.trim())));
  if (!userId || uniqueIds.length === 0) return movieById;

  for (let i = 0; i < uniqueIds.length; i += DETAIL_BATCH_SIZE) {
    const chunk = uniqueIds.slice(i, i + DETAIL_BATCH_SIZE);
    const endpoint = `/Users/${userId}/Items?Ids=${encodeURIComponent(chunk.join(','))}&Fields=${HOME_MOVIE_FIELDS}&_t=${ts}`;
    try {
      const data = await fetchFn(endpoint);
      const items = Array.isArray(data?.Items) ? data.Items : [];
      for (let j = 0; j < items.length; j++) {
        const item = items[j];
        if (!item || !item.Id || item.Type !== 'Movie' || item.IsFolder) continue;
        movieById.set(item.Id, item);
      }
    } catch (err) {
      console.error('Erro ao buscar detalhes em lote de filmes da Home:', err);
    }
  }

  return movieById;
}

function buildMovieCatalogIndex(cachedMovies) {
  if (!Array.isArray(cachedMovies) || cachedMovies.length === 0) return null;

  let hasGenreMetadata = false;
  const movieById = new Map();
  const idsByGenreKey = new Map();

  for (let i = 0; i < cachedMovies.length; i++) {
    const item = cachedMovies[i];
    if (!item || !item.Id || item.Type !== 'Movie' || item.IsFolder) continue;
    if (!movieById.has(item.Id)) {
      movieById.set(item.Id, item);
    }
    if (!Array.isArray(item.Genres)) continue;
    hasGenreMetadata = true;

    const itemGenreKeys = new Set();
    for (let j = 0; j < item.Genres.length; j++) {
      const genreKey = normalizeGenreKey(item.Genres[j]);
      if (!genreKey || itemGenreKeys.has(genreKey)) continue;
      itemGenreKeys.add(genreKey);
      let list = idsByGenreKey.get(genreKey);
      if (!list) {
        list = [];
        idsByGenreKey.set(genreKey, list);
      }
      list.push(item.Id);
    }
  }

  if (!hasGenreMetadata || movieById.size === 0) return null;
  return { movieById, idsByGenreKey };
}

/**
 * Carrega até 4 fileiras rotativas exclusivamente de filmes por gênero,
 * usando os nomes reais de gênero da biblioteca do Jellyfin e persistindo
 * a posição do ciclo de gêneros e da fila de filmes por servidor e perfil.
 */
export async function loadRotatingGenreRows(
  userId,
  serverUrl = null,
  ts = Date.now(),
  {
    maxRows = MAX_ROTATING_GENRE_ROWS,
    maxItems = MAX_ROW_ITEMS,
    fallbackMovies = [],
    cachedMovies = null,
    initialUsedIds = [],
    fetchFn = fetchWithAuth,
    pageSize = GENRE_CATALOG_PAGE_SIZE,
    randomFn = Math.random,
  } = {}
) {
  const resolvedServerUrl = serverUrl || getServerUrl();
  const catalogIndex = buildMovieCatalogIndex(cachedMovies);

  let availableGenres = [];
  try {
    const genresData = await fetchFn(
      `/Genres?UserId=${userId}&IncludeItemTypes=Movie&Recursive=true&SortBy=SortName&SortOrder=Ascending&_t=${ts}`
    );
    if (Array.isArray(genresData?.Items)) {
      availableGenres = normalizeUniqueGenres(genresData.Items.map((g) => g?.Name)).filter(
        (g) => !isExcludedHomeGenre(g)
      );
    }
  } catch (err) {
    console.error('Erro ao buscar gêneros de filmes do Jellyfin:', err);
  }

  // Fallback seguro caso /Genres falhe: extrai gêneros reais do cache ou dos filmes já carregados
  if (availableGenres.length === 0) {
    const genreSource = catalogIndex ? Array.from(catalogIndex.movieById.values()) : fallbackMovies;
    if (Array.isArray(genreSource) && genreSource.length > 0) {
      const extracted = [];
      for (const movie of genreSource) {
        if (movie?.Type === 'Movie' && !movie?.IsFolder && Array.isArray(movie.Genres)) {
          extracted.push(...movie.Genres);
        }
      }
      availableGenres = normalizeUniqueGenres(extracted).filter((g) => !isExcludedHomeGenre(g));
    }
  }

  if (availableGenres.length === 0) {
    return [];
  }

  const savedState = readGenreRotationState(userId, resolvedServerUrl);
  const { selected, nextState } = selectNextGenreBatch(availableGenres, savedState, maxRows);
  const savedMovieStates = readGenreMovieRotationState(userId, resolvedServerUrl);

  const getEligibleIdsForGenre = async (genreName) => {
    if (catalogIndex) {
      return catalogIndex.idsByGenreKey.get(normalizeGenreKey(genreName)) || [];
    }
    return fetchEligibleMovieIdsForGenre(userId, genreName, ts, { fetchFn, pageSize });
  };

  const initialEligibleList = await Promise.all(
    selected.map(async (genre) => ({
      genre,
      eligibleIds: await getEligibleIdsForGenre(genre),
    }))
  );

  const usedInHome = new Set(Array.isArray(initialUsedIds) ? initialUsedIds.filter(Boolean) : []);
  const pendingMovieStates = {};
  const plannedRows = [];

  const planRowForGenre = (genre, eligibleIds) => {
    if (!Array.isArray(eligibleIds) || eligibleIds.length === 0) return null;
    const genreKey = normalizeGenreKey(genre);
    const { selectedIds, nextState: nextMovieState } = selectNextGenreMovies(
      eligibleIds,
      savedMovieStates[genreKey] || null,
      { maxItems, usedIds: usedInHome, randomFn }
    );
    if (selectedIds.length === 0) return null;
    for (const id of selectedIds) {
      usedInHome.add(id);
    }
    pendingMovieStates[genreKey] = nextMovieState;
    return { genre, genreKey, selectedIds };
  };

  for (const entry of initialEligibleList) {
    const planned = planRowForGenre(entry.genre, entry.eligibleIds);
    if (planned) {
      plannedRows.push(planned);
    }
  }

  const triedSet = new Set(selected);
  let remainingQueue = Array.isArray(nextState.remaining) ? [...nextState.remaining] : [];

  // Se algum gênero retornado pelo Jellyfin não tinha filmes elegíveis, tenta substitutos disponíveis
  if (plannedRows.length < maxRows && triedSet.size < availableGenres.length) {
    const fallbackCandidates = [
      ...remainingQueue.filter((g) => !triedSet.has(g)),
      ...shuffleArray(
        availableGenres.filter((g) => !triedSet.has(g) && !remainingQueue.includes(g)),
        randomFn
      ),
    ];

    for (const candidateGenre of fallbackCandidates) {
      if (plannedRows.length >= maxRows) break;
      triedSet.add(candidateGenre);
      remainingQueue = remainingQueue.filter((g) => g !== candidateGenre);

      const eligibleIds = await getEligibleIdsForGenre(candidateGenre);
      const planned = planRowForGenre(candidateGenre, eligibleIds);
      if (planned) {
        plannedRows.push(planned);
      }
    }
  }

  if (plannedRows.length === 0) {
    return [];
  }

  const allSelectedIds = plannedRows.flatMap((r) => r.selectedIds);
  const movieById = catalogIndex
    ? catalogIndex.movieById
    : await fetchHomeMoviesByIds(userId, allSelectedIds, ts, { fetchFn });

  const validRows = [];
  const nextMovieStatesToSave = { ...savedMovieStates };

  for (const row of plannedRows) {
    const items = row.selectedIds.map((id) => movieById.get(id)).filter(Boolean);
    if (items.length > 0) {
      validRows.push({ genre: row.genre, items });
      nextMovieStatesToSave[row.genreKey] = pendingMovieStates[row.genreKey];
    }
  }

  if (validRows.length > 0) {
    const finalGenres = validRows.map((r) => r.genre);
    saveGenreRotationState(userId, resolvedServerUrl, {
      remaining: remainingQueue.filter((g) => !finalGenres.includes(g)),
      lastFirstGenre: finalGenres[0],
      lastSelected: finalGenres,
    });
    saveGenreMovieRotationState(userId, resolvedServerUrl, nextMovieStatesToSave);
  }

  return validRows;
}

function syncRotationCycle(allIds, savedState, randomFn = Math.random) {
  const eligibleSet = new Set(allIds);
  const cleanQueue = [];
  const cleanQueueSet = new Set();

  if (Array.isArray(savedState?.queue)) {
    for (const rawId of savedState.queue) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id || !eligibleSet.has(id) || cleanQueueSet.has(id)) continue;
      cleanQueueSet.add(id);
      cleanQueue.push(id);
    }
  }

  const cleanSeen = [];
  const cleanSeenSet = new Set();
  if (Array.isArray(savedState?.seen)) {
    for (const rawId of savedState.seen) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id || !eligibleSet.has(id) || cleanQueueSet.has(id) || cleanSeenSet.has(id)) continue;
      cleanSeenSet.add(id);
      cleanSeen.push(id);
    }
  }

  const newIds = allIds.filter((id) => !cleanQueueSet.has(id) && !cleanSeenSet.has(id));
  if (cleanQueue.length === 0 && cleanSeen.length === 0) {
    return { queue: shuffleArray(allIds, randomFn), seen: [] };
  }
  return {
    queue: [...cleanQueue, ...shuffleArray(newIds, randomFn)],
    seen: cleanSeen,
  };
}

function getMovieDecade(item) {
  const year = Number(item?.ProductionYear);
  if (!Number.isFinite(year) || year <= 0) return null;
  return Math.floor(year / 10) * 10;
}

function getPrimaryGenreKey(item) {
  if (!Array.isArray(item?.Genres) || item.Genres.length === 0) return '';
  return normalizeGenreKey(item.Genres[0]);
}

/**
 * Seleciona uma lista curta de filmes ainda não vistos para "Noite de cinema",
 * variando gêneros e épocas (décadas) quando houver opções e evitando repetir
 * filmes já exibidos na mesma Home (`excludedIds`).
 */
export function selectMovieNightMovies(
  candidates = [],
  savedState = null,
  { maxItems = MAX_MOVIE_NIGHT_ITEMS, excludedIds = new Set(), randomFn = Math.random } = {}
) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { items: [], nextState: savedState || { queue: [], seen: [] } };
  }

  const excludedSet =
    excludedIds instanceof Set ? excludedIds : new Set(Array.isArray(excludedIds) ? excludedIds : []);

  const byId = new Map();
  const allUnwatchedIds = [];
  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    if (!item || !item.Id || item.Type !== 'Movie' || item.IsFolder) continue;
    if (item.UserData?.Played === true) continue;
    if (byId.has(item.Id)) continue;
    byId.set(item.Id, item);
    allUnwatchedIds.push(item.Id);
  }

  const availableIds = allUnwatchedIds.filter((id) => !excludedSet.has(id));
  if (availableIds.length === 0) {
    return { items: [], nextState: savedState || { queue: [], seen: [] } };
  }

  const availableSet = new Set(availableIds);
  const targetCount = Math.min(Math.max(0, Number(maxItems) || 0), availableIds.length);
  if (targetCount === 0) {
    return { items: [], nextState: savedState || { queue: [], seen: [] } };
  }

  let { queue, seen } = syncRotationCycle(allUnwatchedIds, savedState, randomFn);
  const selectedIds = [];
  const selectedSet = new Set();
  const pass1Picked = [];
  const usedGenres = new Set();
  const usedDecades = new Set();

  const pickWithDiversity = (poolIds) => {
    const remaining = [...poolIds];
    while (selectedIds.length < targetCount) {
      let bestIdx = -1;
      let bestTier = 4;

      for (let i = 0; i < remaining.length; i++) {
        const id = remaining[i];
        if (!availableSet.has(id) || selectedSet.has(id)) continue;
        const item = byId.get(id);
        const genreKey = getPrimaryGenreKey(item);
        const decade = getMovieDecade(item);

        const freshGenre = !genreKey || !usedGenres.has(genreKey);
        const freshDecade = decade === null || !usedDecades.has(decade);

        let tier = 3;
        if (freshGenre && freshDecade) tier = 1;
        else if (freshGenre || freshDecade) tier = 2;

        if (tier < bestTier) {
          bestTier = tier;
          bestIdx = i;
          if (tier === 1) break;
        }
      }

      if (bestIdx === -1) break;

      const [chosenId] = remaining.splice(bestIdx, 1);
      const chosenItem = byId.get(chosenId);
      const genreKey = getPrimaryGenreKey(chosenItem);
      const decade = getMovieDecade(chosenItem);
      if (genreKey) usedGenres.add(genreKey);
      if (decade !== null) usedDecades.add(decade);

      selectedIds.push(chosenId);
      selectedSet.add(chosenId);
      pass1Picked.push(chosenId);
      seen.push(chosenId);
    }
    return remaining;
  };

  queue = pickWithDiversity(queue);

  // Se não restam candidatos disponíveis na fila atual antes de completar a fileira, inicia novo ciclo
  const hasMoreAvailableInQueue = queue.some((id) => availableSet.has(id) && !selectedSet.has(id));
  if (selectedIds.length < targetCount && !hasMoreAvailableInQueue) {
    const deferredExcluded = queue.filter((id) => excludedSet.has(id) && !selectedSet.has(id));
    const deferredSet = new Set(deferredExcluded);
    const newCyclePool = shuffleArray(
      allUnwatchedIds.filter((id) => !selectedSet.has(id) && !deferredSet.has(id)),
      randomFn
    );
    const beforePass2Count = selectedIds.length;
    const leftover = pickWithDiversity(newCyclePool);
    const newCyclePicked = selectedIds.slice(beforePass2Count);

    seen = [...newCyclePicked];
    queue = [
      ...deferredExcluded,
      ...leftover,
      ...shuffleArray(pass1Picked.slice(0, beforePass2Count), randomFn),
    ];
  }

  return {
    items: selectedIds.map((id) => byId.get(id)).filter(Boolean),
    nextState: { queue, seen },
  };
}

/**
 * Seleciona filmes para "Redescubra sua biblioteca":
 * - Considera todos os filmes ainda não vistos (inclusive sem nota e além da 1ª página).
 * - Prioriza filmes que nunca apareceram na Home, depois histórico parcial e depois os mais antigos.
 * - Usa o rodízio embaralhado para desempatar candidatos equivalentes.
 */
export function selectRediscoverMovies(
  candidates = [],
  {
    exposureState = null,
    partialSeenIds = new Set(),
    savedRotationState = null,
    excludedIds = new Set(),
    maxItems = MAX_ROW_ITEMS,
    randomFn = Math.random,
  } = {}
) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { items: [], nextRotationState: savedRotationState || { queue: [], seen: [] } };
  }

  const excludedSet =
    excludedIds instanceof Set ? excludedIds : new Set(Array.isArray(excludedIds) ? excludedIds : []);
  const partialSeenSet =
    partialSeenIds instanceof Set
      ? partialSeenIds
      : new Set(Array.isArray(partialSeenIds) ? partialSeenIds : []);
  const lastShown =
    exposureState?.lastShown && typeof exposureState.lastShown === 'object' ? exposureState.lastShown : {};

  const byId = new Map();
  const eligibleIds = [];
  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    if (!item || !item.Id || item.Type !== 'Movie' || item.IsFolder) continue;
    if (item.UserData?.Played === true) continue;
    if (excludedSet.has(item.Id) || byId.has(item.Id)) continue;
    byId.set(item.Id, item);
    eligibleIds.push(item.Id);
  }

  const targetCount = Math.min(Math.max(0, Number(maxItems) || 0), eligibleIds.length);
  if (targetCount === 0) {
    return { items: [], nextRotationState: savedRotationState || { queue: [], seen: [] } };
  }

  const { queue, seen } = syncRotationCycle(eligibleIds, savedRotationState, randomFn);
  const rotationOrder = [...queue, ...seen];
  const orderIndex = new Map(rotationOrder.map((id, idx) => [id, idx]));

  const rankedIds = [...eligibleIds].sort((idA, idB) => {
    const hasA = Object.prototype.hasOwnProperty.call(lastShown, idA) && Number.isFinite(Number(lastShown[idA]));
    const hasB = Object.prototype.hasOwnProperty.call(lastShown, idB) && Number.isFinite(Number(lastShown[idB]));

    const rankA = hasA ? 1 + Number(lastShown[idA]) : partialSeenSet.has(idA) ? 1 : 0;
    const rankB = hasB ? 1 + Number(lastShown[idB]) : partialSeenSet.has(idB) ? 1 : 0;

    if (rankA !== rankB) return rankA - rankB;
    return (orderIndex.get(idA) ?? 0) - (orderIndex.get(idB) ?? 0);
  });

  const selectedIds = rankedIds.slice(0, targetCount);
  const selectedSet = new Set(selectedIds);
  const remainingQueue = queue.filter((id) => !selectedSet.has(id));

  let nextQueue;
  let nextSeen;
  if (remainingQueue.length === 0) {
    nextSeen = [...selectedIds];
    nextQueue = shuffleArray(
      eligibleIds.filter((id) => !selectedSet.has(id)),
      randomFn
    );
  } else {
    nextQueue = remainingQueue;
    const seenSet = new Set(seen);
    nextSeen = [...seen, ...selectedIds.filter((id) => !seenSet.has(id))];
  }

  return {
    items: selectedIds.map((id) => byId.get(id)).filter(Boolean),
    nextRotationState: { queue: nextQueue, seen: nextSeen },
  };
}

/**
 * Registra no histórico da Home os IDs exibidos na abertura atual para priorizar
 * títulos menos expostos em "Redescubra sua biblioteca" nas próximas sessões.
 */
export function recordHomeExposure(userId, serverUrl, displayedIds = [], validCatalogIds = null) {
  const key = buildScopedStorageKey(HOME_EXPOSURE_KEY_PREFIX, userId, serverUrl);
  const current = readJsonStorage(key, { seq: 0, lastShown: {} });
  const nextSeq = (Number.isFinite(Number(current?.seq)) ? Number(current.seq) : 0) + 1;
  const prevLastShown =
    current?.lastShown && typeof current.lastShown === 'object' ? current.lastShown : {};

  const validSet =
    validCatalogIds instanceof Set
      ? validCatalogIds
      : Array.isArray(validCatalogIds)
      ? new Set(validCatalogIds)
      : null;

  const nextLastShown = {};
  for (const [id, seq] of Object.entries(prevLastShown)) {
    if (validSet && !validSet.has(id)) continue;
    if (Number.isFinite(Number(seq))) {
      nextLastShown[id] = Number(seq);
    }
  }

  if (Array.isArray(displayedIds)) {
    for (const rawId of displayedIds) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id) continue;
      if (validSet && !validSet.has(id)) continue;
      nextLastShown[id] = nextSeq;
    }
  }

  const nextState = { seq: nextSeq, lastShown: nextLastShown };
  saveJsonStorage(key, nextState);
  return nextState;
}

/**
 * Carrega as duas fileiras inferiores da Home ("Noite de cinema" e "Redescubra sua biblioteca"),
 * reaproveitando o catálogo já carregado e hidratando apenas os IDs selecionados em lote único.
 */
export async function loadBottomHomeRows(
  userId,
  serverUrl = null,
  ts = Date.now(),
  {
    catalogMovies = [],
    excludedIds = [],
    maxMovieNightItems = MAX_MOVIE_NIGHT_ITEMS,
    maxRediscoverItems = MAX_ROW_ITEMS,
    fetchFn = fetchWithAuth,
    pageSize = GENRE_CATALOG_PAGE_SIZE,
    randomFn = Math.random,
  } = {}
) {
  const resolvedServerUrl = serverUrl || getServerUrl();
  const sourceMovies =
    Array.isArray(catalogMovies) && catalogMovies.length > 0
      ? catalogMovies
      : await fetchAllMoviesForAcclaimedScan(userId, ts, { fetchFn, pageSize });

  if (!Array.isArray(sourceMovies) || sourceMovies.length === 0) {
    return { movieNightItems: [], rediscoverItems: [] };
  }

  const baseExcludedSet = new Set(Array.isArray(excludedIds) ? excludedIds.filter(Boolean) : []);
  const movieNightKey = buildScopedStorageKey(MOVIE_NIGHT_ROTATION_KEY_PREFIX, userId, resolvedServerUrl);
  const rediscoverKey = buildScopedStorageKey(REDISCOVER_ROTATION_KEY_PREFIX, userId, resolvedServerUrl);
  const exposureKey = buildScopedStorageKey(HOME_EXPOSURE_KEY_PREFIX, userId, resolvedServerUrl);

  const savedMovieNightState = readJsonStorage(movieNightKey, null);
  const savedRediscoverState = readJsonStorage(rediscoverKey, null);
  const exposureState = readJsonStorage(exposureKey, { seq: 0, lastShown: {} });
  const partialSeenIds = collectPartialSeenMovieIds(userId, resolvedServerUrl);

  const { items: movieNightSelected, nextState: nextMovieNightState } = selectMovieNightMovies(
    sourceMovies,
    savedMovieNightState,
    { maxItems: maxMovieNightItems, excludedIds: baseExcludedSet, randomFn }
  );

  const rediscoverExcludedSet = new Set(baseExcludedSet);
  for (const item of movieNightSelected) {
    if (item?.Id) rediscoverExcludedSet.add(item.Id);
  }

  const { items: rediscoverSelected, nextRotationState: nextRediscoverState } = selectRediscoverMovies(
    sourceMovies,
    {
      exposureState,
      partialSeenIds,
      savedRotationState: savedRediscoverState,
      excludedIds: rediscoverExcludedSet,
      maxItems: maxRediscoverItems,
      randomFn,
    }
  );

  const allSelectedIds = [
    ...movieNightSelected.map((i) => i.Id),
    ...rediscoverSelected.map((i) => i.Id),
  ].filter(Boolean);

  if (allSelectedIds.length === 0) {
    return { movieNightItems: [], rediscoverItems: [] };
  }

  const hydratedById = await fetchHomeMoviesByIds(userId, allSelectedIds, ts, { fetchFn });
  const sourceById = new Map(sourceMovies.filter((m) => m?.Id).map((m) => [m.Id, m]));

  const movieNightItems = movieNightSelected
    .map((item) => hydratedById.get(item.Id) || sourceById.get(item.Id) || item)
    .filter(Boolean);
  const rediscoverItems = rediscoverSelected
    .map((item) => hydratedById.get(item.Id) || sourceById.get(item.Id) || item)
    .filter(Boolean);

  if (movieNightItems.length > 0) {
    saveJsonStorage(movieNightKey, nextMovieNightState);
  }
  if (rediscoverItems.length > 0) {
    saveJsonStorage(rediscoverKey, nextRediscoverState);
  }

  const validCatalogIds = new Set(sourceMovies.filter((m) => m?.Id).map((m) => m.Id));
  const allDisplayedHomeIds = [
    ...Array.from(baseExcludedSet),
    ...movieNightItems.map((i) => i.Id),
    ...rediscoverItems.map((i) => i.Id),
  ];
  recordHomeExposure(userId, resolvedServerUrl, allDisplayedHomeIds, validCatalogIds);

  return { movieNightItems, rediscoverItems };
}
