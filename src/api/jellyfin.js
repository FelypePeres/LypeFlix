// src/api/jellyfin.js

const SERVER_URL_KEY = 'jellyfin_server_url';

// Registro em memória de versão de imagens por itemId para forçar atualização imediata (cache-busting) sem reiniciar o app
const imageCacheBusterMap = new Map();

// Registro em memória de URLs de imagens já decodificadas/carregadas na sessão atual
// Limite seguro de 5.000 entradas para evitar vazamento de memória em longas sessões de navegação
const MAX_LOADED_IMAGE_URLS = 5000;
const loadedImageUrls = new Set();

export function markImageLoaded(url) {
  if (!url || typeof url !== 'string') return;
  const cleanUrl = url.trim();
  if (!cleanUrl) return;

  if (loadedImageUrls.size >= MAX_LOADED_IMAGE_URLS && !loadedImageUrls.has(cleanUrl)) {
    const oldest = loadedImageUrls.values().next().value;
    if (oldest !== undefined) {
      loadedImageUrls.delete(oldest);
    }
  }
  loadedImageUrls.add(cleanUrl);
}

export function isImageLoaded(url) {
  if (!url || typeof url !== 'string') return false;
  return loadedImageUrls.has(url.trim());
}

export function bumpImageCacheBuster(itemId) {
  if (!itemId) return Date.now();
  const ts = Date.now();
  imageCacheBusterMap.set(itemId, ts);

  // Remove do registro em memória de imagens carregadas qualquer URL associada a este itemId
  const itemPattern = `/Items/${itemId}/Images/`;
  for (const url of loadedImageUrls) {
    if (url.includes(itemPattern)) {
      loadedImageUrls.delete(url);
    }
  }

  return ts;
}

export function getImageVersion(itemId) {
  return imageCacheBusterMap.get(itemId) || 0;
}

// Presets padronizados de dimensionamento e qualidade para garantir cache-hits consistentes
export const IMAGE_PRESETS = Object.freeze({
  poster: {
    fillWidth: 360,
    fillHeight: 540,
    quality: 85,
  },
  movieNightPoster: {
    maxWidth: 720,
    maxHeight: 900,
    quality: 88,
  },
  backdrop: {
    maxWidth: 1920,
    quality: 85,
  },
  landscapeCard: {
    fillWidth: 640,
    fillHeight: 360,
    quality: 85,
  },
  episode: {
    fillWidth: 640,
    fillHeight: 360,
    quality: 85,
  },
  logo: {
    maxWidth: 800,
    quality: 90,
  },
});

// Campos recomendados para incluir ImageTags e referências de imagens herdadas nas consultas do Jellyfin
export const IMAGE_FIELDS =
  'ImageTags,BackdropImageTags,ParentBackdropImageTags,ParentBackdropItemId,ParentLogoImageTag,ParentLogoItemId,SeriesPrimaryImageTag';

// Campos adicionais usados para acompanhar preparação de títulos recém-importados
export const PREPARATION_FIELDS = 'DateCreated,RecursiveItemCount,ChildCount';

/**
 * Gera uma URL determinística e otimizada para imagens do Jellyfin.
 * Resolve automaticamente IDs alvo, ImageTags (com herança de séries/episódios),
 * dimensões padronizadas por presets e controle de cache-busting.
 *
 * @param {Object} item Objeto do item retornado pelo Jellyfin
 * @param {Object|string} options Opções de configuração ou nome do preset/tipo
 * @returns {string} URL da imagem ou string vazia caso o item seja inválido
 */
export function getItemImageUrl(item, options = {}) {
  if (!item || !item.Id) return '';

  let opts = {};
  if (typeof options === 'string') {
    if (IMAGE_PRESETS[options]) {
      opts = { preset: options };
    } else if (['Primary', 'Backdrop', 'Logo'].includes(options)) {
      opts = { type: options };
    } else {
      opts = { preset: options };
    }
  } else if (options && typeof options === 'object') {
    opts = options;
  }

  const rawType = opts.type || (opts.preset === 'backdrop' ? 'Backdrop' : opts.preset === 'logo' ? 'Logo' : 'Primary');
  const index = typeof opts.index === 'number' && opts.index >= 0 ? opts.index : 0;

  let targetId = item.Id;
  let resolvedType = rawType;
  let tag = null;

  if (rawType === 'Primary') {
    resolvedType = 'Primary';
    targetId = item.Id;
    tag = item.ImageTags?.Primary || null;

    // Fallback para episódios/temporadas que não possuem Primary próprio mas herdam da série
    if (!tag && item.SeriesId && item.SeriesPrimaryImageTag) {
      targetId = item.SeriesId;
      tag = item.SeriesPrimaryImageTag;
    }
  } else if (rawType === 'Backdrop') {
    resolvedType = 'Backdrop';

    if (Array.isArray(item.BackdropImageTags) && item.BackdropImageTags.length > 0) {
      targetId = item.Id;
      tag = item.BackdropImageTags[index] || item.BackdropImageTags[0] || null;
    } else if (item.ImageTags?.Backdrop) {
      targetId = item.Id;
      tag = item.ImageTags.Backdrop;
    } else if (
      item.ParentBackdropItemId &&
      Array.isArray(item.ParentBackdropImageTags) &&
      item.ParentBackdropImageTags.length > 0
    ) {
      targetId = item.ParentBackdropItemId;
      tag = item.ParentBackdropImageTags[index] || item.ParentBackdropImageTags[0] || null;
    } else if (
      item.Type === 'Episode' &&
      (opts.preset === 'landscapeCard' || opts.preset === 'episode' || !opts.preset) &&
      item.ImageTags?.Primary
    ) {
      // Otimização Crítica contra 404: Episódios quase nunca possuem Backdrop próprio no Jellyfin,
      // mas contêm miniatura 16:9 em Primary.
      targetId = item.Id;
      resolvedType = 'Primary';
      tag = item.ImageTags.Primary;
    } else {
      targetId = item.ParentBackdropItemId || item.SeriesId || item.Id;
      tag = null;
    }
  } else if (rawType === 'Logo') {
    resolvedType = 'Logo';

    if (item.ImageTags?.Logo) {
      targetId = item.Id;
      tag = item.ImageTags.Logo;
    } else if (item.ParentLogoItemId && item.ParentLogoImageTag) {
      targetId = item.ParentLogoItemId;
      tag = item.ParentLogoImageTag;
    } else {
      targetId = item.ParentLogoItemId || item.SeriesId || item.Id;
      tag = null;
    }
  }

  // Resolução de dimensões e qualidade
  const defaultPreset =
    rawType === 'Backdrop' ? IMAGE_PRESETS.backdrop : rawType === 'Logo' ? IMAGE_PRESETS.logo : IMAGE_PRESETS.poster;
  const presetDef = opts.preset && IMAGE_PRESETS[opts.preset] ? IMAGE_PRESETS[opts.preset] : defaultPreset;

  const fillWidth = opts.fillWidth !== undefined ? opts.fillWidth : presetDef.fillWidth;
  const fillHeight = opts.fillHeight !== undefined ? opts.fillHeight : presetDef.fillHeight;
  const maxWidth = opts.maxWidth !== undefined ? opts.maxWidth : presetDef.maxWidth;
  const maxHeight = opts.maxHeight !== undefined ? opts.maxHeight : presetDef.maxHeight;
  const quality = opts.quality !== undefined ? opts.quality : (presetDef.quality || 85);

  // Construção determinística dos parâmetros de busca
  const params = [];
  if (tag) {
    params.push(['tag', tag]);
  }
  if (fillWidth !== undefined && fillWidth !== null) {
    params.push(['fillWidth', String(fillWidth)]);
  }
  if (fillHeight !== undefined && fillHeight !== null) {
    params.push(['fillHeight', String(fillHeight)]);
  }
  if (maxWidth !== undefined && maxWidth !== null) {
    params.push(['maxWidth', String(maxWidth)]);
  }
  if (maxHeight !== undefined && maxHeight !== null) {
    params.push(['maxHeight', String(maxHeight)]);
  }
  if (quality !== undefined && quality !== null) {
    params.push(['quality', String(quality)]);
  }

  const imgVer = getImageVersion(targetId) || getImageVersion(item.Id);
  if (imgVer) {
    params.push(['_v', String(imgVer)]);
  }

  const queryString = params
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const indexSegment = resolvedType === 'Backdrop' && index > 0 ? `/${index}` : '';
  const serverUrl = getServerUrl();

  return `${serverUrl}/Items/${targetId}/Images/${resolvedType}${indexSegment}${queryString ? `?${queryString}` : ''}`;
}

// Retorna a URL salva no localStorage (sem barra no final)
export function getServerUrl() {
  const url = localStorage.getItem(SERVER_URL_KEY) || '';
  return url.replace(/\/+$/, '');
}

// Formata e salva a URL do servidor (com protocolo e porta)
export function setServerUrl(rawHost, rawPort = '') {
  let formatted = rawHost.trim();
  if (!formatted) return '';

  // Adiciona http:// caso o usuário digite apenas o IP
  if (!/^https?:\/\//i.test(formatted)) {
    formatted = `http://${formatted}`;
  }

  // Remove barras extras no final
  formatted = formatted.replace(/\/+$/, '');

  // Se o usuário preencheu o campo de porta separado e não digitou a porta junto do IP
  const cleanPort = String(rawPort).trim();
  const hasPortInUrl = /:\d+$/.test(formatted);
  if (cleanPort && !hasPortInUrl) {
    formatted = `${formatted}:${cleanPort}`;
  }

  localStorage.setItem(SERVER_URL_KEY, formatted);
  return formatted;
}

const DEVICE_ID_KEY = 'lypeflix_device_id';

export function getOrCreateDeviceId() {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? `lypeflix-${crypto.randomUUID()}`
        : `lypeflix-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

// Limpa o servidor salvo (para trocar de IP)
export function clearServerUrl() {
  localStorage.removeItem(SERVER_URL_KEY);
  localStorage.removeItem('jellyfin_token');
  localStorage.removeItem('jellyfin_user_id');
  localStorage.removeItem('lypeflix_pending_playback_sync');
  if (typeof sessionStorage !== 'undefined') {
    sessionStorage.clear();
  }
  loadedImageUrls.clear();
  imageCacheBusterMap.clear();
}

export async function logoutAndClearSession({ keepServerUrl = false } = {}) {
  const serverUrl = getServerUrl();
  const token = localStorage.getItem('jellyfin_token');
  if (serverUrl && token) {
    try {
      await fetch(`${serverUrl}/Sessions/Logout`, {
        method: 'POST',
        headers: { 'X-Emby-Authorization': getAuthHeader() },
      });
    } catch {
      // Prossegue com a limpeza local mesmo se o servidor estiver offline
    }
  }
  if (!keepServerUrl) {
    localStorage.removeItem(SERVER_URL_KEY);
  }
  localStorage.removeItem('jellyfin_token');
  localStorage.removeItem('jellyfin_user_id');
  localStorage.removeItem('lypeflix_pending_playback_sync');
  if (typeof sessionStorage !== 'undefined') {
    sessionStorage.clear();
  }
  loadedImageUrls.clear();
  imageCacheBusterMap.clear();
}

// Cabeçalho padrão de autenticação do Jellyfin
export function getAuthHeader() {
  const token = localStorage.getItem('jellyfin_token');
  const deviceId = getOrCreateDeviceId();
  return `MediaBrowser Client="LypeFlix", Device="Windows PC", DeviceId="${deviceId}", Version="0.1.0"${
    token ? `, Token="${token}"` : ''
  }`;
}

// Busca autenticada usando sempre a URL centralizada
export async function fetchWithAuth(endpoint, options = {}) {
  const serverUrl = getServerUrl();
  if (!serverUrl) {
    throw new Error('URL do servidor não configurada.');
  }

  const response = await fetch(`${serverUrl}${endpoint}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Emby-Authorization': getAuthHeader(),
      ...(options.headers || {}),
    },
  });

  if (!response.ok) {
    throw new Error(`Erro HTTP: ${response.status}`);
  }

  if (response.status === 204) {
    return null;
  }

  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

// Controle de requisições pendentes e deduplicação
const PENDING_PLAYBACK_SYNC_KEY = 'lypeflix_pending_playback_sync';
const activeSyncRequests = new Set();
const activeToggleRequests = new Set();

// Marca manualmente um item (filme, episódio, série ou temporada) como assistido no Jellyfin
export async function markItemPlayed(itemId, userId) {
  if (!itemId) return null;
  const resolvedUserId = userId || localStorage.getItem('jellyfin_user_id');
  if (!resolvedUserId) throw new Error('Usuário não autenticado.');

  const res = await fetchWithAuth(`/Users/${resolvedUserId}/PlayedItems/${itemId}`, {
    method: 'POST',
  });
  return res || { Played: true, PlaybackPositionTicks: 0 };
}

// Marca manualmente um item como NÃO assistido no Jellyfin preservando a posição de reprodução
export async function markItemUnplayed(itemId, userId, playbackPositionTicks) {
  if (!itemId) return null;
  const resolvedUserId = userId || localStorage.getItem('jellyfin_user_id');
  if (!resolvedUserId) throw new Error('Usuário não autenticado.');

  let positionTicks = playbackPositionTicks;
  if (positionTicks === undefined || positionTicks === null) {
    try {
      const currentItem = await fetchWithAuth(`/Users/${resolvedUserId}/Items/${itemId}`);
      positionTicks = currentItem?.UserData?.PlaybackPositionTicks || 0;
    } catch {
      positionTicks = 0;
    }
  }

  const res = await fetchWithAuth(`/Users/${resolvedUserId}/Items/${itemId}/UserData`, {
    method: 'POST',
    body: JSON.stringify({
      Played: false,
      PlaybackPositionTicks: positionTicks,
    }),
  });
  return res || { Played: false, PlaybackPositionTicks: positionTicks };
}

// Alterna o estado de assistido com proteção contra requisições concorrentes duplicadas
export async function toggleItemPlayed(itemId, currentlyPlayed, userId, playbackPositionTicks) {
  if (!itemId) return null;
  const toggleKey = `${itemId}`;
  if (activeToggleRequests.has(toggleKey)) {
    return null;
  }
  activeToggleRequests.add(toggleKey);

  try {
    const resolvedUserId = userId || localStorage.getItem('jellyfin_user_id');
    if (currentlyPlayed) {
      return await markItemUnplayed(itemId, resolvedUserId, playbackPositionTicks);
    } else {
      return await markItemPlayed(itemId, resolvedUserId);
    }
  } finally {
    activeToggleRequests.delete(toggleKey);
  }
}

// Notifica o Jellyfin sobre o início da reprodução de uma mídia
export async function reportPlaybackStart(itemId, startSeconds = 0) {
  if (!itemId) return;
  const startTicks = Math.floor(Math.max(0, startSeconds || 0) * 10000000);
  try {
    await fetchWithAuth('/Sessions/Playing', {
      method: 'POST',
      body: JSON.stringify({
        ItemId: itemId,
        PositionTicks: startTicks,
        IsPaused: false,
        PlayMethod: 'DirectPlay',
      }),
    });
  } catch (e) {
    console.error('Erro ao reportar início da sessão no Jellyfin:', e);
  }
}

function getPendingSyncs() {
  try {
    const raw = localStorage.getItem(PENDING_PLAYBACK_SYNC_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function savePendingSync(item) {
  try {
    const current = getPendingSyncs().filter((p) => p.itemId !== item.itemId);
    current.push(item);
    localStorage.setItem(PENDING_PLAYBACK_SYNC_KEY, JSON.stringify(current));
  } catch (e) {
    console.error('Erro ao salvar pendência de sincronização:', e);
  }
}

// Reprocessa requisições de conclusão/progresso que falharam anteriormente por queda de rede
export async function flushPendingPlaybackSync() {
  const pending = getPendingSyncs();
  if (!pending.length) return;

  const remaining = [];
  for (const item of pending) {
    try {
      await syncPlaybackProgress(item);
    } catch {
      remaining.push(item);
    }
  }

  try {
    if (remaining.length) {
      localStorage.setItem(PENDING_PLAYBACK_SYNC_KEY, JSON.stringify(remaining));
    } else {
      localStorage.removeItem(PENDING_PLAYBACK_SYNC_KEY);
    }
  } catch {}
}

// Sincroniza progresso e término de reprodução respeitando as regras nativas do Jellyfin
export async function syncPlaybackProgress({
  itemId,
  userId,
  seconds,
  runtimeTicks,
  wasAlreadyPlayed = false,
}) {
  if (!itemId || typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }

  const syncKey = `${itemId}`;
  if (activeSyncRequests.has(syncKey)) {
    return null;
  }
  activeSyncRequests.add(syncKey);

  const resolvedUserId = userId || localStorage.getItem('jellyfin_user_id');
  const ticks = Math.floor(seconds * 10000000);
  const isFinished = runtimeTicks ? ticks >= runtimeTicks * 0.92 : false;
  const finalTicks = isFinished ? 0 : ticks;

  try {
    // 1. Notifica /Sessions/Playing/Progress
    try {
      await fetchWithAuth('/Sessions/Playing/Progress', {
        method: 'POST',
        body: JSON.stringify({
          ItemId: itemId,
          PositionTicks: finalTicks,
          IsPaused: false,
          PlayMethod: 'DirectPlay',
        }),
      });
    } catch (e) {
      console.warn('Erro ao atualizar /Sessions/Playing/Progress:', e);
    }

    // 2. Notifica /Sessions/Playing/Stopped para que o Jellyfin aplique os limites mínimo/máximo de retomada e preserve Played
    if (isFinished) {
      try {
        await fetchWithAuth('/Sessions/Playing/Stopped', {
          method: 'POST',
          body: JSON.stringify({
            ItemId: itemId,
            PositionTicks: finalTicks,
          }),
        });
      } catch (e) {
        console.warn('Erro ao atualizar /Sessions/Playing/Stopped:', e);
      }

      // 3. Conclusão: marca nativamente via PlayedItems no Jellyfin (zera posição e incrementa play count)
      await markItemPlayed(itemId, resolvedUserId);
    } else {
      await fetchWithAuth('/Sessions/Playing/Stopped', {
        method: 'POST',
        body: JSON.stringify({
          ItemId: itemId,
          PositionTicks: finalTicks,
        }),
      });
    }

    return { isFinished, finalTicks };
  } catch (err) {
    console.error('Falha de comunicação ao sincronizar progresso com Jellyfin:', err);
    savePendingSync({
      itemId,
      userId: resolvedUserId,
      seconds,
      runtimeTicks,
      wasAlreadyPlayed,
      timestamp: Date.now(),
    });
    return null;
  } finally {
    activeSyncRequests.delete(syncKey);
  }
}

// Busca contadores de mídia (Filmes, Séries, Episódios, Coleções)
export async function getItemCounts(userId) {
  const query = userId ? `?userId=${userId}` : '';
  return fetchWithAuth(`/Items/Counts${query}`);
}

// Busca informações do servidor (tenta /System/Info completo e faz fallback para /System/Info/Public)
export async function getSystemInfo() {
  try {
    return await fetchWithAuth('/System/Info');
  } catch {
    return await fetchWithAuth('/System/Info/Public');
  }
}

// Busca as bibliotecas (Views) do usuário para identificar IDs de Filmes e Séries
export async function getUserLibraries(userId) {
  if (userId) {
    try {
      const data = await fetchWithAuth(`/Users/${userId}/Views`);
      if (data && Array.isArray(data.Items)) {
        return data.Items;
      }
    } catch (err) {
      console.warn('Fallback para VirtualFolders:', err);
    }
  }
  const folders = await fetchWithAuth('/Library/VirtualFolders');
  if (Array.isArray(folders)) {
    return folders.map((f) => ({
      Id: f.ItemId,
      Name: f.Name,
      CollectionType: f.CollectionType,
    }));
  }
  return [];
}

// Atualiza todas as bibliotecas do servidor
export async function refreshAllLibraries() {
  return fetchWithAuth('/Library/Refresh', { method: 'POST' });
}

// Atualiza uma biblioteca específica pelo ID
export async function refreshLibraryById(libraryId) {
  return fetchWithAuth(
    `/Items/${libraryId}/Refresh?Recursive=true&ImageRefreshMode=Default&MetadataRefreshMode=Default&ReplaceAllImages=false&ReplaceAllMetadata=false`,
    { method: 'POST' }
  );
}

// Reinicia o servidor Jellyfin
export async function restartServer() {
  return fetchWithAuth('/System/Restart', { method: 'POST' });
}

// Desliga (encerra) o servidor Jellyfin
export async function shutdownServer() {
  return fetchWithAuth('/System/Shutdown', { method: 'POST' });
}

// Envia (adiciona) um novo arquivo de legenda para um filme/episódio no Jellyfin
export async function uploadSubtitle(itemId, { language, format, isForced = false, isHearingImpaired = false, data }) {
  const cleanFormat = (format || 'srt').toLowerCase().replace(/^\.+/, '');
  const finalFormat = cleanFormat === 'subrip' ? 'srt' : cleanFormat;

  return fetchWithAuth(`/Videos/${itemId}/Subtitles`, {
    method: 'POST',
    body: JSON.stringify({
      Language: language,
      Format: finalFormat,
      IsForced: Boolean(isForced),
      IsHearingImpaired: Boolean(isHearingImpaired),
      Data: data,
    }),
  });
}

/**
 * Consulta os detalhes completos e atualizados de um item (filme ou episódio) com MediaStreams
 */
export async function fetchItemFullDetails(itemId) {
  const userId = localStorage.getItem('jellyfin_user_id');
  const endpoint = userId
    ? `/Users/${userId}/Items/${itemId}?Fields=MediaSources,MediaStreams,Chapters,Path,Genres,Overview,UserData,ParentId,SeriesId,People,ProviderIds&_t=${Date.now()}`
    : `/Items/${itemId}?Fields=MediaSources,MediaStreams,ProviderIds&_t=${Date.now()}`;
  return fetchWithAuth(endpoint);
}

/**
 * Aguarda e confirma se o Jellyfin registrou a nova stream de legenda na mídia
 * Realiza sondagens com pequenos intervalos para sincronizar com o salvamento assíncrono do servidor
 */
export async function verifySubtitleStreamRegistered(
  itemId,
  prevExternalCount = 0,
  expectedLang = null,
  maxAttempts = 5
) {
  const delays = [800, 1200, 1600, 2000, 2500];
  const userId = localStorage.getItem('jellyfin_user_id');

  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((res) => setTimeout(res, delays[i] || 1500));

    // A partir da 2ª tentativa, cutuca o endpoint PlaybackInfo para forçar o Jellyfin a re-inspecionar a pasta
    if (i >= 1) {
      try {
        await fetchWithAuth(`/Items/${itemId}/PlaybackInfo?userId=${userId || ''}`, {
          method: 'POST',
          body: JSON.stringify({ DeviceProfile: {} }),
        });
      } catch {
        // Fallback silencioso caso PlaybackInfo requeira parâmetros adicionais
      }
    }

    try {
      const itemData = await fetchItemFullDetails(itemId);
      if (itemData) {
        const mediaSource = itemData.MediaSources?.[0];
        const externalSubs = (mediaSource?.MediaStreams || []).filter(
          (s) => s.Type === 'Subtitle' && s.IsExternal
        );

        const hasIncreased = externalSubs.length > prevExternalCount;
        const hasMatchingLang = expectedLang
          ? externalSubs.some((s) => {
              const l = (s.Language || '').toLowerCase();
              return l === expectedLang.toLowerCase() || (expectedLang === 'pob' && (l === 'por' || l === 'pt-br'));
            })
          : false;

        if (hasIncreased || (prevExternalCount === 0 && hasMatchingLang)) {
          return { verified: true, itemData, externalSubs };
        }
      }
    } catch (err) {
      console.warn(`Tentativa ${i + 1} de verificação de legenda:`, err);
    }
  }

  try {
    const itemData = await fetchItemFullDetails(itemId);
    const mediaSource = itemData?.MediaSources?.[0];
    const externalSubs = (mediaSource?.MediaStreams || []).filter(
      (s) => s.Type === 'Subtitle' && s.IsExternal
    );
    const hasIncreased = externalSubs.length > prevExternalCount;
    return { verified: hasIncreased, itemData, externalSubs };
  } catch {
    return { verified: false, itemData: null, externalSubs: [] };
  }
}

// Remove uma legenda existente de um filme/episódio pelo índice da stream
export async function deleteSubtitle(itemId, subtitleIndex) {
  return fetchWithAuth(`/Videos/${itemId}/Subtitles/${subtitleIndex}`, {
    method: 'DELETE',
  });
}

// Pesquisa legendas remotas configuradas no servidor Jellyfin (ex: OpenSubtitles)
export async function searchRemoteSubtitles(itemId, language = 'por') {
  return fetchWithAuth(`/Items/${itemId}/RemoteSearch/Subtitles/${encodeURIComponent(language)}`);
}

// Baixa e instala uma legenda remota encontrada pelo ID
export async function downloadRemoteSubtitle(itemId, subtitleId) {
  return fetchWithAuth(`/Items/${itemId}/RemoteSearch/Subtitles/${encodeURIComponent(subtitleId)}`, {
    method: 'POST',
  });
}

// ============================================================================
// GERENCIAMENTO E BUSCA REMOTA DE IMAGENS (Pôster, Logo, Miniatura, Backdrop)
// ============================================================================

// Lista todas as imagens ativas associadas a um item (tipo, índice, resolução, tag)
export async function getItemImages(itemId) {
  return fetchWithAuth(`/Items/${itemId}/Images?_t=${Date.now()}`);
}

// Remove uma imagem ativa de um item (suporta índice para múltiplos Backdrops)
export async function deleteItemImage(itemId, imageType, imageIndex = null) {
  const hasIndex = imageIndex !== null && imageIndex !== undefined && imageType === 'Backdrop';
  const endpoint = hasIndex
    ? `/Items/${itemId}/Images/${encodeURIComponent(imageType)}/${imageIndex}`
    : `/Items/${itemId}/Images/${encodeURIComponent(imageType)}`;
  const res = await fetchWithAuth(endpoint, { method: 'DELETE' });
  bumpImageCacheBuster(itemId);
  return res;
}

// Reordena o índice de uma imagem de fundo (Backdrop)
export async function moveBackdropImageIndex(itemId, currentIndex, newIndex) {
  const res = await fetchWithAuth(
    `/Items/${itemId}/Images/Backdrop/${currentIndex}/Index?newIndex=${newIndex}`,
    { method: 'POST' }
  );
  bumpImageCacheBuster(itemId);
  return res;
}

// Envia (upload local em Base64) uma nova imagem para um item no Jellyfin
export async function uploadItemImage(itemId, imageType, base64Data, mimeType = 'image/jpeg') {
  const serverUrl = getServerUrl();
  if (!serverUrl) throw new Error('URL do servidor não configurada.');

  const response = await fetch(`${serverUrl}/Items/${itemId}/Images/${encodeURIComponent(imageType)}`, {
    method: 'POST',
    headers: {
      'Content-Type': mimeType || 'image/jpeg',
      'X-Emby-Authorization': getAuthHeader(),
    },
    body: base64Data,
  });

  if (!response.ok) {
    throw new Error(`Erro HTTP ao enviar imagem: ${response.status}`);
  }
  bumpImageCacheBuster(itemId);
  return true;
}

// Lista os provedores de imagens remotas habilitados para o item (ex: TheMovieDb, Fanart, TheTVDB, OMDb)
export async function getRemoteImageProviders(itemId) {
  try {
    const data = await fetchWithAuth(`/Items/${itemId}/RemoteImages/Providers`);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

// Pesquisa imagens remotas na internet para o filme/série
export async function searchRemoteImages(
  itemId,
  { type = 'Primary', startIndex = 0, limit = 30, providerName = '', includeAllLanguages = false } = {}
) {
  const params = new URLSearchParams();
  if (type) params.set('type', type);
  params.set('startIndex', String(startIndex));
  params.set('limit', String(limit));
  params.set('IncludeAllLanguages', includeAllLanguages ? 'true' : 'false');
  if (providerName) {
    params.set('providerName', providerName);
  }
  return fetchWithAuth(`/Items/${itemId}/RemoteImages?${params.toString()}`);
}

// Baixa e aplica uma imagem remota escolhida diretamente no servidor Jellyfin
export async function downloadRemoteImage(itemId, { type, imageUrl, providerName }) {
  const params = new URLSearchParams();
  params.set('type', type);
  params.set('imageUrl', imageUrl);
  if (providerName) {
    params.set('providerName', providerName);
  }
  const res = await fetchWithAuth(`/Items/${itemId}/RemoteImages/Download?${params.toString()}`, {
    method: 'POST',
  });
  bumpImageCacheBuster(itemId);
  return res;
}

// ============================================================================
// IDENTIFICAÇÃO E BUSCA REMOTA DE METADADOS (Identify / RemoteSearch)
// ============================================================================

// Pesquisa metadados remotos nos provedores (TheMovieDb, TheTVDB, IMDb, etc.) para identificar um filme/série
export async function searchRemoteMetadata(itemId, itemType, { name, year, imdbId, tmdbId } = {}) {
  const targetType = itemType === 'Series' ? 'Series' : 'Movie';

  const providerIds = {};
  if (imdbId && imdbId.trim()) {
    providerIds.Imdb = imdbId.trim();
  }
  if (tmdbId && tmdbId.trim()) {
    providerIds.Tmdb = tmdbId.trim();
  }

  const searchInfo = {
    Name: name ? name.trim() : undefined,
    Year: year && !isNaN(parseInt(year, 10)) ? parseInt(year, 10) : undefined,
    ProviderIds: providerIds,
  };

  const payload = {
    SearchInfo: searchInfo,
    ItemId: itemId,
    IncludeDisabledProviders: false,
  };

  const res = await fetchWithAuth(`/Items/RemoteSearch/${targetType}`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  return Array.isArray(res) ? res : [];
}

// Aplica a identificação escolhida ao item no servidor Jellyfin
export async function applyRemoteMetadata(itemId, selectedResult, { replaceAllImages = true } = {}) {
  const replaceStr = replaceAllImages ? 'true' : 'false';
  const endpoint = `/Items/RemoteSearch/Apply/${itemId}?ReplaceAllImages=${replaceStr}&replaceAllImages=${replaceStr}`;

  const res = await fetchWithAuth(endpoint, {
    method: 'POST',
    body: JSON.stringify(selectedResult),
  });

  bumpImageCacheBuster(itemId);
  return res;
}

// Consulta em lote apenas os itens especificados (usado para acompanhar títulos pendentes de preparação)
export async function fetchItemsByIds(userId, itemIds = [], extraFields = '') {
  const resolvedUserId = userId || localStorage.getItem('jellyfin_user_id');
  const uniqueIds = Array.from(new Set((itemIds || []).filter(Boolean)));
  if (!resolvedUserId || uniqueIds.length === 0) return [];

  const baseFields = [
    'PrimaryImageAspectRatio',
    'ProductionYear',
    'Genres',
    'CommunityRating',
    'Overview',
    'OfficialRating',
    'OriginalTitle',
    'SortName',
    'UserData',
    'RunTimeTicks',
    'MediaSources',
    'ProviderIds',
    PREPARATION_FIELDS,
    IMAGE_FIELDS,
    extraFields,
  ]
    .filter(Boolean)
    .join(',');

  const params = new URLSearchParams();
  params.set('Ids', uniqueIds.join(','));
  params.set('Fields', baseFields);
  params.set('_t', String(Date.now()));

  const data = await fetchWithAuth(`/Users/${resolvedUserId}/Items?${params.toString()}`);
  return Array.isArray(data?.Items) ? data.Items : [];
}

// Constrói a URL WebSocket autenticada do servidor Jellyfin (ws:// ou wss://)
export function buildJellyfinSocketUrl(serverUrl = null, token = null) {
  const resolvedServer = (serverUrl || getServerUrl() || '').replace(/\/+$/, '');
  const resolvedToken = token || (typeof localStorage !== 'undefined' ? localStorage.getItem('jellyfin_token') : '');
  if (!resolvedServer || !resolvedToken) return '';

  const wsBase = resolvedServer.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
  if (!/^wss?:\/\//i.test(wsBase)) return '';

  const params = new URLSearchParams();
  params.set('api_key', resolvedToken);
  params.set('deviceId', getOrCreateDeviceId());
  return `${wsBase}/socket?${params.toString()}`;
}


