// src/api/opensubtitles.js
import { invoke } from '@tauri-apps/api/core';

export const OPENSUBTITLES_LANGUAGES = [
  { value: 'pt-br', label: 'Português (Brasil)', tag: 'pt-BR' },
  { value: 'pt-pt', label: 'Português (Portugal)', tag: 'pt-PT' },
  { value: 'en', label: 'Inglês (English)', tag: 'en' },
  { value: 'es', label: 'Espanhol (Español)', tag: 'es' },
  { value: 'fr', label: 'Francês (Français)', tag: 'fr' },
  { value: 'de', label: 'Alemão (Deutsch)', tag: 'de' },
  { value: 'it', label: 'Italiano (Italiano)', tag: 'it' },
  { value: 'ja', label: 'Japonês (日本語)', tag: 'ja' },
];

/**
 * Consulta o status seguro da integração com OpenSubtitles no backend Rust
 */
export async function getOpenSubtitlesStatus() {
  return invoke('get_opensubtitles_status');
}

/**
 * Salva e valida a Chave de API e/ou credenciais da conta do OpenSubtitles.com
 */
export async function saveAndConnectOpenSubtitles({
  apiKey,
  username,
  password,
  preferredLanguage,
}) {
  return invoke('save_and_connect_opensubtitles', {
    apiKey: apiKey || null,
    username: username || null,
    password: password || null,
    preferredLanguage: preferredLanguage || null,
  });
}

/**
 * Testa a conexão ativa com o OpenSubtitles.com
 */
export async function testOpenSubtitlesConnection() {
  return invoke('test_opensubtitles_connection');
}

/**
 * Desconecta a conta e limpa as credenciais criptografadas locais
 */
export async function disconnectOpenSubtitles() {
  return invoke('disconnect_opensubtitles');
}

/**
 * Baixa o arquivo de legenda do OpenSubtitles.com de forma segura via backend Rust
 * @param {number} fileId - ID do arquivo no OpenSubtitles
 * @param {string} [subFormat='srt'] - Formato desejado
 * @returns {Promise<{ file_id: number, file_name: string, format: string, base64: string, remaining?: number, reset_time_utc?: string }>}
 */
export async function downloadOpenSubtitlesSubtitle(fileId, subFormat = 'srt') {
  return invoke('download_opensubtitles_subtitle', {
    fileId: Number(fileId),
    subFormat: subFormat || 'srt',
  });
}

/**
 * Converte o código de idioma do OpenSubtitles.com para o formato padrão do Jellyfin
 * @param {string} langCode - Ex: 'pt-br', 'pt-pt', 'en', 'es'
 * @returns {string} - Código Jellyfin (ex: 'pob', 'por', 'eng', 'spa')
 */
export function mapOpenSubtitlesLangToJellyfin(langCode) {
  const code = (langCode || '').toLowerCase().trim();
  const map = {
    'pt-br': 'pob',
    'pt-pt': 'por',
    'en': 'eng',
    'es': 'spa',
    'fr': 'fre',
    'de': 'ger',
    'it': 'ita',
    'ja': 'jpn',
    'ko': 'kor',
    'zh': 'chi',
    'ru': 'rus',
  };
  return map[code] || 'pob';
}

/**
 * Pesquisa legendas no OpenSubtitles.com via backend Rust
 */
export async function searchOpenSubtitles({
  query,
  imdbId,
  tmdbId,
  seasonNumber,
  episodeNumber,
  parentImdbId,
  parentTmdbId,
  language,
}) {
  return invoke('search_opensubtitles', {
    params: {
      query: query || null,
      imdb_id: imdbId ? String(imdbId) : null,
      tmdb_id: tmdbId ? Number(tmdbId) : null,
      season_number: seasonNumber !== undefined && seasonNumber !== null ? Number(seasonNumber) : null,
      episode_number: episodeNumber !== undefined && episodeNumber !== null ? Number(episodeNumber) : null,
      parent_imdb_id: parentImdbId ? String(parentImdbId) : null,
      parent_tmdb_id: parentTmdbId ? Number(parentTmdbId) : null,
      language: language || null,
    },
  });
}

/**
 * Normaliza uma string para comparação de tokens (letras minúsculas e separadores)
 */
function tokenize(str) {
  if (!str) return [];
  return str
    .toLowerCase()
    .replace(/[._\-+()\[\]]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Calcula a compatibilidade entre uma legenda retornada e o arquivo de vídeo original
 */
export function calculateSubtitleCompatibility(sub, targetFileName, videoStream) {
  const fileTokens = tokenize(targetFileName);
  const subTokens = new Set([
    ...tokenize(sub.release),
    ...tokenize(sub.file_name),
  ]);

  let score = 0;
  const matchedTokens = [];

  // 1. Resolução
  const resolutions = ['2160p', '4k', 'uhd', '1080p', '1080i', '720p', '480p'];
  for (const res of resolutions) {
    if (fileTokens.includes(res) && subTokens.has(res)) {
      score += 25;
      matchedTokens.push(res.toUpperCase());
      break;
    }
  }

  // Se o arquivo tiver resolução detectada no videoStream (ex: Width 1920 -> 1080p)
  if (videoStream && !matchedTokens.some((t) => resolutions.includes(t.toLowerCase()))) {
    const width = videoStream.Width || 0;
    const height = videoStream.Height || 0;
    let streamRes = null;
    if (width >= 3800 || height >= 2000) streamRes = ['2160p', '4k'];
    else if (width >= 1900 || height >= 1000) streamRes = ['1080p'];
    else if (width >= 1200 || height >= 700) streamRes = ['720p'];

    if (streamRes && streamRes.some((r) => subTokens.has(r))) {
      score += 20;
      matchedTokens.push(streamRes[0].toUpperCase());
    }
  }

  // 2. Fonte (Source / Rip)
  const sources = [
    { keys: ['bluray', 'blu-ray', 'bdrip', 'brrip'], label: 'Blu-Ray' },
    { keys: ['web-dl', 'webdl', 'web-rip', 'webrip'], label: 'WEB-DL' },
    { keys: ['hdtv'], label: 'HDTV' },
    { keys: ['dvdrip', 'dvd'], label: 'DVDRip' },
    { keys: ['remux'], label: 'REMUX' },
  ];

  for (const src of sources) {
    const fileHas = src.keys.some((k) => fileTokens.includes(k));
    const subHas = src.keys.some((k) => subTokens.has(k));
    if (fileHas && subHas) {
      score += 30;
      matchedTokens.push(src.label);
      break;
    }
  }

  // 3. Codec
  const codecs = ['x264', 'h264', 'x265', 'h265', 'hevc', '10bit'];
  for (const c of codecs) {
    if (fileTokens.includes(c) && subTokens.has(c)) {
      score += 15;
      matchedTokens.push(c.toUpperCase());
      break;
    }
  }

  // 4. Release Group (geralmente o último token antes da extensão)
  if (fileTokens.length > 2) {
    const candidateGroup = fileTokens[fileTokens.length - 1];
    if (candidateGroup.length >= 3 && subTokens.has(candidateGroup)) {
      score += 35;
      matchedTokens.push(candidateGroup.toUpperCase());
    }
  }

  // 5. FPS
  if (sub.fps && videoStream) {
    const fileFps = videoStream.RealFrameRate || videoStream.AverageFrameRate;
    if (fileFps && Math.abs(Number(fileFps) - Number(sub.fps)) < 0.05) {
      score += 15;
      matchedTokens.push(`${sub.fps} fps`);
    }
  }

  // 6. Reputação e downloads
  if (sub.from_trusted) score += 8;
  if ((sub.download_count || 0) > 100) score += 5;
  if ((sub.ratings || 0) >= 8.0) score += 5;

  // 7. Penalidades
  if (sub.machine_translated || sub.ai_translated) score -= 25;

  let level = 'standard';
  let badgeLabel = 'Compatibilidade Padrão';

  if (score >= 45) {
    level = 'high';
    badgeLabel = 'Alta Compatibilidade';
  } else if (score >= 20) {
    level = 'medium';
    badgeLabel = 'Compatível';
  }

  return {
    score,
    level,
    badgeLabel,
    matchedTokens: Array.from(new Set(matchedTokens)),
  };
}

