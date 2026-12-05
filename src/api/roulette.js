// src/api/roulette.js
import { fetchWithAuth, IMAGE_FIELDS } from './jellyfin.js';

export const MAX_ROULETTE_RING_ITEMS = 12;
export const ROULETTE_PAGE_SIZE = 500;
export const MAX_ROULETTE_PAGES = 50;

export const ROULETTE_FIELDS =
  `PrimaryImageAspectRatio,ProductionYear,Genres,CommunityRating,DateCreated,SortName,UserData,RunTimeTicks,${IMAGE_FIELDS}`;

/**
 * Normalizes media type strictly to 'Movie' or 'Series'.
 */
export function normalizeMediaType(type) {
  return type === 'Series' ? 'Series' : 'Movie';
}

/**
 * Filters eligible catalog items by media type (Movie or Series) and optional genre.
 * Ensures Series never includes episodes or seasons.
 */
export function filterEligibleItems(items, itemType, selectedGenre = '') {
  if (!Array.isArray(items) || items.length === 0) return [];
  const normalizedType = normalizeMediaType(itemType);
  const cleanGenre = typeof selectedGenre === 'string' ? selectedGenre.trim() : '';

  return items.filter((item) => {
    if (!item || !item.Id || item.Type !== normalizedType) return false;
    if (!cleanGenre) return true;
    return Array.isArray(item.Genres) && item.Genres.includes(cleanGenre);
  });
}

/**
 * Extracts unique sorted genres available for the selected media type.
 */
export function extractAvailableGenres(items, itemType) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const normalizedType = normalizeMediaType(itemType);
  const genreSet = new Set();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || item.Type !== normalizedType || !Array.isArray(item.Genres)) continue;
    for (let j = 0; j < item.Genres.length; j++) {
      const genre = typeof item.Genres[j] === 'string' ? item.Genres[j].trim() : '';
      if (genre) {
        genreSet.add(genre);
      }
    }
  }

  return Array.from(genreSet).sort((a, b) =>
    a.localeCompare(b, 'pt-BR', { sensitivity: 'base' })
  );
}

/**
 * Returns a uniform float in [0, 1) using crypto.getRandomValues when available.
 */
export function getCryptoRandomFloat() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    const arr = new Uint32Array(1);
    globalThis.crypto.getRandomValues(arr);
    return arr[0] / 0x100000000;
  }
  return Math.random();
}

/**
 * Selects a single winner uniformly at random across all eligible items.
 */
export function pickUniformWinner(eligibleItems, randomFn = getCryptoRandomFloat) {
  if (!Array.isArray(eligibleItems) || eligibleItems.length === 0) return null;
  const r = Math.max(0, Math.min(0.999999999999, Number(randomFn()) || 0));
  const idx = Math.min(eligibleItems.length - 1, Math.floor(r * eligibleItems.length));
  return eligibleItems[idx];
}

function shuffleWithRandom(array, randomFn) {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i--) {
    const r = Math.max(0, Math.min(0.999999999999, Number(randomFn()) || 0));
    const j = Math.floor(r * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Builds the small set of unique posters for the 3D cylinder animation,
 * guaranteeing the pre-selected winner is included with zero duplicates.
 */
export function buildRouletteRing(
  eligibleItems,
  winner = null,
  maxSlots = MAX_ROULETTE_RING_ITEMS,
  randomFn = getCryptoRandomFloat
) {
  if (!Array.isArray(eligibleItems) || eligibleItems.length === 0) {
    return { ringItems: [], winnerIndex: -1 };
  }

  const dedupedMap = new Map();
  for (let i = 0; i < eligibleItems.length; i++) {
    const item = eligibleItems[i];
    if (item && item.Id && !dedupedMap.has(item.Id)) {
      dedupedMap.set(item.Id, item);
    }
  }

  if (winner && winner.Id && !dedupedMap.has(winner.Id)) {
    dedupedMap.set(winner.Id, winner);
  }

  const uniqueItems = Array.from(dedupedMap.values());
  if (uniqueItems.length === 0) {
    return { ringItems: [], winnerIndex: -1 };
  }

  const targetCount = Math.min(uniqueItems.length, Math.max(1, maxSlots));

  if (!winner || !winner.Id) {
    const sampled = shuffleWithRandom(uniqueItems, randomFn).slice(0, targetCount);
    return { ringItems: sampled, winnerIndex: 0 };
  }

  const others = uniqueItems.filter((item) => item.Id !== winner.Id);
  const decoys = shuffleWithRandom(others, randomFn).slice(0, Math.max(0, targetCount - 1));
  const combined = shuffleWithRandom([winner, ...decoys], randomFn);
  const winnerIndex = combined.findIndex((item) => item.Id === winner.Id);

  return {
    ringItems: combined,
    winnerIndex,
  };
}

/**
 * Prepares the ring for a spin while keeping currently mounted posters intact
 * so the user can visually track the same cards orbiting the cylinder.
 * Only swaps a single back-facing slot if the pre-selected winner is not yet in the ring.
 */
export function prepareSpinRing(
  currentRing,
  eligibleItems,
  winner,
  currentAngleDeg = 0,
  maxSlots = MAX_ROULETTE_RING_ITEMS,
  randomFn = getCryptoRandomFloat
) {
  if (!winner || !winner.Id) {
    return buildRouletteRing(eligibleItems, null, maxSlots, randomFn);
  }

  if (!Array.isArray(currentRing) || currentRing.length === 0) {
    return buildRouletteRing(eligibleItems, winner, maxSlots, randomFn);
  }

  const eligibleMap = new Map();
  for (let i = 0; i < (eligibleItems || []).length; i++) {
    const item = eligibleItems[i];
    if (item && item.Id) {
      eligibleMap.set(item.Id, item);
    }
  }

  // Keep only items that are still eligible, preserving their exact slot order
  const preserved = currentRing.filter((item) => item && item.Id && eligibleMap.has(item.Id));
  if (preserved.length === 0) {
    return buildRouletteRing(eligibleItems, winner, maxSlots, randomFn);
  }

  const existingWinnerIdx = preserved.findIndex((item) => item.Id === winner.Id);
  if (existingWinnerIdx !== -1) {
    return {
      ringItems: preserved.length === currentRing.length ? currentRing : preserved,
      winnerIndex: existingWinnerIdx,
    };
  }

  // Winner is not in the current ring: add it if room, or replace the card furthest in the back
  const nextRing = [...preserved];
  if (nextRing.length < maxSlots) {
    nextRing.push(winner);
    return {
      ringItems: nextRing,
      winnerIndex: nextRing.length - 1,
    };
  }

  const stepAngle = 360 / nextRing.length;
  let backSlotIdx = 0;
  let lowestCos = Infinity;

  for (let i = 0; i < nextRing.length; i++) {
    const rad = ((i * stepAngle + currentAngleDeg) * Math.PI) / 180;
    const cosVal = Math.cos(rad);
    if (cosVal < lowestCos) {
      lowestCos = cosVal;
      backSlotIdx = i;
    }
  }

  nextRing[backSlotIdx] = winner;
  return {
    ringItems: nextRing,
    winnerIndex: backSlotIdx,
  };
}

/**
 * Computes the monotonically increasing target rotation angle (in degrees)
 * so the winner lands centered at 0 deg (mod 360) after `fullTurns` rotations.
 */
export function computeSpinTargetAngle({
  currentAngle = 0,
  winnerIndex = 0,
  totalSlots = 1,
  fullTurns = 3,
} = {}) {
  const safeTurns = Math.max(0, Math.floor(fullTurns));
  const currentMod = ((currentAngle % 360) + 360) % 360;

  if (totalSlots <= 1) {
    const deltaToZero = (360 - currentMod) % 360;
    return currentAngle + safeTurns * 360 + deltaToZero;
  }

  const stepAngle = 360 / totalSlots;
  const desiredMod = (((-winnerIndex * stepAngle) % 360) + 360) % 360;
  const deltaToTarget = (desiredMod - currentMod + 360) % 360;

  return currentAngle + safeTurns * 360 + deltaToTarget;
}

/**
 * C1-continuous easing curve: rapid launch over [0, 0.05]
 * followed by a long continuous deceleration over [0.05, 1] to a soft stop.
 */
export function easeRoulette(t) {
  const clamped = Math.max(0, Math.min(1, t));
  const t0 = 0.05;
  const p = 2.6;
  const k = (2 * (1 - t0)) / (2 + (p - 2) * t0);
  const lead = 1 - k;

  if (clamped <= t0) {
    const ratio = clamped / t0;
    return lead * ratio * ratio;
  }

  const u = (clamped - t0) / (1 - t0);
  return lead + k * (1 - Math.pow(1 - u, p));
}

/**
 * Computes 3D cylindrical ring pose for a poster at `index` given `rotationDeg`.
 */
export function computeCylinderCardPose({
  index,
  totalSlots,
  rotationDeg,
  cardWidth = 185,
}) {
  const safeSlots = Math.max(1, totalSlots);

  if (safeSlots === 1) {
    return {
      x: 0,
      y: 0,
      z: 0,
      rotY: 0,
      scale: 1.04,
      opacity: 1,
      brightness: 1,
      blur: 0,
      zIndex: 100,
      isFront: true,
    };
  }

  const stepAngle = 360 / safeSlots;
  const deg = index * stepAngle + rotationDeg;
  const rad = (deg * Math.PI) / 180;

  const radiusX =
    safeSlots === 2
      ? 170
      : Math.max(
          220,
          Math.min(440, Math.round((cardWidth + 24) / 2 / Math.tan(Math.PI / safeSlots)))
        );
  const radiusZ = Math.round(radiusX * 0.62);

  const cosVal = Math.cos(rad);
  const sinVal = Math.sin(rad);
  const depth = (cosVal + 1) / 2; // 0 at back, 1 at front

  const x = sinVal * radiusX;
  const z = cosVal * radiusZ;
  const y = cosVal * 22;
  const rotY = sinVal * 52;
  const scale = 0.6 + 0.44 * depth;
  const opacity = 0.28 + 0.72 * Math.pow(depth, 0.85);
  const brightness = 0.36 + 0.64 * depth;
  const blur = depth < 0.55 ? Number(((0.55 - depth) * 3.2).toFixed(2)) : 0;
  const zIndex = Math.round(depth * 100);
  const isFront = depth > 0.985;

  return {
    x,
    y,
    z,
    rotY,
    scale,
    opacity,
    brightness,
    blur,
    zIndex,
    isFront,
  };
}

/**
 * Fetches all eligible items of `itemType` ('Movie' or 'Series') across all pages
 * accessible to the user, deduplicated by Id and strictly typed.
 */
export async function fetchEligibleCatalog({
  userId,
  itemType,
  fetchFn = fetchWithAuth,
  pageSize = ROULETTE_PAGE_SIZE,
  signal = null,
} = {}) {
  if (!userId) {
    throw new Error('Usuário não autenticado.');
  }

  const normalizedType = normalizeMediaType(itemType);
  const safePageSize = Math.max(1, Math.min(2000, Number(pageSize) || ROULETTE_PAGE_SIZE));
  const seenIds = new Set();
  const allItems = [];

  let startIndex = 0;

  for (let page = 0; page < MAX_ROULETTE_PAGES; page++) {
    if (signal?.aborted) {
      const abortErr = new Error('Consulta cancelada.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const endpoint = `/Users/${userId}/Items?Recursive=true&IncludeItemTypes=${normalizedType}&StartIndex=${startIndex}&Limit=${safePageSize}&Fields=${ROULETTE_FIELDS}`;
    const data = await fetchFn(endpoint, signal ? { signal } : {});
    const pageItems = Array.isArray(data?.Items) ? data.Items : [];

    for (let i = 0; i < pageItems.length; i++) {
      const item = pageItems[i];
      if (!item || !item.Id || item.Type !== normalizedType) continue;
      if (!seenIds.has(item.Id)) {
        seenIds.add(item.Id);
        allItems.push(item);
      }
    }

    if (pageItems.length === 0) {
      break;
    }

    const totalCount =
      typeof data?.TotalRecordCount === 'number' && Number.isFinite(data.TotalRecordCount)
        ? data.TotalRecordCount
        : null;

    startIndex += pageItems.length;

    if (totalCount !== null) {
      if (startIndex >= totalCount) {
        break;
      }
    } else if (pageItems.length < safePageSize) {
      break;
    }
  }

  return allItems;
}
