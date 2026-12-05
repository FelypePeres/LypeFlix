// src/api/omdb.js
import { invoke } from '@tauri-apps/api/core';

// Cache em memória de sessão e controle de requisições em andamento (in-flight)
const memoryCache = new Map();
const inFlightRequests = new Map();

/**
 * Normaliza e valida um identificador IMDb (ex: "tt0816692")
 * @param {string} rawId
 * @returns {string|null} ID normalizado em caixa baixa ou null se inválido
 */
export function normalizeImdbId(rawId) {
  if (!rawId || typeof rawId !== 'string') return null;
  const trimmed = rawId.trim().toLowerCase();
  if (!trimmed.startsWith('tt')) return null;
  const digits = trimmed.slice(2);
  if (!digits || !/^\d+$/.test(digits)) return null;
  return trimmed;
}

/**
 * Consulta o status seguro da integração com a OMDb API no backend Rust
 * @returns {Promise<{ is_configured: boolean, has_api_key: boolean, api_key_preview?: string, cached_items_count: number, daily_requests: number, quota_exhausted: boolean, message?: string }>}
 */
export async function getOmdbStatus() {
  return invoke('get_omdb_status');
}

/**
 * Valida a chave na OMDb API, criptografa via Windows DPAPI e salva no backend
 * Invalida automaticamente o cache de sessão após o salvamento.
 * @param {string} apiKey
 */
export async function saveAndTestOmdbKey(apiKey) {
  const cleanKey = (apiKey || '').trim();
  const res = await invoke('save_and_test_omdb_key', { apiKey: cleanKey });
  clearOmdbSessionCache();
  return res;
}

/**
 * Testa a conexão com a OMDb API utilizando a chave salva criptografada
 */
export async function testOmdbConnection() {
  return invoke('test_omdb_connection');
}

/**
 * Remove a chave da OMDb do armazenamento seguro
 * Invalida o cache de sessão (preservando o cache persistente do backend).
 */
export async function disconnectOmdb() {
  const res = await invoke('disconnect_omdb');
  clearOmdbSessionCache();
  return res;
}

/**
 * Retorna sincronamente as avaliações do cache em memória caso já consultadas nesta sessão
 * @param {string} imdbId
 * @returns {object|null}
 */
export function getCachedOmdbRatingsSync(imdbId) {
  const normId = normalizeImdbId(imdbId);
  if (!normId) return null;
  return memoryCache.get(normId) || null;
}

/**
 * Lê apenas as notas de críticos (Tomatometer / Rotten Tomatoes) já presentes
 * no cache local da OMDb (disco + memória), sem fazer chamadas externas à API.
 * @returns {Promise<Map<string, number>>}
 */
export async function getCachedOmdbCriticScores() {
  const scores = new Map();

  for (const [imdbId, entry] of memoryCache.entries()) {
    if (entry && typeof entry.rt_score === 'number' && entry.rt_score >= 0) {
      scores.set(imdbId, entry.rt_score);
    }
  }

  try {
    const persisted = await invoke('get_omdb_cached_critic_scores');
    if (persisted && typeof persisted === 'object') {
      for (const [rawId, rawScore] of Object.entries(persisted)) {
        const normId = normalizeImdbId(rawId);
        const score = Number(rawScore);
        if (normId && Number.isFinite(score) && score >= 0 && !scores.has(normId)) {
          scores.set(normId, score);
        }
      }
    }
  } catch {
    // Em ambiente sem Tauri (ex: testes Node/browser), mantém apenas o cache em memória
  }

  return scores;
}

/**
 * Consulta as avaliações de um título pelo IMDb ID
 * - Utiliza cache em memória se disponível
 * - Deduplica chamadas simultâneas via inFlightRequests (retorna a mesma Promise)
 * - Consulta o backend Rust (que verifica o cache persistente de 30 dias em disco)
 * @param {string} imdbId
 * @returns {Promise<{ configured: boolean, imdb_id: string, imdb_rating?: string, imdb_votes?: string, rt_score?: number, rt_rating?: string, has_ratings: boolean, from_cache: boolean, stale: boolean, message?: string }|null>}
 */
export async function fetchOmdbRatings(imdbId) {
  const normId = normalizeImdbId(imdbId);
  if (!normId) return null;

  // 1. Verifica cache em memória da sessão
  if (memoryCache.has(normId)) {
    return memoryCache.get(normId);
  }

  // 2. Reutiliza Promise em andamento para o mesmo título
  if (inFlightRequests.has(normId)) {
    return inFlightRequests.get(normId);
  }

  // 3. Executa comando IPC no backend Rust
  const requestPromise = (async () => {
    try {
      const result = await invoke('get_omdb_ratings', { imdbId: normId });
      if (result && result.configured !== false) {
        memoryCache.set(normId, result);
      }
      return result;
    } finally {
      inFlightRequests.delete(normId);
    }
  })();

  inFlightRequests.set(normId, requestPromise);
  return requestPromise;
}

/**
 * Limpa o cache de avaliações em memória desta sessão
 */
export function clearOmdbSessionCache() {
  memoryCache.clear();
  inFlightRequests.clear();
}

/**
 * Converte contagem de votos do IMDb para formato compacto legível
 * Ex: "1,850,210" -> "1.8M", "142,300" -> "142K", "9,500" -> "9.5K"
 * @param {string|number} votesStr
 * @returns {string|null}
 */
export function formatImdbVotes(votesStr) {
  if (!votesStr) return null;
  const str = String(votesStr).trim();
  if (!str || str.toUpperCase() === 'N/A') return null;

  // Remove espaços, vírgulas ou pontos usados como separadores de milhar
  const cleanDigits = str.replace(/[\s,\.]/g, '');
  const num = parseInt(cleanDigits, 10);
  if (isNaN(num) || num <= 0) return null;

  if (num >= 1_000_000) {
    const val = Math.floor(num / 100_000) / 10;
    return `${val}M`;
  }
  if (num >= 10_000) {
    return `${Math.floor(num / 1_000)}K`;
  }
  if (num >= 1_000) {
    const val = Math.floor(num / 100) / 10;
    return `${val}K`;
  }
  return String(num);
}
