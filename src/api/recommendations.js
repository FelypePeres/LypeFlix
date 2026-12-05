// src/api/recommendations.js
import { fetchWithAuth, getServerUrl, IMAGE_FIELDS, PREPARATION_FIELDS } from './jellyfin';

const REC_FIELDS = `PrimaryImageAspectRatio,Overview,BackdropImageTags,RunTimeTicks,ProductionYear,Genres,Tags,OfficialRating,UserData,${PREPARATION_FIELDS},${IMAGE_FIELDS}`;
const MAX_RECOMMENDATION_ITEMS = 16;
const SIMILAR_FETCH_LIMIT = 36;
const MAX_REFERENCE_ATTEMPTS = 3;
const STORAGE_KEY_PREFIX = 'lypeflix_home_rec_v1_';

function getSessionHistoryKey(userId, serverUrl) {
  const srv = encodeURIComponent(serverUrl || getServerUrl() || 'default');
  const usr = encodeURIComponent(userId || 'anon');
  return `${STORAGE_KEY_PREFIX}${srv}_${usr}`;
}

function readPreviousSelection(userId, serverUrl) {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(getSessionHistoryKey(userId, serverUrl));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveCurrentSelection(userId, serverUrl, selection) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(getSessionHistoryKey(userId, serverUrl), JSON.stringify(selection));
  } catch {
    // Ignora erros de quota/storage indisponível
  }
}

function shuffleArray(array) {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Monta o conjunto de IDs presentes em "Continuar a Ver" (incluindo SeriesId de episódios).
 */
export function buildResumeExclusionSet(resumeItems = []) {
  const excluded = new Set();
  if (!Array.isArray(resumeItems)) return excluded;

  for (const item of resumeItems) {
    if (!item) continue;
    if (item.Id) excluded.add(item.Id);
    if (item.SeriesId) excluded.add(item.SeriesId);
  }
  return excluded;
}

/**
 * Extrai filmes concluídos recentes válidos (Played === true), preservando ordem de histórico.
 */
export function pickRecentCompletedMovies(items = []) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const result = [];
  for (const item of items) {
    if (!item || !item.Id || item.Type !== 'Movie' || item.UserData?.Played !== true) continue;
    if (seen.has(item.Id)) continue;
    seen.add(item.Id);
    result.push({
      id: item.Id,
      name: item.Name || '',
      genres: Array.isArray(item.Genres) ? item.Genres : [],
      tags: Array.isArray(item.Tags) ? item.Tags : [],
    });
  }
  return result;
}

/**
 * Compatibilidade: retorna o filme concluído mais recente.
 */
export function pickRecentCompletedMovie(items = []) {
  const list = pickRecentCompletedMovies(items);
  return list[0] || null;
}

/**
 * Extrai séries únicas de episódios concluídos recentes válidos (Played === true).
 * Não exige que a série inteira tenha sido concluída.
 */
export function pickRecentCompletedSeriesList(episodes = []) {
  if (!Array.isArray(episodes)) return [];
  const seenSeries = new Set();
  const result = [];
  for (const ep of episodes) {
    if (!ep || ep.Type !== 'Episode' || ep.UserData?.Played !== true || !ep.SeriesId) continue;
    if (seenSeries.has(ep.SeriesId)) continue;
    seenSeries.add(ep.SeriesId);
    result.push({
      id: ep.SeriesId,
      name: ep.SeriesName || '',
      genres: Array.isArray(ep.Genres) ? ep.Genres : [],
      tags: Array.isArray(ep.Tags) ? ep.Tags : [],
    });
  }
  return result;
}

/**
 * Ordena as referências disponíveis priorizando referências diferentes da exibida na sessão anterior.
 */
export function orderReferencesForSession(references = [], previousRefId = null) {
  if (!Array.isArray(references) || references.length <= 1) {
    return Array.isArray(references) ? [...references] : [];
  }

  const others = references.filter((ref) => ref.id !== previousRefId);
  const same = references.filter((ref) => ref.id === previousRefId);

  // Embaralha as alternativas diferentes para não alternar apenas entre 2 referências fixas
  return [...shuffleArray(others), ...same];
}

function rankByRelevance(items, refGenreSet, refTagSet, varyOrder = false) {
  const hasSignals = refGenreSet.size > 0 || refTagSet.size > 0;
  const scored = items.map((item, index) => {
    let score = 0;
    if (hasSignals) {
      if (Array.isArray(item.Genres)) {
        for (const g of item.Genres) {
          if (refGenreSet.has(String(g).trim().toLowerCase())) score += 3;
        }
      }
      if (Array.isArray(item.Tags)) {
        for (const t of item.Tags) {
          if (refTagSet.has(String(t).trim().toLowerCase())) score += 2;
        }
      }
    }
    return { item, score, index, tie: varyOrder ? Math.random() : 0 };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (varyOrder) return a.tie - b.tie;
    return a.index - b.index;
  });

  return scored.map((entry) => entry.item);
}

/**
 * Filtra candidatos (remove referência, concluídos, duplicatas e itens em Continuar a Ver),
 * classifica por gêneros/tags em comum e evita repetir exatamente a seleção da sessão anterior
 * quando houver alternativas disponíveis.
 */
export function filterAndRankRecommendations(
  candidates = [],
  {
    expectedType = null,
    referenceId = null,
    referenceGenres = [],
    referenceTags = [],
    resumeExclusionIds = new Set(),
    previousItemIds = [],
    varySelection = false,
    maxItems = MAX_RECOMMENDATION_ITEMS,
  } = {}
) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];

  const seenIds = new Set();
  const filtered = [];

  for (const item of candidates) {
    if (!item || !item.Id) continue;
    if (expectedType && item.Type !== expectedType) continue;
    if (referenceId && item.Id === referenceId) continue;
    if (item.UserData?.Played === true) continue;
    if (resumeExclusionIds.has(item.Id)) continue;
    if (seenIds.has(item.Id)) continue;

    seenIds.add(item.Id);
    filtered.push(item);
  }

  if (filtered.length <= 1) {
    return filtered.slice(0, maxItems);
  }

  const refGenreSet = new Set(
    (referenceGenres || []).map((g) => String(g).trim().toLowerCase()).filter(Boolean)
  );
  const refTagSet = new Set(
    (referenceTags || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean)
  );

  const prevSet = new Set(Array.isArray(previousItemIds) ? previousItemIds : []);
  if (!varySelection || prevSet.size === 0) {
    return rankByRelevance(filtered, refGenreSet, refTagSet, varySelection).slice(0, maxItems);
  }

  const fresh = filtered.filter((item) => !prevSet.has(item.Id));
  const repeated = filtered.filter((item) => prevSet.has(item.Id));

  if (fresh.length > 0) {
    const rankedFresh = rankByRelevance(fresh, refGenreSet, refTagSet, true);
    if (rankedFresh.length >= maxItems) {
      return rankedFresh.slice(0, maxItems);
    }
    const rankedRepeated = rankByRelevance(repeated, refGenreSet, refTagSet, true);
    return [...rankedFresh, ...rankedRepeated].slice(0, maxItems);
  }

  // Sem itens inéditos (ex: <= maxItems candidatos no total): varia a ordem em relação à sessão anterior
  const reranked = rankByRelevance(filtered, refGenreSet, refTagSet, true).slice(0, maxItems);
  const sameOrder =
    reranked.length === previousItemIds.length &&
    reranked.every((item, idx) => item.Id === previousItemIds[idx]);

  if (sameOrder && reranked.length > 1) {
    return [...reranked.slice(1), reranked[0]];
  }

  return reranked;
}

async function fetchDiscoverFallback(userId, itemType, resumeExclusionIds, previousItemIds, ts) {
  try {
    const data = await fetchWithAuth(
      `/Users/${userId}/Items?Recursive=true&IncludeItemTypes=${itemType}&Filters=IsNotFolder,IsUnplayed&SortBy=Random&Limit=${SIMILAR_FETCH_LIMIT}&Fields=${REC_FIELDS}&_t=${ts}`
    );
    return filterAndRankRecommendations(data?.Items || [], {
      expectedType: itemType,
      resumeExclusionIds,
      previousItemIds,
      varySelection: true,
      maxItems: MAX_RECOMMENDATION_ITEMS,
    });
  } catch (err) {
    console.error(`Erro ao buscar fallback (${itemType}) para descobrir:`, err);
    return [];
  }
}

async function fetchRelatedByType(
  userId,
  itemType,
  ref,
  resumeExclusionIds,
  previousItemIds,
  varySelection,
  ts
) {
  if (!ref?.id || !ref?.name) return [];

  try {
    const similarData = await fetchWithAuth(
      `/Items/${ref.id}/Similar?userId=${userId}&IncludeItemTypes=${itemType}&Limit=${SIMILAR_FETCH_LIMIT}&Fields=${REC_FIELDS}&_t=${ts}`
    );
    const rankedSimilar = filterAndRankRecommendations(similarData?.Items || [], {
      expectedType: itemType,
      referenceId: ref.id,
      referenceGenres: ref.genres,
      referenceTags: ref.tags,
      resumeExclusionIds,
      previousItemIds,
      varySelection,
      maxItems: MAX_RECOMMENDATION_ITEMS,
    });

    if (rankedSimilar.length > 0) {
      return rankedSimilar;
    }

    if (Array.isArray(ref.genres) && ref.genres.length > 0) {
      const genresParam = encodeURIComponent(ref.genres.slice(0, 3).join('|'));
      const genreData = await fetchWithAuth(
        `/Users/${userId}/Items?Recursive=true&IncludeItemTypes=${itemType}&Filters=IsNotFolder,IsUnplayed&Genres=${genresParam}&SortBy=CommunityRating,Random&Limit=${SIMILAR_FETCH_LIMIT}&Fields=${REC_FIELDS}&_t=${ts}`
      );
      return filterAndRankRecommendations(genreData?.Items || [], {
        expectedType: itemType,
        referenceId: ref.id,
        referenceGenres: ref.genres,
        referenceTags: ref.tags,
        resumeExclusionIds,
        previousItemIds,
        varySelection,
        maxItems: MAX_RECOMMENDATION_ITEMS,
      });
    }

    return [];
  } catch (err) {
    console.error(`Erro ao buscar relacionados (${itemType}) para ${ref.name}:`, err);
    return [];
  }
}

async function resolveSeriesReferenceDetails(userId, ref, ts) {
  if (!ref || (ref.name && ref.genres.length > 0)) return ref;
  try {
    const seriesDetails = await fetchWithAuth(
      `/Users/${userId}/Items/${ref.id}?Fields=Name,Genres,Tags,UserData&_t=${ts}`
    );
    if (seriesDetails?.Id) {
      return {
        id: seriesDetails.Id,
        name: seriesDetails.Name || ref.name,
        genres: Array.isArray(seriesDetails.Genres) ? seriesDetails.Genres : ref.genres,
        tags: Array.isArray(seriesDetails.Tags) ? seriesDetails.Tags : ref.tags,
      };
    }
  } catch (err) {
    console.error('Erro ao buscar detalhes da série de referência:', err);
  }
  return ref;
}

/**
 * Carrega recomendações personalizadas de Filmes e Séries baseadas no histórico do usuário,
 * renovando a seleção entre sessões (F5 / reabertura do app) por servidor e perfil.
 */
export async function loadHomeRecommendations(
  userId,
  resumeItems = [],
  ts = Date.now(),
  serverUrl = null
) {
  const resolvedServerUrl = serverUrl || getServerUrl();
  const resumeExclusionIds = buildResumeExclusionSet(resumeItems);
  const prevSelection = readPreviousSelection(userId, resolvedServerUrl);

  const [playedMoviesData, playedEpisodesData] = await Promise.all([
    fetchWithAuth(
      `/Users/${userId}/Items?Recursive=true&IncludeItemTypes=Movie&Filters=IsPlayed&SortBy=DatePlayed,DateCreated&SortOrder=Descending&Limit=12&Fields=Name,Genres,Tags,UserData&_t=${ts}`
    ).catch((err) => {
      console.error('Erro ao buscar filmes concluídos recentes:', err);
      return null;
    }),
    fetchWithAuth(
      `/Users/${userId}/Items?Recursive=true&IncludeItemTypes=Episode&Filters=IsPlayed&SortBy=DatePlayed,DateCreated&SortOrder=Descending&Limit=20&Fields=SeriesId,SeriesName,Genres,Tags,UserData&_t=${ts}`
    ).catch((err) => {
      console.error('Erro ao buscar episódios concluídos recentes:', err);
      return null;
    }),
  ]);

  const movieRefs = orderReferencesForSession(
    pickRecentCompletedMovies(playedMoviesData?.Items),
    prevSelection?.movie?.refId || null
  );
  const seriesRefs = orderReferencesForSession(
    pickRecentCompletedSeriesList(playedEpisodesData?.Items),
    prevSelection?.series?.refId || null
  );

  const resolveMovies = async () => {
    const prevMovieRefId = prevSelection?.movie?.refId || null;
    const prevMovieItemIds = prevSelection?.movie?.itemIds || [];

    for (const ref of movieRefs.slice(0, MAX_REFERENCE_ATTEMPTS)) {
      const isSameRef = ref.id === prevMovieRefId;
      const related = await fetchRelatedByType(
        userId,
        'Movie',
        ref,
        resumeExclusionIds,
        isSameRef ? prevMovieItemIds : [],
        isSameRef,
        ts
      );
      if (related.length > 0) {
        return {
          title: `Porque você assistiu a ${ref.name}`,
          items: related,
          meta: { refId: ref.id, itemIds: related.map((i) => i.Id) },
        };
      }
    }

    const discover = await fetchDiscoverFallback(
      userId,
      'Movie',
      resumeExclusionIds,
      prevMovieRefId === null ? prevMovieItemIds : [],
      ts
    );
    return discover.length > 0
      ? {
          title: 'Filmes para descobrir',
          items: discover,
          meta: { refId: null, itemIds: discover.map((i) => i.Id) },
        }
      : { title: '', items: [], meta: { refId: null, itemIds: [] } };
  };

  const resolveSeries = async () => {
    const prevSeriesRefId = prevSelection?.series?.refId || null;
    const prevSeriesItemIds = prevSelection?.series?.itemIds || [];

    for (const rawRef of seriesRefs.slice(0, MAX_REFERENCE_ATTEMPTS)) {
      const ref = await resolveSeriesReferenceDetails(userId, rawRef, ts);
      if (!ref?.name) continue;

      const isSameRef = ref.id === prevSeriesRefId;
      const related = await fetchRelatedByType(
        userId,
        'Series',
        ref,
        resumeExclusionIds,
        isSameRef ? prevSeriesItemIds : [],
        isSameRef,
        ts
      );
      if (related.length > 0) {
        return {
          title: `Porque você assistiu a ${ref.name}`,
          items: related,
          meta: { refId: ref.id, itemIds: related.map((i) => i.Id) },
        };
      }
    }

    const discover = await fetchDiscoverFallback(
      userId,
      'Series',
      resumeExclusionIds,
      prevSeriesRefId === null ? prevSeriesItemIds : [],
      ts
    );
    return discover.length > 0
      ? {
          title: 'Séries para descobrir',
          items: discover,
          meta: { refId: null, itemIds: discover.map((i) => i.Id) },
        }
      : { title: '', items: [], meta: { refId: null, itemIds: [] } };
  };

  const [moviesResult, seriesResult] = await Promise.all([resolveMovies(), resolveSeries()]);

  saveCurrentSelection(userId, resolvedServerUrl, {
    movie: moviesResult.meta,
    series: seriesResult.meta,
  });

  return {
    movies: { title: moviesResult.title, items: moviesResult.items },
    series: { title: seriesResult.title, items: seriesResult.items },
  };
}
