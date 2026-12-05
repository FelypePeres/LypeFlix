// src/components/DetailsScreen.jsx
import { invoke } from '@tauri-apps/api/core';
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import {
  getServerUrl,
  getAuthHeader,
  getImageVersion,
  bumpImageCacheBuster,
  reportPlaybackStart,
  syncPlaybackProgress,
  markItemPlayed,
  markItemUnplayed,
  toggleItemPlayed,
  getItemImageUrl,
  isImageLoaded,
  markImageLoaded,
  IMAGE_FIELDS,
  PREPARATION_FIELDS,
} from '../api/jellyfin';
import {
  hasPlayableMedia,
  hasBackdropArtwork,
  mergeItemUpdate,
  reportSeriesEpisodesState,
  clearItemQueryError,
  subscribeLibraryChanged,
} from '../api/itemPreparation';
import useItemPreparation from '../hooks/useItemPreparation';
import useMyList from '../hooks/useMyList';
import PosterArtwork from './PosterArtwork';
import { MyListIcon } from './MyListCardButton';
import SubtitleModal from './SubtitleModal';
import ImageEditorModal from './ImageEditorModal';
import IdentifyModal from './IdentifyModal';
import MediaInfoModal from './MediaInfoModal';
import { clearGamepadFocus, focusElementSmooth } from '../hooks/useGamepadNavigation';
import { fetchOmdbRatings, getCachedOmdbRatingsSync, formatImdbVotes } from '../api/omdb';

const RELATED_PAGE_SIZE = 8;
const RELATED_MAX_ITEMS = 16;
const RELATED_FETCH_LIMIT = 24;

/**
 * Remove o próprio título aberto e duplicados mantendo a ordem original do Jellyfin.
 */
function sanitizeRelatedItems(items, currentId, maxCount = RELATED_MAX_ITEMS) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const seenIds = new Set();
  const result = [];
  for (const rel of items) {
    if (!rel || !rel.Id || rel.Id === currentId || seenIds.has(rel.Id)) continue;
    seenIds.add(rel.Id);
    result.push(rel);
    if (result.length >= maxCount) break;
  }
  return result;
}

export default function DetailsScreen({ item, onBack, onHome, onImagesChanged, onUserDataChanged }) {
  const SERVER_URL = getServerUrl();
  const token = localStorage.getItem('jellyfin_token');
  const userId = localStorage.getItem('jellyfin_user_id');
  const { isSaved, toggle: toggleMyList } = useMyList();
  const AUTH_HEADER = getAuthHeader();

  const [currentItem, setCurrentItem] = useState(item);
  const [fullItem, setFullItem] = useState(item);
  const [history, setHistory] = useState([]);
  const historyRef = useRef(history);
  useEffect(() => {
    historyRef.current = history;
  }, [history]);
  const restoredFromSnapshotRef = useRef(null);
  const activeItemIdRef = useRef(item?.Id);
  useEffect(() => {
    activeItemIdRef.current = currentItem?.Id;
  }, [currentItem?.Id]);
  const [logoError, setLogoError] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackError, setPlaybackError] = useState(null);

  // Avaliações externas (OMDb: IMDb & Rotten Tomatoes)
  const [externalRatings, setExternalRatings] = useState(null);
  const [ratingsLoading, setRatingsLoading] = useState(false);

  const [isContextMenuOpen, setIsContextMenuOpen] = useState(false);
  const [isSubtitleModalOpen, setIsSubtitleModalOpen] = useState(false);
  const [subtitleTargetItem, setSubtitleTargetItem] = useState(null);
  const [isImageEditorOpen, setIsImageEditorOpen] = useState(false);
  const [isIdentifyModalOpen, setIsIdentifyModalOpen] = useState(false);
  const [isMediaInfoModalOpen, setIsMediaInfoModalOpen] = useState(false);
  const [mediaInfoTargetItem, setMediaInfoTargetItem] = useState(null);
  const [isSynopsisTruncated, setIsSynopsisTruncated] = useState(false);
  const [truncatedSynopsisPrefix, setTruncatedSynopsisPrefix] = useState('');
  const [isSynopsisModalOpen, setIsSynopsisModalOpen] = useState(false);
  const [imageVersion, setImageVersion] = useState(() => getImageVersion(item?.Id));
  const [contextToast, setContextToast] = useState(null);

  const [seasons, setSeasons] = useState([]);
  const [episodes, setEpisodes] = useState([]);
  const [selectedSeason, setSelectedSeason] = useState('');
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState(null);
  const [episodesLoading, setEpisodesLoading] = useState(false);
  const [episodesError, setEpisodesError] = useState(null);
  const [backdropFailed, setBackdropFailed] = useState(false);
  
  const [epPage, setEpPage] = useState(0);
  
  const [relatedItems, setRelatedItems] = useState([]);
  const [relPage, setRelPage] = useState(0);
  
  const scrollRef = useRef(null);
  const synopsisRef = useRef(null);
  const synopsisMirrorRef = useRef(null);
  const synopsisMirrorTextRef = useRef(null);
  const synopsisMirrorBtnRef = useRef(null);
  const moreSynopsisBtnRef = useRef(null);
  const synopsisCloseBtnRef = useRef(null);
  const synopsisModalBodyRef = useRef(null);
  const wasSynopsisModalOpenRef = useRef(false);

  const synopsisText = (fullItem?.Overview || currentItem?.Overview || '').trim();
  const hasSynopsis = Boolean(synopsisText);

  const loadHistoricalItem = (entry) => {
    const targetItem = entry.item || entry;
    const targetId = targetItem.Id;
    activeItemIdRef.current = targetId;
    wasSynopsisModalOpenRef.current = false;
    setIsSynopsisModalOpen(false);

    if (entry.snapshot && entry.snapshot.fullItem && entry.snapshot.fullItem.Id === targetId) {
      const snap = entry.snapshot;
      restoredFromSnapshotRef.current = targetId;
      setCurrentItem(snap.fullItem);
      setFullItem(snap.fullItem);
      setSeasons(snap.seasons || []);
      setEpisodes(snap.episodes || []);
      setSelectedSeason(snap.selectedSeason || '');
      setEpPage(snap.epPage || 0);
      setRelatedItems(snap.relatedItems || []);
      setRelPage(snap.relPage || 0);
      setExternalRatings(snap.externalRatings || null);
      setRatingsLoading(false);
      setLogoError(false);
      setImageVersion(getImageVersion(targetId));
    } else {
      restoredFromSnapshotRef.current = null;
      setCurrentItem(targetItem);
      setFullItem(targetItem);
      setEpisodes([]);
      setSeasons([]);
      setSelectedSeason(entry.seasonId || '');
      setEpPage(0);
      setRelPage(0);
      setRelatedItems([]);
      setExternalRatings(null);
      setRatingsLoading(false);
      setLogoError(false);
      setImageVersion(getImageVersion(targetId));
    }

    if (scrollRef.current) {
      scrollRef.current.scrollTo({ top: 0, behavior: 'instant' });
    }
    clearGamepadFocus();
  };

  const handleBack = () => {
    const currentStack = historyRef.current;
    if (currentStack && currentStack.length > 0) {
      const prevEntry = currentStack[currentStack.length - 1];
      setHistory((prev) => prev.slice(0, prev.length - 1));
      loadHistoricalItem(prevEntry);
    } else {
      onBack();
    }
  };

  const handleHome = () => {
    setHistory([]);
    if (onHome) {
      onHome();
    } else {
      onBack();
    }
  };

  const handleBackRef = useRef(handleBack);
  useEffect(() => {
    handleBackRef.current = handleBack;
  });

  useEffect(() => {
    window.__LYPEFLIX_MPV_ACTIVE__ = isPlaying;
    return () => {
      window.__LYPEFLIX_MPV_ACTIVE__ = false;
    };
  }, [isPlaying]);

  useEffect(() => {
    if (!isPlaying) return;

    const handlePlayerKeys = (e) => {
      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        invoke('send_mpv_command', { command: 'QUIT' });
      } else if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        invoke('send_mpv_command', { command: 'PAUSE' });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        invoke('send_mpv_command', { command: 'SEEK_FWD' });
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        invoke('send_mpv_command', { command: 'SEEK_BACK' });
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        e.stopPropagation();
        invoke('send_mpv_command', { command: 'SKIP_INTRO' });
      } else if (e.ctrlKey && ['1', '2', '3', '4', '5', '6', '0', 'd', 'D'].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        const keyUpper = e.key.toUpperCase();
        invoke('send_mpv_command', { command: `ANIME4K_${keyUpper}` });
      }
    };

    window.addEventListener('keydown', handlePlayerKeys, true);
    return () => window.removeEventListener('keydown', handlePlayerKeys, true);
  }, [isPlaying]);

  // Suporte ao botão B do controle / tecla Escape na tela de detalhes (fecha modais em cascata ou volta no histórico)
  useEffect(() => {
    const handleGamepadBack = (e) => {
      if (isPlaying) return;
      if (isSynopsisModalOpen) {
        e.preventDefault();
        setIsSynopsisModalOpen(false);
      } else if (isMediaInfoModalOpen) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('lypeflix-mediainfo-back', { cancelable: true }));
      } else if (isIdentifyModalOpen) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('lypeflix-identify-back', { cancelable: true }));
      } else if (isImageEditorOpen) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('lypeflix-image-editor-back', { cancelable: true }));
      } else if (isSubtitleModalOpen) {
        e.preventDefault();
        const ev = new CustomEvent('lypeflix-subtitle-back', { cancelable: true });
        window.dispatchEvent(ev);
        if (!ev.defaultPrevented) {
          setIsSubtitleModalOpen(false);
          setSubtitleTargetItem(null);
        }
      } else if (isContextMenuOpen) {
        e.preventDefault();
        setIsContextMenuOpen(false);
      } else {
        e.preventDefault();
        handleBackRef.current();
      }
    };

    const handleEscapeKey = (e) => {
      if (isPlaying || isSynopsisModalOpen || isImageEditorOpen || isIdentifyModalOpen || isMediaInfoModalOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (isSubtitleModalOpen) {
          const ev = new CustomEvent('lypeflix-subtitle-back', { cancelable: true });
          window.dispatchEvent(ev);
          if (!ev.defaultPrevented) {
            setIsSubtitleModalOpen(false);
            setSubtitleTargetItem(null);
          }
        } else if (isContextMenuOpen) {
          setIsContextMenuOpen(false);
        } else {
          handleBackRef.current();
        }
      }
    };

    window.addEventListener('lypeflix-gamepad-back', handleGamepadBack);
    window.addEventListener('keydown', handleEscapeKey);
    return () => {
      window.removeEventListener('lypeflix-gamepad-back', handleGamepadBack);
      window.removeEventListener('keydown', handleEscapeKey);
    };
  }, [isPlaying, isSynopsisModalOpen, isImageEditorOpen, isSubtitleModalOpen, isContextMenuOpen, isIdentifyModalOpen, isMediaInfoModalOpen]);

  // Inicia a tela de detalhes de forma neutra (sem seleção fantasma no primeiro item ou episódio)
  useEffect(() => {
    clearGamepadFocus();
  }, [currentItem.Id, isContextMenuOpen, isSubtitleModalOpen, isImageEditorOpen, isIdentifyModalOpen, isMediaInfoModalOpen, selectedSeason]);

  // Garante fechamento do modal de sinopse ao trocar de título
  useEffect(() => {
    wasSynopsisModalOpenRef.current = false;
    setIsSynopsisModalOpen(false);
  }, [currentItem.Id]);

  // Detecta se a sinopse excede 4 linhas e calcula o corte exato para posicionar "MAIS" junto aos três pontos
  const checkSynopsisTruncation = useCallback(() => {
    const mirrorEl = synopsisMirrorRef.current;
    const mirrorTextEl = synopsisMirrorTextRef.current;
    const mirrorBtnEl = synopsisMirrorBtnRef.current;

    if (!mirrorEl || !mirrorTextEl || !mirrorBtnEl || !hasSynopsis) {
      setIsSynopsisTruncated(false);
      setTruncatedSynopsisPrefix('');
      return;
    }

    if (mirrorEl.clientWidth === 0) return;

    const computed = window.getComputedStyle(mirrorEl);
    const fontSize = parseFloat(computed.fontSize) || 20;
    const rawLineHeight = parseFloat(computed.lineHeight);
    const lineHeight = Number.isFinite(rawLineHeight) ? rawLineHeight : fontSize * 1.625;
    const maxHeight = lineHeight * 4 + 2;

    mirrorBtnEl.style.display = 'none';
    mirrorTextEl.textContent = synopsisText;

    if (mirrorEl.scrollHeight <= maxHeight) {
      mirrorTextEl.textContent = '';
      setIsSynopsisTruncated(false);
      setTruncatedSynopsisPrefix('');
      return;
    }

    mirrorBtnEl.style.display = 'inline-flex';

    let low = 0;
    let high = synopsisText.length;
    let best = 0;

    while (low <= high) {
      const mid = (low + high) >> 1;
      const candidate = synopsisText.slice(0, mid).replace(/[\s.]+$/, '');
      mirrorTextEl.textContent = `${candidate}...`;

      if (mirrorEl.scrollHeight <= maxHeight) {
        best = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    let cut = best;
    if (
      cut < synopsisText.length &&
      cut > 0 &&
      !/\s/.test(synopsisText[cut]) &&
      !/\s/.test(synopsisText[cut - 1])
    ) {
      const lastSpace = Math.max(
        synopsisText.lastIndexOf(' ', cut),
        synopsisText.lastIndexOf('\n', cut)
      );
      if (lastSpace > 0 && cut - lastSpace <= 24) {
        cut = lastSpace;
      }
    }

    const prefix = synopsisText.slice(0, cut).replace(/[\s.]+$/, '');
    mirrorTextEl.textContent = '';

    setIsSynopsisTruncated(true);
    setTruncatedSynopsisPrefix((prev) => (prev === prefix ? prev : prefix));
  }, [hasSynopsis, synopsisText]);

  useLayoutEffect(() => {
    checkSynopsisTruncation();
  }, [checkSynopsisTruncation, currentItem?.Id, fullItem?.Id, fullItem?.Overview]);

  useEffect(() => {
    const el = synopsisRef.current;
    if (!el) return;

    let rafId = null;
    const scheduleCheck = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        checkSynopsisTruncation();
      });
    };

    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(scheduleCheck);
      observer.observe(el);
      if (el.parentElement) {
        observer.observe(el.parentElement);
      }
    }

    window.addEventListener('resize', scheduleCheck);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(scheduleCheck).catch(() => {});
    }

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (observer) observer.disconnect();
      window.removeEventListener('resize', scheduleCheck);
    };
  }, [checkSynopsisTruncation, currentItem?.Id]);

  // Gerencia foco ao abrir/fechar o modal de sinopse e devolve foco ao botão "MAIS" ao fechar
  useEffect(() => {
    if (isSynopsisModalOpen) {
      wasSynopsisModalOpenRef.current = true;
      const rafId = requestAnimationFrame(() => {
        if (synopsisCloseBtnRef.current) {
          focusElementSmooth(synopsisCloseBtnRef.current, false);
        }
      });
      return () => cancelAnimationFrame(rafId);
    }

    if (wasSynopsisModalOpenRef.current) {
      wasSynopsisModalOpenRef.current = false;
      const rafId = requestAnimationFrame(() => {
        if (moreSynopsisBtnRef.current) {
          focusElementSmooth(moreSynopsisBtnRef.current, false);
        }
      });
      return () => cancelAnimationFrame(rafId);
    }
  }, [isSynopsisModalOpen]);

  // Isola teclado e rolagem dentro do modal de sinopse enquanto aberto
  useEffect(() => {
    if (!isSynopsisModalOpen || isPlaying) return;

    const handleModalKeyDown = (e) => {
      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        setIsSynopsisModalOpen(false);
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        if (synopsisCloseBtnRef.current) {
          focusElementSmooth(synopsisCloseBtnRef.current, false);
        }
        return;
      }

      const bodyEl = synopsisModalBodyRef.current;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        bodyEl?.scrollBy({ top: 72, behavior: 'smooth' });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        bodyEl?.scrollBy({ top: -72, behavior: 'smooth' });
      } else if (e.key === 'PageDown') {
        e.preventDefault();
        e.stopPropagation();
        bodyEl?.scrollBy({
          top: Math.max(160, Math.round((bodyEl.clientHeight || 300) * 0.8)),
          behavior: 'smooth',
        });
      } else if (e.key === 'PageUp') {
        e.preventDefault();
        e.stopPropagation();
        bodyEl?.scrollBy({
          top: -Math.max(160, Math.round((bodyEl.clientHeight || 300) * 0.8)),
          behavior: 'smooth',
        });
      } else if (e.key === 'Home') {
        e.preventDefault();
        e.stopPropagation();
        bodyEl?.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (e.key === 'End') {
        e.preventDefault();
        e.stopPropagation();
        bodyEl?.scrollTo({ top: bodyEl.scrollHeight, behavior: 'smooth' });
      }
    };

    window.addEventListener('keydown', handleModalKeyDown, true);
    return () => window.removeEventListener('keydown', handleModalKeyDown, true);
  }, [isSynopsisModalOpen, isPlaying]);

  // Extrai os tempos de início e fim de abertura (em segundos) a partir dos capítulos/marcadores do Jellyfin
  const extractIntroTimestamps = (mediaItem) => {
    const chapters = mediaItem?.Chapters;
    if (!Array.isArray(chapters) || chapters.length === 0) {
      return { introStart: null, introEnd: null };
    }

    const TICKS_PER_SEC = 10000000;

    // 1. Verifica marcadores explícitos (MarkerType === "IntroStart" e "IntroEnd")
    const startMarkerIdx = chapters.findIndex(
      (ch) => ch.MarkerType === 'IntroStart' || ch.Name === 'IntroStart'
    );
    const endMarkerIdx = chapters.findIndex(
      (ch) => ch.MarkerType === 'IntroEnd' || ch.Name === 'IntroEnd'
    );

    if (startMarkerIdx !== -1) {
      const startSec = (chapters[startMarkerIdx].StartPositionTicks || 0) / TICKS_PER_SEC;
      let endSec = null;

      if (endMarkerIdx !== -1 && endMarkerIdx > startMarkerIdx) {
        endSec = (chapters[endMarkerIdx].StartPositionTicks || 0) / TICKS_PER_SEC;
      } else if (chapters[startMarkerIdx].EndPositionTicks) {
        endSec = chapters[startMarkerIdx].EndPositionTicks / TICKS_PER_SEC;
      } else if (chapters[startMarkerIdx + 1]?.StartPositionTicks > chapters[startMarkerIdx].StartPositionTicks) {
        endSec = chapters[startMarkerIdx + 1].StartPositionTicks / TICKS_PER_SEC;
      }

      if (endSec !== null && endSec > startSec) {
        return { introStart: startSec, introEnd: endSec };
      }
    }

    // 2. Fallback: verifica capítulos nomeados via regex (/intro|opening|abertura|\bop\b/i)
    const introRegex = /intro|opening|abertura|\bop\b/i;
    const excludeRegex = /end|outro|ending|credits|encerramento/i;

    const chIdx = chapters.findIndex(
      (ch) => introRegex.test(ch.Name || '') && !excludeRegex.test(ch.Name || '')
    );

    if (chIdx !== -1) {
      const startSec = (chapters[chIdx].StartPositionTicks || 0) / TICKS_PER_SEC;
      let endSec = null;

      if (chapters[chIdx].EndPositionTicks) {
        endSec = chapters[chIdx].EndPositionTicks / TICKS_PER_SEC;
      } else if (chapters[chIdx + 1]?.StartPositionTicks > chapters[chIdx].StartPositionTicks) {
        endSec = chapters[chIdx + 1].StartPositionTicks / TICKS_PER_SEC;
      }

      if (endSec !== null && endSec > startSec) {
        return { introStart: startSec, introEnd: endSec };
      }
    }

    return { introStart: null, introEnd: null };
  };

  const fetchDetails = async ({ silent = false } = {}) => {
    const targetId = currentItem.Id;
    if (!silent) {
      setDetailsLoading(true);
      setDetailsError(null);
    }
    try {
      const response = await fetch(
        `${SERVER_URL}/Users/${userId}/Items/${targetId}?Fields=MediaSources,Chapters,Path,Genres,Overview,UserData,ParentId,SeriesId,People,ProviderIds,${PREPARATION_FIELDS},${IMAGE_FIELDS}`,
        {
          headers: { 'X-Emby-Authorization': AUTH_HEADER },
        }
      );
      if (!response.ok) {
        throw new Error(`Erro HTTP: ${response.status}`);
      }
      const data = await response.json();

      if (data && data.Id === targetId && activeItemIdRef.current === targetId) {
        setFullItem(data);
        setCurrentItem(data);
        setDetailsError(null);

        if (data.Type === 'Series') {
          if (!silent && seasons.length === 0) {
            setEpisodesLoading(true);
          }
          try {
            const seasonsRes = await fetch(
              `${SERVER_URL}/Shows/${data.Id}/Seasons?userId=${userId}&Fields=${IMAGE_FIELDS}`,
              {
                headers: { 'X-Emby-Authorization': AUTH_HEADER },
              }
            );
            if (!seasonsRes.ok) {
              throw new Error(`Erro HTTP: ${seasonsRes.status}`);
            }
            const seasonsData = await seasonsRes.json();
            if (activeItemIdRef.current === targetId) {
              const nextSeasons = Array.isArray(seasonsData?.Items) ? seasonsData.Items : [];
              setEpisodesError(null);
              if (nextSeasons.length > 0) {
                setSeasons(nextSeasons);
                setSelectedSeason((prev) =>
                  prev && nextSeasons.some((s) => s.Id === prev) ? prev : nextSeasons[0].Id
                );
              } else {
                setSeasons([]);
                setEpisodes([]);
                setSelectedSeason('');
                setEpisodesLoading(false);
                reportSeriesEpisodesState(data, 0);
              }
            }
          } catch (seasonErr) {
            if (activeItemIdRef.current === targetId) {
              console.error('Erro ao buscar temporadas:', seasonErr);
              setEpisodesError('Não foi possível consultar os episódios no Jellyfin.');
              setEpisodesLoading(false);
            }
          }
        }
        return data;
      }
    } catch (error) {
      if (activeItemIdRef.current === targetId) {
        console.error('Erro ao buscar detalhes completos:', error);
        setDetailsError('Não foi possível consultar os detalhes no Jellyfin.');
      }
    } finally {
      if (activeItemIdRef.current === targetId && !silent) {
        setDetailsLoading(false);
      }
    }
  };

  const fetchEpisodes = async (seasonId, { silent = false } = {}) => {
    if (!seasonId || fullItem.Type !== 'Series') return;
    const targetItemId = fullItem.Id;
    if (!silent) {
      setEpisodesLoading(true);
      setEpisodesError(null);
    }
    try {
      const res = await fetch(
        `${SERVER_URL}/Shows/${targetItemId}/Episodes?seasonId=${seasonId}&userId=${userId}&Fields=Overview,PrimaryImageAspectRatio,RunTimeTicks,MediaSources,MediaStreams,Path,Chapters,UserData,ProviderIds,${IMAGE_FIELDS}`,
        {
          headers: { 'X-Emby-Authorization': AUTH_HEADER },
        }
      );
      if (!res.ok) {
        throw new Error(`Erro HTTP: ${res.status}`);
      }
      const data = await res.json();
      if (activeItemIdRef.current === targetItemId) {
        const nextEpisodes = Array.isArray(data?.Items) ? data.Items : [];
        setEpisodesError(null);
        setEpisodes(nextEpisodes);
        reportSeriesEpisodesState(fullItem, nextEpisodes.length);
        setSubtitleTargetItem((prev) => {
          if (!prev) return null;
          const updatedEp = nextEpisodes.find((ep) => ep.Id === prev.Id);
          return updatedEp || prev;
        });
      }
    } catch (err) {
      if (activeItemIdRef.current === targetItemId) {
        console.error('Erro ao buscar episódios:', err);
        setEpisodesError('Não foi possível consultar os episódios no Jellyfin.');
      }
    } finally {
      if (activeItemIdRef.current === targetItemId) {
        setEpisodesLoading(false);
      }
    }
  };

  useEffect(() => {
    activeItemIdRef.current = currentItem.Id;
    if (
      restoredFromSnapshotRef.current === currentItem.Id &&
      fullItem?.Id === currentItem.Id &&
      fullItem?.MediaSources
    ) {
      return;
    }
    setLogoError(false);
    setImageVersion(getImageVersion(currentItem.Id));
    fetchDetails();
  }, [currentItem.Id, userId, token]);

  useEffect(() => {
    if (selectedSeason && fullItem.Type === 'Series') {
      if (
        restoredFromSnapshotRef.current === fullItem.Id &&
        episodes.length > 0 &&
        episodes[0]?.SeasonId === selectedSeason
      ) {
        return;
      }
      setEpPage(0);
      fetchEpisodes(selectedSeason);
    }
  }, [selectedSeason, fullItem.Id, userId, token]);

  useEffect(() => {
    if (!currentItem.Id) return;
    const targetId = currentItem.Id;
    let cancelled = false;

    if (restoredFromSnapshotRef.current === targetId && relatedItems.length > 0) {
      return;
    }

    fetch(
      `${SERVER_URL}/Items/${targetId}/Similar?userId=${userId}&Limit=${RELATED_FETCH_LIMIT}&Fields=PrimaryImageAspectRatio,UserData,RunTimeTicks,${PREPARATION_FIELDS},${IMAGE_FIELDS}`,
      {
        headers: { 'X-Emby-Authorization': AUTH_HEADER },
      }
    )
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && activeItemIdRef.current === targetId && data.Items) {
          setRelatedItems(sanitizeRelatedItems(data.Items, targetId, RELATED_MAX_ITEMS));
          setRelPage(0);
        }
      })
      .catch((err) => {
        if (!cancelled && activeItemIdRef.current === targetId) {
          console.error('Erro ao buscar relacionados:', err);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentItem.Id, userId, token]);

  // Identificador IMDb do título (prioriza fullItem atualizado e faz fallback para currentItem)
  const itemImdbId =
    fullItem?.ProviderIds?.Imdb ||
    fullItem?.ProviderIds?.imdb ||
    currentItem?.ProviderIds?.Imdb ||
    currentItem?.ProviderIds?.imdb ||
    null;

  // Consulta sob demanda das avaliações OMDb (IMDb e Rotten Tomatoes)
  useEffect(() => {
    let cancelled = false;
    const targetId = currentItem.Id;

    if (restoredFromSnapshotRef.current === targetId && externalRatings) {
      setRatingsLoading(false);
      return;
    }

    // Reset imediato ao trocar de título para não exibir avaliações anteriores
    setExternalRatings(null);

    if (!itemImdbId) {
      setRatingsLoading(false);
      return;
    }

    // 1. Tenta recuperar primeiro do cache síncrono em memória da sessão
    const cached = getCachedOmdbRatingsSync(itemImdbId);
    if (cached) {
      setExternalRatings(cached);
      setRatingsLoading(false);
      return;
    }

    // 2. Consulta assíncrona com fallback resiliente e cancelamento em navegações rápidas
    setRatingsLoading(true);
    fetchOmdbRatings(itemImdbId)
      .then((data) => {
        if (!cancelled && activeItemIdRef.current === targetId) {
          setExternalRatings(data);
          setRatingsLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled && activeItemIdRef.current === targetId) {
          console.warn('Falha ao obter avaliações externas:', err);
          setExternalRatings(null);
          setRatingsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentItem.Id, itemImdbId]);

  const handleRelatedClick = (relItem) => {
    if (!relItem || relItem.Id === currentItem.Id) return;

    const currentStack = historyRef.current;
    const existingIdx = currentStack.findIndex(
      (entry) => (entry.item?.Id || entry.Id) === relItem.Id
    );

    if (existingIdx !== -1) {
      // Se o item já existia no histórico anterior, desenrola a pilha até ele (evita ciclos)
      const targetEntry = currentStack[existingIdx];
      setHistory((prev) => prev.slice(0, existingIdx));
      loadHistoricalItem(targetEntry);
      return;
    } else {
      // Snapshot completo do item atual antes de navegar para o relacionado
      const currentSnapshot = {
        fullItem,
        seasons,
        episodes,
        relatedItems,
        externalRatings,
        selectedSeason: selectedSeason || null,
        epPage,
        relPage,
        savedAt: Date.now(),
      };
      // Adiciona o item atual com seu snapshot ao histórico
      setHistory((prev) => [
        ...prev,
        {
          item: currentItem,
          seasonId: selectedSeason || null,
          snapshot: currentSnapshot,
        },
      ]);
      loadHistoricalItem({ item: relItem });
    }
  };

  const observedDetailsItems = useMemo(() => {
    const list = [];
    if (fullItem?.Id) list.push(fullItem);
    else if (currentItem?.Id) list.push(currentItem);
    if (Array.isArray(relatedItems) && relatedItems.length > 0) {
      list.push(...relatedItems);
    }
    return list;
  }, [fullItem, currentItem, relatedItems]);

  const fetchDetailsRef = useRef(fetchDetails);
  const fetchEpisodesRef = useRef(fetchEpisodes);
  const selectedSeasonRef = useRef(selectedSeason);
  const seasonsRef = useRef(seasons);
  const episodesRef = useRef(episodes);
  useEffect(() => {
    fetchDetailsRef.current = fetchDetails;
    fetchEpisodesRef.current = fetchEpisodes;
    selectedSeasonRef.current = selectedSeason;
    seasonsRef.current = seasons;
    episodesRef.current = episodes;
  });

  const handlePreparationItemsUpdated = useCallback(
    (updatedItems) => {
      if (!Array.isArray(updatedItems) || updatedItems.length === 0) return;
      const byId = new Map(updatedItems.filter((i) => i?.Id).map((i) => [i.Id, i]));
      if (byId.size === 0) return;

      const freshMain = byId.get(activeItemIdRef.current);
      if (freshMain) {
        setFullItem((prev) => {
          const merged = mergeItemUpdate(prev, freshMain);
          if (
            freshMain.ImageTags?.Primary !== prev?.ImageTags?.Primary ||
            (Array.isArray(freshMain.BackdropImageTags) &&
              freshMain.BackdropImageTags[0] !== prev?.BackdropImageTags?.[0])
          ) {
            setImageVersion(getImageVersion(freshMain.Id));
            setBackdropFailed(false);
            setLogoError(false);
            if (onImagesChanged) onImagesChanged(freshMain.Id, merged);
          }
          return merged;
        });
        setCurrentItem((prev) => mergeItemUpdate(prev, freshMain));

        if (freshMain.Type === 'Series') {
          const hasRemoteEpisodes =
            (typeof freshMain.RecursiveItemCount === 'number' && freshMain.RecursiveItemCount > 0) ||
            (typeof freshMain.ChildCount === 'number' && freshMain.ChildCount > 0);
          if (seasonsRef.current.length === 0 && hasRemoteEpisodes) {
            fetchDetailsRef.current({ silent: true });
          } else if (
            selectedSeasonRef.current &&
            (episodesRef.current.length === 0 ||
              (typeof freshMain.RecursiveItemCount === 'number' &&
                freshMain.RecursiveItemCount > episodesRef.current.length))
          ) {
            fetchEpisodesRef.current(selectedSeasonRef.current, { silent: true });
          }
        }
      }

      setRelatedItems((prev) => {
        if (!Array.isArray(prev) || prev.length === 0) return prev;
        let changed = false;
        const next = prev.map((rel) => {
          const fresh = byId.get(rel.Id);
          if (!fresh) return rel;
          changed = true;
          return mergeItemUpdate(rel, fresh);
        });
        return changed ? next : prev;
      });
    },
    [onImagesChanged]
  );

  const { getPreparationState, isItemPreparing } = useItemPreparation(
    observedDetailsItems,
    handlePreparationItemsUpdated
  );
  const itemPrepState = getPreparationState(fullItem || currentItem);

  // Atualiza temporadas/episódios ao vivo via LibraryChanged sem exigir fechar e reabrir a tela
  useEffect(() => {
    if (fullItem?.Type !== 'Series' || !fullItem?.Id) return;
    let debounceTimer = null;

    const unsubscribe = subscribeLibraryChanged(({ itemsAdded, itemsUpdated }) => {
      if ((itemsAdded?.length || 0) === 0 && (itemsUpdated?.length || 0) === 0) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (activeItemIdRef.current !== fullItem.Id) return;
        if (seasonsRef.current.length === 0) {
          fetchDetailsRef.current({ silent: true });
        } else if (selectedSeasonRef.current) {
          fetchEpisodesRef.current(selectedSeasonRef.current, { silent: true });
        }
      }, 900);
    });

    return () => {
      unsubscribe();
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }, [fullItem?.Id, fullItem?.Type]);

  const hasBackdrop = hasBackdropArtwork(fullItem || currentItem);
  const backdropUrl = hasBackdrop
    ? getItemImageUrl(fullItem || currentItem, { type: 'Backdrop', preset: 'backdrop' })
    : '';
  useEffect(() => {
    setBackdropFailed(false);
  }, [backdropUrl, currentItem?.Id]);
  const hasLogoTag = Boolean(
    fullItem?.ImageTags?.Logo ||
    fullItem?.ParentLogoImageTag ||
    currentItem?.ImageTags?.Logo ||
    currentItem?.ParentLogoImageTag
  );
  const logoUrl = hasLogoTag
    ? getItemImageUrl(fullItem || currentItem, { type: 'Logo', preset: 'logo' })
    : '';
  const isBackdropLoaded = Boolean(backdropUrl && isImageLoaded(backdropUrl));
  const isLogoLoaded = Boolean(logoUrl && isImageLoaded(logoUrl));
  const moviePlayable = fullItem?.Type !== 'Series' && hasPlayableMedia(fullItem);
  const isAwaitingMovieMedia =
    fullItem?.Type !== 'Series' && !moviePlayable && (detailsLoading || itemPrepState.isPreparing);

  const resolveIntroTimestamps = async (mediaItem) => {
    const fromChapters = extractIntroTimestamps(mediaItem);
    if (fromChapters.introStart !== null && fromChapters.introEnd !== null) {
      return fromChapters;
    }

    if (!mediaItem?.Id) return { introStart: null, introEnd: null };

    // Fallback extra: verifica endpoints do plugin Intro Skipper ou MediaSegments do Jellyfin 10.9+
    try {
      const res = await fetch(`${SERVER_URL}/Episode/${mediaItem.Id}/IntroTimestamps`, {
        headers: { 'X-Emby-Authorization': AUTH_HEADER },
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.Valid && data.IntroEnd > data.IntroStart) {
          return { introStart: Number(data.IntroStart), introEnd: Number(data.IntroEnd) };
        }
      }
    } catch {
      // Ignora caso o plugin não esteja instalado
    }

    try {
      const segRes = await fetch(`${SERVER_URL}/MediaSegments/${mediaItem.Id}`, {
        headers: { 'X-Emby-Authorization': AUTH_HEADER },
      });
      if (segRes.ok) {
        const segData = await segRes.json();
        const introSeg = (segData?.Items || []).find(
          (s) => s.Type === 'Intro' || s.Type === 'Opening'
        );
        if (introSeg && introSeg.EndTicks > introSeg.StartTicks) {
          return {
            introStart: introSeg.StartTicks / 10000000,
            introEnd: introSeg.EndTicks / 10000000,
          };
        }
      }
    } catch {
      // Ignora caso MediaSegments não esteja disponível
    }

    return { introStart: null, introEnd: null };
  };

  const handlePlay = async () => {
    const streamUrl = `${SERVER_URL}/Videos/${currentItem.Id}/stream.mkv?Static=true`;

    let resumeTime = 0;
    if (fullItem.UserData && fullItem.UserData.PlaybackPositionTicks) {
      resumeTime = fullItem.UserData.PlaybackPositionTicks / 10000000;
    }

    // Coleta legendas externas adicionadas ao filme para disponibilizá-las no MPV
    const mediaSource = fullItem?.MediaSources?.[0];
    const externalSubs = (mediaSource?.MediaStreams || [])
      .filter((s) => s.Type === 'Subtitle' && s.IsExternal)
      .map((s) => {
        const ext = (s.Codec || 'srt').toLowerCase() === 'subrip' ? 'srt' : (s.Codec || 'srt').toLowerCase();
        return `${SERVER_URL}/Videos/${currentItem.Id}/${mediaSource.Id}/Subtitles/${s.Index}/Stream.${ext}`;
      });

    try {
      setPlaybackError(null);
      window.__LYPEFLIX_MPV_ACTIVE__ = true;
      setIsPlaying(true);
      const wasAlreadyPlayed = Boolean(fullItem.UserData?.Played);
      const { introStart, introEnd } = await resolveIntroTimestamps(fullItem);
      await reportPlaybackStart(currentItem.Id, resumeTime);

      const stoppedAtSeconds = await invoke('play_in_mpv', { 
        streamUrl, 
        title: fullItem.Name || currentItem.Name, 
        audioId: 1, 
        subtitleId: 0,
        startTime: resumeTime,
        toneMapping: 'bt.2390',
        externalSubs,
        introStart,
        introEnd,
        authToken: token,
      });

      window.__LYPEFLIX_MPV_ACTIVE__ = false;
      setIsPlaying(false);
      await syncPlaybackProgress({
        itemId: currentItem.Id,
        userId,
        seconds: stoppedAtSeconds,
        runtimeTicks: fullItem.RunTimeTicks,
        wasAlreadyPlayed,
      });
      const freshData = await fetchDetails();
      if (onUserDataChanged) onUserDataChanged(currentItem.Id, freshData?.UserData || fullItem?.UserData);
    } catch (e) {
      window.__LYPEFLIX_MPV_ACTIVE__ = false;
      setIsPlaying(false);
      console.error("Erro ao iniciar MPV:", e);
      setPlaybackError(typeof e === 'string' ? e : e?.message || 'Não foi possível iniciar o reprodutor MPV.');
    }
  };

  const handlePlayEpisode = async (episode) => {
    const streamUrl = `${SERVER_URL}/Videos/${episode.Id}/stream.mkv?Static=true`;
    
    let resumeTime = 0;
    if (episode.UserData && episode.UserData.PlaybackPositionTicks) {
      resumeTime = episode.UserData.PlaybackPositionTicks / 10000000;
    }

    const epMediaSource = episode?.MediaSources?.[0];
    const externalSubs = (epMediaSource?.MediaStreams || [])
      .filter((s) => s.Type === 'Subtitle' && s.IsExternal)
      .map((s) => {
        const ext = (s.Codec || 'srt').toLowerCase() === 'subrip' ? 'srt' : (s.Codec || 'srt').toLowerCase();
        return `${SERVER_URL}/Videos/${episode.Id}/${epMediaSource.Id}/Subtitles/${s.Index}/Stream.${ext}`;
      });

    try {
      setPlaybackError(null);
      window.__LYPEFLIX_MPV_ACTIVE__ = true;
      setIsPlaying(true);
      const wasAlreadyPlayed = Boolean(episode.UserData?.Played);
      const { introStart, introEnd } = await resolveIntroTimestamps(episode);
      await reportPlaybackStart(episode.Id, resumeTime);

      const stoppedAtSeconds = await invoke('play_in_mpv', { 
        streamUrl, 
        title: `${fullItem.Name} - ${episode.Name}`, 
        audioId: 1, 
        subtitleId: 0,
        startTime: resumeTime,
        toneMapping: 'bt.2390',
        externalSubs,
        introStart,
        introEnd,
        authToken: token,
      });

      window.__LYPEFLIX_MPV_ACTIVE__ = false;
      setIsPlaying(false);
      await syncPlaybackProgress({
        itemId: episode.Id,
        userId,
        seconds: stoppedAtSeconds,
        runtimeTicks: episode.RunTimeTicks,
        wasAlreadyPlayed,
      });
      await fetchEpisodes(selectedSeason);
      const freshData = await fetchDetails();
      if (onUserDataChanged) onUserDataChanged(currentItem.Id, freshData?.UserData || fullItem?.UserData);
    } catch (e) {
      window.__LYPEFLIX_MPV_ACTIVE__ = false;
      setIsPlaying(false);
      console.error("Erro ao iniciar MPV no episódio:", e);
      setPlaybackError(typeof e === 'string' ? e : e?.message || 'Não foi possível iniciar o reprodutor MPV.');
    }
  };
  
  let runtime = "";
  const ticks = fullItem.RunTimeTicks || currentItem.RunTimeTicks;
  if (ticks) {
    const totalMinutes = Math.floor(ticks / 600000000);
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    runtime = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
  }

  const rating = (fullItem.OfficialRating || currentItem.OfficialRating || '').replace('TV-', '');
  
  let is4K = false;
  let isHD = false;
  let hasAtmos = false;
  let hasDTS = false;
  let hasDolbyDigital = false;
  
  let isDolbyVision = false;
  let isHDR10Plus = false;
  let isHDR = false;
  let isSDR = false; 

  const targetMedia = fullItem.Type === 'Series' && episodes.length > 0 ? episodes[0] : fullItem;

  if (targetMedia && targetMedia.MediaSources && targetMedia.MediaSources.length > 0) {
    const streams = targetMedia.MediaSources[0].MediaStreams || [];
    
    const videoStream = streams.find(s => s.Type === 'Video');
    if (videoStream) {
      if (videoStream.Width >= 3800) is4K = true;
      else if (videoStream.Width >= 1900) isHD = true;

      const videoRange = (videoStream.VideoRange || '').toUpperCase();
      const videoRangeType = (videoStream.VideoRangeType || '').toUpperCase();

      if (videoRangeType.includes('DOVI') || videoRangeType.includes('DOLBY VISION')) {
        isDolbyVision = true;
      } else if (videoRangeType.includes('HDR10+') || videoRangeType.includes('HDR10PLUS')) {
        isHDR10Plus = true;
      } else if (videoRange.includes('HDR') || videoRangeType.includes('HDR10')) {
        isHDR = true;
      } else {
        isSDR = true; 
      }
    }

    const audioStreams = streams.filter(s => s.Type === 'Audio');
    audioStreams.forEach(stream => {
      const codec = (stream.Codec || '').toLowerCase();
      const profile = (stream.Profile || '').toLowerCase();
      
      if (codec.includes('truehd') || profile.includes('atmos')) hasAtmos = true;
      if (codec.includes('dts') || codec.includes('dca')) hasDTS = true;
      if (codec.includes('ac3') || codec.includes('eac3')) hasDolbyDigital = true;
    });
  }

  const totalEpPages = Math.ceil(episodes.length / 5);
  const totalRelPages = Math.max(1, Math.ceil(relatedItems.length / RELATED_PAGE_SIZE));
  const safeRelPage = Math.min(relPage, totalRelPages - 1);
  const maxRelStart = Math.max(0, relatedItems.length - RELATED_PAGE_SIZE);
  const relStartIndex = Math.min(safeRelPage * RELATED_PAGE_SIZE, maxRelStart);

  const handleToggleEpisodePlayed = async (e, ep) => {
    e.preventDefault();
    e.stopPropagation();
    const currentlyPlayed = Boolean(ep.UserData?.Played);
    const nextPlayed = !currentlyPlayed;
    const currentPositionTicks = ep.UserData?.PlaybackPositionTicks || 0;
    const currentPercentage = ep.UserData?.PlayedPercentage || 0;

    setEpisodes((prev) =>
      prev.map((item) =>
        item.Id === ep.Id
          ? {
              ...item,
              UserData: {
                ...item.UserData,
                Played: nextPlayed,
                PlaybackPositionTicks: nextPlayed ? 0 : (item.UserData?.PlaybackPositionTicks ?? currentPositionTicks),
                PlayedPercentage: nextPlayed ? 0 : (item.UserData?.PlayedPercentage ?? currentPercentage),
              },
            }
          : item
      )
    );

    try {
      const updatedUserData = await toggleItemPlayed(ep.Id, currentlyPlayed, userId, currentPositionTicks);
      if (updatedUserData) {
        setEpisodes((prev) =>
          prev.map((item) =>
            item.Id === ep.Id
              ? { ...item, UserData: { ...item.UserData, ...updatedUserData } }
              : item
          )
        );
      }
      const freshData = await fetchDetails();
      if (onUserDataChanged) onUserDataChanged(currentItem.Id, freshData?.UserData || fullItem?.UserData);
    } catch (err) {
      console.error('Erro ao alternar estado de assistido do episódio:', err);
      setEpisodes((prev) =>
        prev.map((item) =>
          item.Id === ep.Id
            ? {
                ...item,
                UserData: {
                  ...item.UserData,
                  Played: currentlyPlayed,
                  PlaybackPositionTicks: currentPositionTicks,
                  PlayedPercentage: currentPercentage,
                },
              }
            : item
        )
      );
      setContextToast('Erro ao sincronizar com o Jellyfin.');
      setTimeout(() => setContextToast(null), 3000);
    }
  };

  const handleToggleRelatedPlayed = async (e, rel) => {
    e.preventDefault();
    e.stopPropagation();
    const currentlyPlayed = Boolean(rel.UserData?.Played);
    const nextPlayed = !currentlyPlayed;
    const currentPositionTicks = rel.UserData?.PlaybackPositionTicks || 0;
    const currentPercentage = rel.UserData?.PlayedPercentage || 0;

    setRelatedItems((prev) =>
      prev.map((i) =>
        i.Id === rel.Id
          ? {
              ...i,
              UserData: {
                ...i.UserData,
                Played: nextPlayed,
                PlaybackPositionTicks: nextPlayed ? 0 : (i.UserData?.PlaybackPositionTicks ?? currentPositionTicks),
                PlayedPercentage: nextPlayed ? 0 : (i.UserData?.PlayedPercentage ?? currentPercentage),
              },
            }
          : i
      )
    );

    try {
      const updatedUserData = await toggleItemPlayed(rel.Id, currentlyPlayed, userId, currentPositionTicks);
      if (updatedUserData) {
        setRelatedItems((prev) =>
          prev.map((i) =>
            i.Id === rel.Id
              ? { ...i, UserData: { ...i.UserData, ...updatedUserData } }
              : i
          )
        );
      }
      if (onUserDataChanged) onUserDataChanged(rel.Id, updatedUserData || { Played: nextPlayed, PlaybackPositionTicks: nextPlayed ? 0 : currentPositionTicks });
    } catch (err) {
      console.error('Erro ao alternar assistido em relacionados:', err);
      setRelatedItems((prev) =>
        prev.map((i) =>
          i.Id === rel.Id
            ? {
                ...i,
                UserData: {
                  ...i.UserData,
                  Played: currentlyPlayed,
                  PlaybackPositionTicks: currentPositionTicks,
                  PlayedPercentage: currentPercentage,
                },
              }
            : i
        )
      );
    }
  };

  return (
    <div
      data-gamepad-scope="details-screen"
      className="fixed inset-0 z-50 bg-black font-sans animate-in fade-in duration-500"
    >
      
      {isPlaying && (
        <div className="fixed inset-0 z-[200] bg-black flex items-center justify-center">
          <p className="text-white/30 text-sm font-semibold animate-pulse">
            Carregando reprodutor... (Pressione ESC ou B no controle para voltar)
          </p>
        </div>
      )}

      {playbackError && (
        <div
          onClick={() => setPlaybackError(null)}
          className="fixed inset-0 z-[210] bg-black/80 backdrop-blur-md flex items-center justify-center p-6 animate-in fade-in duration-200"
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="playback-error-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg lype-glass-modal rounded-3xl p-6 sm:p-7 text-white shadow-2xl space-y-4"
          >
            <h2 id="playback-error-title" className="text-xl font-extrabold text-red-400">
              Erro ao iniciar reprodução
            </h2>
            <p className="text-sm text-white/85 leading-relaxed break-words select-text">
              {playbackError}
            </p>
            <div className="flex justify-end pt-2">
              <button
                type="button"
                data-gamepad-autofocus="true"
                autoFocus
                onClick={() => setPlaybackError(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setPlaybackError(null);
                }}
                className="px-6 py-2.5 bg-white text-black rounded-full font-bold text-sm hover:bg-neutral-200 focus:outline-none focus:ring-2 focus:ring-white cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Controles de Navegação Superior (Voltar e Início) */}
      <div 
        data-gamepad-row="details-nav-bar"
        inert={isSynopsisModalOpen}
        aria-hidden={isSynopsisModalOpen || undefined}
        className="absolute top-12 left-12 z-50 flex items-center gap-3"
      >
        <button 
          type="button"
          onClick={handleBack}
          title="Voltar"
          aria-label="Voltar"
          className="flex items-center justify-center w-12 h-12 lype-glass-pill text-white rounded-full hover:!bg-white hover:!text-black transition-all duration-200 focus:outline-none focus:scale-110 focus:ring-2 focus:ring-white cursor-pointer"
        >
          <svg className="w-6 h-6 mr-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" />
          </svg>
        </button>

        <button 
          type="button"
          onClick={handleHome}
          title="Página Inicial"
          aria-label="Página Inicial"
          className="flex items-center justify-center w-12 h-12 lype-glass-pill text-white rounded-full hover:!bg-white hover:!text-black transition-all duration-200 focus:outline-none focus:scale-110 focus:ring-2 focus:ring-white cursor-pointer"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
          </svg>
        </button>
      </div>

      <div className="fixed inset-0 w-full h-full z-0 pointer-events-none">
        {backdropUrl && !backdropFailed ? (
          <img 
            src={backdropUrl} 
            alt="Fundo" 
            loading="eager"
            decoding={isBackdropLoaded ? 'sync' : 'async'}
            onLoad={() => markImageLoaded(backdropUrl)}
            onError={() => setBackdropFailed(true)}
            className="w-full h-[100vh] object-cover object-top" 
          />
        ) : null}
        <div className="absolute inset-y-0 left-0 w-[58%] bg-gradient-to-r from-black via-black/80 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 h-[48vh] bg-gradient-to-t from-black via-black/75 to-transparent" />
      </div>

      <div
        ref={scrollRef}
        data-gamepad-scroll-container="true"
        inert={isSynopsisModalOpen}
        aria-hidden={isSynopsisModalOpen || undefined}
        className={`absolute inset-0 z-10 scrollbar-hide ${isSynopsisModalOpen ? 'overflow-hidden pointer-events-none' : 'overflow-y-auto'}`}
      >
        
        <div className="w-full flex flex-col justify-end px-24 pb-12 min-h-[85vh]">
          <div className="max-w-4xl flex flex-col items-start gap-4 animate-in slide-in-from-bottom-10 duration-700">
            
            {!logoError && hasLogoTag && logoUrl ? (
              <img 
                src={logoUrl} 
                alt={fullItem.Name}
                loading="eager"
                decoding={isLogoLoaded ? 'sync' : 'async'}
                onLoad={() => markImageLoaded(logoUrl)}
                className="max-w-[500px] max-h-[160px] object-contain object-left mb-2 drop-shadow-2xl"
                onError={() => setLogoError(true)}
              />
            ) : (
              <h1 className="text-6xl md:text-8xl font-bold text-white tracking-tighter drop-shadow-2xl uppercase leading-none mb-2 max-w-[800px] text-left">
                {fullItem.Name}
              </h1>
            )}
            
            <div className="flex flex-wrap items-center gap-3 text-sm font-bold text-white/90 drop-shadow-md tracking-wide uppercase">
              <span>
                {fullItem.Type === 'Series' 
                  ? 'Série' 
                  : fullItem.Type === 'Episode' 
                    ? `Episódio ${fullItem.IndexNumber || ''} • ${fullItem.Name}` 
                    : 'Filme'}
              </span>
              
              {fullItem.Genres && fullItem.Genres.length > 0 && (
                <>
                  <span className="text-white/50">•</span>
                  <span>{fullItem.Genres.slice(0, 3).join(' • ')}</span>
                </>
              )}
              
              {rating && (
                <>
                  <span className="text-white/50">•</span>
                  <span className="lype-glass-pill text-white px-2 py-0.5 rounded text-xs font-bold">
                    {rating}
                  </span>
                </>
              )}

              {/* Indicador de Carregamento das Avaliações (Skeleton Discreto) */}
              {ratingsLoading && (
                <>
                  <span className="text-white/50">•</span>
                  <span className="inline-block w-20 h-5 rounded-md bg-white/10 animate-pulse border border-white/5" />
                </>
              )}

              {/* Avaliação IMDb Oficial */}
              {!ratingsLoading && externalRatings?.imdb_rating && (
                <>
                  <span className="text-white/50">•</span>
                  <span
                    className="inline-flex items-center gap-1.5 lype-glass-pill px-2 py-0.5 rounded text-xs font-bold"
                    title={`Nota IMDb: ${externalRatings.imdb_rating}/10${externalRatings.imdb_votes ? ` (${externalRatings.imdb_votes} votos)` : ''}`}
                  >
                    <span className="bg-[#F5C518] text-black px-1.5 py-0.2 rounded-[3px] text-[10px] font-black tracking-tighter leading-tight select-none">
                      IMDb
                    </span>
                    <span className="text-white font-extrabold tracking-normal">
                      {externalRatings.imdb_rating}
                    </span>
                    {externalRatings.imdb_votes && (
                      <span className="text-white/50 text-[11px] font-semibold normal-case tracking-normal">
                        ({formatImdbVotes(externalRatings.imdb_votes)})
                      </span>
                    )}
                  </span>
                </>
              )}

              {/* Avaliação Rotten Tomatoes (Tomatometer) */}
              {!ratingsLoading && externalRatings?.rt_rating && (
                <>
                  <span className="text-white/50">•</span>
                  <span
                    className="inline-flex items-center gap-1.5 lype-glass-pill px-2 py-0.5 rounded text-xs font-bold"
                    title={`Rotten Tomatoes Tomatometer: ${externalRatings.rt_rating} (${(externalRatings.rt_score ?? 0) >= 60 ? 'Fresh' : 'Rotten'})`}
                  >
                    {(externalRatings.rt_score ?? 0) >= 60 ? (
                      /* Fresh: Tomate Vermelho */
                      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none">
                        <circle cx="12" cy="13" r="8" fill="#FA320A" />
                        <path d="M12 5V2M10 3l2 2 2-2M8 4l4 2 4-2" stroke="#46962A" strokeWidth="2" strokeLinecap="round" />
                      </svg>
                    ) : (
                      /* Rotten: Splash Verde */
                      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none">
                        <path
                          d="M12 4C9 4 7 6 6 8c-2 0-4 3-3 6 1 4 4 6 9 6s8-2 9-6c1-3-1-6-3-6-1-2-3-4-6-4z"
                          fill="#0AC855"
                        />
                        <circle cx="9" cy="11" r="1.5" fill="#065F28" />
                        <circle cx="14" cy="14" r="1.2" fill="#065F28" />
                      </svg>
                    )}
                    <span className="text-white font-extrabold tracking-normal">
                      {externalRatings.rt_rating}
                    </span>
                  </span>
                </>
              )}

              {/* Indicador discreto de preparação ou falha de consulta */}
              {itemPrepState.isPreparing && (
                <>
                  <span className="text-white/50">•</span>
                  <span
                    data-details-preparing="true"
                    className="inline-flex items-center gap-1.5 lype-glass-pill px-2.5 py-0.5 rounded-full text-[11px] font-semibold text-white/90 normal-case tracking-normal"
                  >
                    <span
                      aria-hidden="true"
                      className="w-3 h-3 rounded-full border-2 border-white/25 border-t-white animate-spin shrink-0"
                    />
                    <span>Preparando título…</span>
                  </span>
                </>
              )}

              {!itemPrepState.isPreparing && (detailsError || itemPrepState.isError) && (
                <>
                  <span className="text-white/50">•</span>
                  <span
                    data-details-query-error="true"
                    className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-red-500/20 border border-red-500/40 text-[11px] font-semibold text-red-200 normal-case tracking-normal"
                  >
                    <span>Falha ao consultar biblioteca</span>
                  </span>
                </>
              )}
            </div>

            <div className="relative w-full max-w-3xl my-2">
              <p
                ref={synopsisRef}
                className={`text-white/80 text-xl font-medium drop-shadow-lg leading-relaxed ${
                  isSynopsisTruncated ? '' : 'line-clamp-4'
                }`}
              >
                {!hasSynopsis ? (
                  'Sem sinopse disponível para este título.'
                ) : isSynopsisTruncated ? (
                  <>
                    {truncatedSynopsisPrefix}
                    <span aria-hidden="true">...</span>
                    <button
                      ref={moreSynopsisBtnRef}
                      type="button"
                      onClick={() => setIsSynopsisModalOpen(true)}
                      aria-haspopup="dialog"
                      aria-expanded={isSynopsisModalOpen}
                      title="Ler sinopse completa"
                      className="inline-flex items-center align-middle -translate-y-[1px] ml-2 !px-2.5 !py-0.5 !rounded-full lype-glass-pill text-[11px] leading-tight font-extrabold uppercase tracking-wider text-white/85 hover:text-white hover:!bg-white/20 !border-white/15 hover:!border-white/35 focus:outline-none focus:ring-2 focus:ring-white focus:text-white transition-all duration-200 cursor-pointer select-none"
                    >
                      MAIS
                    </button>
                  </>
                ) : (
                  synopsisText
                )}
              </p>

              <p
                ref={synopsisMirrorRef}
                aria-hidden="true"
                className="invisible pointer-events-none select-none absolute left-0 top-0 w-full text-xl font-medium leading-relaxed m-0"
              >
                <span ref={synopsisMirrorTextRef} />
                <span
                  ref={synopsisMirrorBtnRef}
                  className="inline-flex items-center align-middle -translate-y-[1px] ml-2 px-2.5 py-0.5 rounded-full border border-white/15 text-[11px] leading-tight font-extrabold uppercase tracking-wider"
                >
                  MAIS
                </span>
              </p>
            </div>

            <div className="flex items-center gap-3 text-sm font-semibold text-white/70 drop-shadow-md uppercase tracking-wider mt-1">
              {fullItem.ProductionYear && <span>{fullItem.ProductionYear}</span>}
              {runtime && (
                <>
                  <span className="text-white/40">•</span>
                  <span>{runtime}</span>
                </>
              )}
              
              <div className="flex gap-2 ml-2">
                {is4K && <span className="bg-black/55 backdrop-blur-sm border border-white/25 rounded px-1.5 py-0.5 text-[10px] font-extrabold text-white">4K</span>}
                {!is4K && isHD && <span className="bg-black/55 backdrop-blur-sm border border-white/25 rounded px-1.5 py-0.5 text-[10px] font-extrabold text-white">HD</span>}
                
                {isDolbyVision && <span className="bg-black/55 backdrop-blur-sm border border-white/25 rounded px-1.5 py-0.5 text-[10px] font-extrabold text-white">Dolby Vision</span>}
                {!isDolbyVision && isHDR10Plus && <span className="bg-black/55 backdrop-blur-sm border border-white/25 rounded px-1.5 py-0.5 text-[10px] font-extrabold text-white">HDR10+</span>}
                {!isDolbyVision && !isHDR10Plus && isHDR && <span className="bg-black/55 backdrop-blur-sm border border-white/25 rounded px-1.5 py-0.5 text-[10px] font-extrabold text-white">HDR</span>}
                {isSDR && <span className="bg-black/55 backdrop-blur-sm border border-white/25 rounded px-1.5 py-0.5 text-[10px] font-extrabold text-white">SDR</span>}

                {hasAtmos && <span className="bg-black/55 backdrop-blur-sm border border-white/25 rounded px-1.5 py-0.5 text-[10px] font-extrabold text-white">Dolby Atmos</span>}
                {hasDTS && <span className="bg-black/55 backdrop-blur-sm border border-white/25 rounded px-1.5 py-0.5 text-[10px] font-extrabold text-white">DTS</span>}
                {(!hasAtmos && hasDolbyDigital) && <span className="bg-black/55 backdrop-blur-sm border border-white/25 rounded px-1.5 py-0.5 text-[10px] font-extrabold text-white">Dolby Audio</span>}
              </div>
            </div>

            <div data-gamepad-row="details-actions" className="mt-8 flex items-center gap-4 relative">
              {fullItem.Type !== 'Series' && (
                moviePlayable ? (
                  <button 
                    type="button"
                    data-gamepad-autofocus="true"
                    onClick={handlePlay} 
                    className="px-12 py-3.5 bg-white text-black rounded-full font-bold text-lg hover:bg-neutral-200 transition-all duration-200 focus:scale-105 focus-visible:scale-105 focus:ring-2 focus:ring-white focus-visible:ring-2 focus-visible:ring-white active:scale-95 shadow-2xl outline-none cursor-pointer"
                  >
                    {fullItem.UserData && fullItem.UserData.PlaybackPositionTicks > 0 ? 'Continuar' : 'Reproduzir'}
                  </button>
                ) : detailsError ? (
                  <button
                    type="button"
                    data-gamepad-autofocus="true"
                    onClick={() => {
                      clearItemQueryError(currentItem.Id);
                      fetchDetails();
                    }}
                    className="px-8 py-3.5 rounded-full font-bold text-base bg-red-500/20 border border-red-500/45 text-red-100 hover:bg-red-500/30 transition-all duration-200 focus:ring-2 focus:ring-white outline-none cursor-pointer"
                  >
                    Tentar novamente
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled
                    aria-busy={isAwaitingMovieMedia ? 'true' : undefined}
                    className="inline-flex items-center gap-2.5 px-8 py-3.5 rounded-full font-bold text-base lype-glass-pill text-white/75 opacity-80 cursor-not-allowed outline-none"
                  >
                    {isAwaitingMovieMedia && (
                      <span
                        aria-hidden="true"
                        className="w-4 h-4 rounded-full border-2 border-white/25 border-t-white animate-spin shrink-0"
                      />
                    )}
                    <span>{isAwaitingMovieMedia ? 'Aguardando mídia…' : 'Mídia indisponível'}</span>
                  </button>
                )
              )}

              {/* Botão Adicionar / Remover da Minha lista */}
              {(fullItem.Type === 'Movie' || fullItem.Type === 'Series' || (fullItem.Type === 'Episode' && fullItem.SeriesId)) && (() => {
                const isSavedInMyList = isSaved(fullItem);
                const myListLabel = isSavedInMyList ? 'Remover da Minha lista' : 'Adicionar à Minha lista';
                return (
                  <button
                    type="button"
                    onClick={() => toggleMyList(fullItem)}
                    aria-pressed={isSavedInMyList}
                    aria-label={myListLabel}
                    title={myListLabel}
                    className={`!p-0 w-14 h-14 rounded-full lype-glass-pill flex items-center justify-center transition-all duration-200 focus:scale-105 focus-visible:scale-105 focus:ring-2 focus:ring-white focus-visible:ring-2 focus-visible:ring-white active:scale-95 cursor-pointer outline-none ${
                      isSavedInMyList ? 'text-emerald-400 border-emerald-400/50' : 'text-white'
                    }`}
                  >
                    <MyListIcon
                      isSaved={isSavedInMyList}
                      className={`w-6 h-6 shrink-0 ${isSavedInMyList ? 'text-emerald-400' : 'text-white'}`}
                    />
                  </button>
                );
              })()}

              {/* Botão de Três Pontos (Menu de Contexto) */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setIsContextMenuOpen((prev) => !prev)}
                  title="Mais Opções"
                  className="!p-0 w-14 h-14 rounded-full lype-glass-pill flex items-center justify-center text-white transition-all duration-200 focus:scale-105 focus-visible:scale-105 focus:ring-2 focus:ring-white cursor-pointer outline-none"
                >
                  <svg className="w-6 h-6 shrink-0" fill="currentColor" viewBox="0 0 24 24">
                    <circle cx="12" cy="5" r="2" />
                    <circle cx="12" cy="12" r="2" />
                    <circle cx="12" cy="19" r="2" />
                  </svg>
                </button>

                {/* Caixa do Menu de Contexto */}
                {isContextMenuOpen && (
                  <>
                    <div
                      onClick={() => setIsContextMenuOpen(false)}
                      className="fixed inset-0 z-40"
                    />
                    <div
                      data-gamepad-scope="context-menu"
                      className="absolute left-0 bottom-full mb-3 z-50 w-64 py-2 rounded-2xl lype-glass-dropdown text-white animate-in fade-in zoom-in-95 duration-150 select-none"
                    >
                      {/* Opção Principal: Editar Imagens */}
                      <button
                        type="button"
                        onClick={() => {
                          setIsContextMenuOpen(false);
                          setIsImageEditorOpen(true);
                        }}
                        className="w-full !px-4 !py-2.5 !bg-transparent hover:!bg-[rgba(255,255,255,0.08)] focus:!bg-white/10 !border-none !rounded-none ring-1 ring-inset ring-transparent focus:ring-white/50 focus:outline-none flex items-center gap-3.5 text-sm font-bold text-white/90 hover:text-white transition-colors duration-[120ms] text-left cursor-pointer"
                      >
                        <svg className="w-4 h-4 shrink-0 text-white/70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                        </svg>
                        <span>Editar imagens</span>
                      </button>

                      {/* Opção Principal: Editar Legendas (para Filmes/Episódios) */}
                      {fullItem.Type !== 'Series' && (
                        <button
                          type="button"
                          data-gamepad-autofocus="true"
                          onClick={() => {
                            setIsContextMenuOpen(false);
                            setSubtitleTargetItem(null);
                            setIsSubtitleModalOpen(true);
                          }}
                          className="w-full !px-4 !py-2.5 !bg-transparent hover:!bg-[rgba(255,255,255,0.08)] focus:!bg-white/10 !border-none !rounded-none ring-1 ring-inset ring-transparent focus:ring-white/50 focus:outline-none flex items-center gap-3.5 text-sm font-bold text-white/90 hover:text-white transition-colors duration-[120ms] text-left cursor-pointer"
                        >
                          <svg className="w-4 h-4 shrink-0 text-white/70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z" />
                          </svg>
                          <span>Editar legendas</span>
                        </button>
                      )}

                      <div className="my-1.5 border-t border-white/10" />

                      <button
                        type="button"
                        onClick={() => {
                          setIsContextMenuOpen(false);
                          setIsIdentifyModalOpen(true);
                        }}
                        className="w-full !px-4 !py-2.5 !bg-transparent hover:!bg-[rgba(255,255,255,0.08)] focus:!bg-white/10 !border-none !rounded-none ring-1 ring-inset ring-transparent focus:ring-white/50 focus:outline-none flex items-center gap-3.5 text-sm font-semibold text-white/90 hover:text-white transition-colors duration-[120ms] text-left cursor-pointer"
                      >
                        <svg className="w-4 h-4 shrink-0 text-white/70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                        </svg>
                        <span>Identificar</span>
                      </button>

                      {fullItem.Type !== 'Series' && (
                        <button
                          type="button"
                          onClick={() => {
                            setIsContextMenuOpen(false);
                            setMediaInfoTargetItem(null);
                            setIsMediaInfoModalOpen(true);
                          }}
                          className="w-full !px-4 !py-2.5 !bg-transparent hover:!bg-[rgba(255,255,255,0.08)] focus:!bg-white/10 !border-none !rounded-none ring-1 ring-inset ring-transparent focus:ring-white/50 focus:outline-none flex items-center gap-3.5 text-sm font-semibold text-white/90 hover:text-white transition-colors duration-[120ms] text-left cursor-pointer"
                        >
                          <svg className="w-4 h-4 shrink-0 text-white/70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                          <span>Informações sobre mídia</span>
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>

              {/* Aviso rápido para itens em breve */}
              {contextToast && (
                <div className="px-4 py-2 rounded-full lype-glass-bar text-xs font-semibold text-white/90 animate-in fade-in duration-200">
                  {contextToast}
                </div>
              )}
            </div>
          </div>
        </div>

        {(fullItem.Type === 'Series' || relatedItems.length > 0) && (
          <div className="w-full bg-gradient-to-b from-black/95 via-[#030305] to-black border-t border-white/[0.08] shadow-[inset_0_1px_0_0_rgba(255,255,255,0.05)] pt-12 pb-24 relative z-20 flex flex-col gap-12 min-h-[50vh]">
            
            {fullItem.Type === 'Series' && (
              <div className="px-24">
                {seasons.length > 0 && (
                  <div className="mb-6 relative inline-block">
                    <select
                      value={selectedSeason}
                      onChange={(e) => setSelectedSeason(e.target.value)}
                      className="appearance-none lype-glass-pill text-white text-xl font-bold pl-4 pr-10 py-1.5 rounded-xl outline-none focus:outline-none focus:ring-2 focus:ring-white cursor-pointer hover:text-white transition-all duration-200"
                    >
                      {seasons.map(season => (
                        <option key={season.Id} value={season.Id} className="bg-neutral-900 text-base font-normal">
                          {season.Name}
                        </option>
                      ))}
                    </select>
                    <svg className="w-5 h-5 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-white/70" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" /></svg>
                  </div>
                )}

                {episodesError ? (
                  <div
                    data-episodes-error="true"
                    className="lype-glass-panel rounded-2xl px-6 py-8 flex flex-wrap items-center justify-between gap-4"
                  >
                    <p className="text-red-200 text-sm sm:text-base font-semibold">
                      {episodesError}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        clearItemQueryError(fullItem.Id);
                        if (selectedSeason) {
                          fetchEpisodes(selectedSeason);
                        } else {
                          fetchDetails();
                        }
                      }}
                      className="px-5 py-2 rounded-full lype-glass-pill text-xs sm:text-sm font-bold text-white hover:!bg-white hover:!text-black focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none"
                    >
                      Tentar novamente
                    </button>
                  </div>
                ) : episodes.length === 0 ? (
                  <div
                    data-episodes-waiting={itemPrepState.isPreparing || episodesLoading || detailsLoading ? 'true' : undefined}
                    className="lype-glass-panel rounded-2xl px-6 py-10 flex items-center justify-center gap-3.5 text-center"
                  >
                    {(itemPrepState.isPreparing || episodesLoading || detailsLoading) ? (
                      <>
                        <span
                          aria-hidden="true"
                          className="w-5 h-5 rounded-full border-2 border-white/25 border-t-white animate-spin shrink-0"
                        />
                        <p className="text-white/90 text-base font-semibold">
                          Aguardando episódios da biblioteca…
                        </p>
                      </>
                    ) : (
                      <p className="text-white/55 text-base font-medium">
                        Nenhum episódio disponível no momento.
                      </p>
                    )}
                  </div>
                ) : (
                <div className="relative group/row">
                  {epPage > 0 && (
                    <button 
                      type="button"
                      tabIndex={-1}
                      data-gamepad-ignore="true"
                      onClick={() => setEpPage(prev => Math.max(0, prev - 1))}
                      className="absolute -left-14 top-[45%] -translate-y-1/2 z-40 w-12 h-12 flex items-center justify-center rounded-full lype-glass-pill text-white opacity-0 group-hover/row:opacity-100 transition-all duration-300 hover:!bg-white hover:!text-black outline-none focus:outline-none"
                    >
                      <svg className="w-7 h-7 pr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" /></svg>
                    </button>
                  )}

                  <div
                    data-gamepad-carousel-viewport="true"
                    onScroll={(e) => {
                      if (e.currentTarget.scrollLeft !== 0) {
                        e.currentTarget.scrollLeft = 0;
                      }
                    }}
                    className="overflow-hidden px-2.5 py-4 -mx-2.5 -my-4"
                  >
                    <div 
                      data-gamepad-row="carousel"
                      className="flex w-full gap-4 will-change-transform transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                      style={{ transform: `translate3d(calc(-${epPage * 100}% - ${epPage * 1}rem), 0, 0)` }} 
                    >
                      {episodes.map((ep, epIdx) => {
                        const epHasThumb = Boolean(
                          ep?.ImageTags?.Primary || (ep?.SeriesId && ep?.SeriesPrimaryImageTag)
                        );
                        const epImg = epHasThumb
                          ? getItemImageUrl(ep, { type: 'Primary', preset: 'episode' })
                          : '';
                        const isEpLoaded = Boolean(epImg && isImageLoaded(epImg));
                        const epPlayable = hasPlayableMedia(ep);
                        let epRuntime = "";
                        if (ep.RunTimeTicks) {
                          epRuntime = `${Math.floor(ep.RunTimeTicks / 600000000)} min`;
                        }

                        let epProgress = 0;
                        if (ep.UserData && ep.UserData.PlayedPercentage) {
                          epProgress = ep.UserData.PlayedPercentage;
                        } else if (ep.UserData && ep.UserData.PlaybackPositionTicks && ep.RunTimeTicks) {
                          epProgress = (ep.UserData.PlaybackPositionTicks / ep.RunTimeTicks) * 100;
                        }

                        const itemPage = Math.floor(epIdx / 5);
                        const isVisibleInPage = itemPage === epPage;

                        return (
                          <button
                            key={ep.Id}
                            type="button"
                            aria-disabled={!epPlayable ? 'true' : undefined}
                            data-gamepad-visible-in-row={isVisibleInPage ? 'true' : 'false'}
                            onFocus={() => {
                              if (itemPage !== epPage) setEpPage(itemPage);
                            }}
                            onClick={() => {
                              if (!epPlayable) {
                                setContextToast('Aguardando dados de mídia deste episódio na biblioteca…');
                                setTimeout(() => setContextToast(null), 3000);
                                return;
                              }
                              handlePlayEpisode(ep);
                            }}
                            className={`gamepad-card box-border relative flex-none w-[calc((100%-4rem)/5)] aspect-[16/10] rounded-xl overflow-hidden text-left bg-neutral-900 outline-none focus:outline-none focus-visible:outline-none border-2 border-transparent hover:border-white shadow-lg ${
                              epPlayable ? 'cursor-pointer' : 'cursor-not-allowed opacity-85'
                            }`}
                          >
                            {epImg && (
                              <img 
                                src={epImg} 
                                alt={ep.Name} 
                                loading={isVisibleInPage || isEpLoaded ? 'eager' : 'lazy'}
                                decoding={isEpLoaded ? 'sync' : 'async'}
                                onLoad={() => markImageLoaded(epImg)}
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                }}
                                className="absolute inset-0 w-full h-full object-cover"
                              />
                            )}
                            
                            <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/50 to-black/10" />
                            
                            <div className="absolute inset-0 p-5 flex flex-col justify-end">
                              <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest mb-1">
                                Episódio {ep.IndexNumber}
                              </p>
                              <h3 className="text-white font-bold text-lg leading-tight mb-2 truncate">
                                {ep.Name}
                              </h3>
                              <p className="text-white/60 text-xs line-clamp-3 leading-relaxed mb-3">
                                {ep.Overview || "Sinopse não disponível."}
                              </p>
                              <div className="flex items-center justify-between gap-2">
                                {epPlayable ? (
                                  <div className="flex items-center gap-1.5 text-white/80 text-xs font-semibold">
                                    <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
                                    {epRuntime || 'Disponível'}
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-1.5 text-amber-200/90 text-xs font-semibold">
                                    <span
                                      aria-hidden="true"
                                      className="w-3 h-3 rounded-full border-2 border-amber-200/30 border-t-amber-200 animate-spin shrink-0"
                                    />
                                    <span>Aguardando mídia…</span>
                                  </div>
                                )}

                                <div className="flex items-center gap-1.5">
                                  <span
                                    role="button"
                                    tabIndex={-1}
                                    data-gamepad-ignore="true"
                                    title={ep.UserData?.Played ? "Marcar como não assistido" : "Marcar como assistido"}
                                    onClick={(e) => handleToggleEpisodePlayed(e, ep)}
                                    className={`relative z-20 w-7 h-7 rounded-lg border backdrop-blur-sm flex items-center justify-center transition-all duration-200 cursor-pointer ${
                                      ep.UserData?.Played
                                        ? 'text-red-500 bg-red-500/15 hover:bg-red-500/25 border-red-500/40 hover:border-red-500/60'
                                        : 'text-white/80 hover:text-white bg-black/60 hover:bg-white/20 border-white/15 hover:border-white/35'
                                    }`}
                                  >
                                    <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M5 13l4 4L19 7" />
                                    </svg>
                                  </span>

                                  <span
                                    role="button"
                                    tabIndex={-1}
                                    data-gamepad-ignore="true"
                                    title="Informações sobre mídia do episódio"
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      setMediaInfoTargetItem(ep);
                                      setIsMediaInfoModalOpen(true);
                                    }}
                                    className="relative z-20 w-7 h-7 rounded-lg bg-black/60 hover:bg-white/20 backdrop-blur-sm border border-white/15 hover:border-white/35 flex items-center justify-center text-white/75 hover:text-white transition-all duration-200 cursor-pointer"
                                  >
                                    <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        strokeWidth={2}
                                        d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                                      />
                                    </svg>
                                  </span>

                                  <span
                                    role="button"
                                    tabIndex={-1}
                                    data-gamepad-ignore="true"
                                    title="Editar legendas do episódio"
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      setSubtitleTargetItem(ep);
                                      setIsSubtitleModalOpen(true);
                                    }}
                                    className="relative z-20 w-7 h-7 rounded-lg bg-black/60 hover:bg-white/20 backdrop-blur-sm border border-white/15 hover:border-white/35 flex items-center justify-center text-white/75 hover:text-white transition-all duration-200 cursor-pointer"
                                  >
                                    <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        strokeWidth={2}
                                        d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z"
                                      />
                                    </svg>
                                  </span>
                                </div>
                              </div>
                            </div>

                            {epProgress > 0 && (
                              <div className="absolute inset-x-0 bottom-0 h-1.5 bg-white/20">
                                <div
                                  className="h-full bg-white"
                                  style={{ width: `${Math.min(100, Math.max(3, epProgress))}%` }}
                                />
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {epPage < totalEpPages - 1 && (
                    <button 
                      type="button"
                      tabIndex={-1}
                      data-gamepad-ignore="true"
                      onClick={() => setEpPage(prev => Math.min(totalEpPages - 1, prev + 1))}
                      className="absolute -right-14 top-[45%] -translate-y-1/2 z-40 w-12 h-12 flex items-center justify-center rounded-full lype-glass-pill text-white opacity-0 group-hover/row:opacity-100 transition-all duration-300 hover:!bg-white hover:!text-black outline-none focus:outline-none"
                    >
                      <svg className="w-7 h-7 pl-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" /></svg>
                    </button>
                  )}
                </div>
                )}
              </div>
            )}

            {relatedItems.length > 0 && (
              <div className="px-24">
                <h2 className="text-white text-2xl font-bold mb-6">Títulos Relacionados</h2>
                
                <div className="relative group/rel">
                  {safeRelPage > 0 && (
                    <button 
                      type="button"
                      tabIndex={-1}
                      data-gamepad-ignore="true"
                      onClick={() => setRelPage(Math.max(0, safeRelPage - 1))}
                      className="absolute -left-14 top-[45%] -translate-y-1/2 z-40 w-12 h-12 flex items-center justify-center rounded-full lype-glass-pill text-white opacity-0 group-hover/rel:opacity-100 transition-all duration-300 hover:!bg-white hover:!text-black outline-none focus:outline-none"
                    >
                      <svg className="w-7 h-7 pr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" /></svg>
                    </button>
                  )}

                  <div
                    data-gamepad-carousel-viewport="true"
                    onScroll={(e) => {
                      if (e.currentTarget.scrollLeft !== 0) {
                        e.currentTarget.scrollLeft = 0;
                      }
                    }}
                    className="overflow-hidden px-2.5 py-4 -mx-2.5 -my-4"
                  >
                    <div 
                      data-gamepad-row="carousel"
                      className="flex w-full gap-4 will-change-transform transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                      style={{
                        transform: `translate3d(calc(-${relStartIndex} * ((100% + 1rem) / ${RELATED_PAGE_SIZE})), 0, 0)`,
                      }}
                    >
                      {relatedItems.map((rel, relIdx) => {
                        const relImg = getItemImageUrl(rel, { type: 'Primary', preset: 'poster' });
                        const isRelLoaded = Boolean(relImg && isImageLoaded(relImg));
                        const isVisibleInPage =
                          relatedItems.length <= RELATED_PAGE_SIZE ||
                          (relIdx >= relStartIndex && relIdx < relStartIndex + RELATED_PAGE_SIZE);

                        return (
                          <button
                            key={rel.Id}
                            type="button"
                            data-gamepad-visible-in-row={isVisibleInPage ? 'true' : 'false'}
                            onFocus={() => {
                              if (
                                relIdx < relStartIndex ||
                                relIdx >= relStartIndex + RELATED_PAGE_SIZE
                              ) {
                                setRelPage(
                                  Math.min(totalRelPages - 1, Math.floor(relIdx / RELATED_PAGE_SIZE))
                                );
                              }
                            }}
                            onClick={() => handleRelatedClick(rel)}
                            className="gamepad-card box-border relative flex-none w-[calc((100%-7rem)/8)] aspect-[2/3] rounded-xl overflow-hidden outline-none focus:outline-none focus-visible:outline-none border-2 border-transparent hover:border-white shadow-xl bg-neutral-900 cursor-pointer block p-0 group"
                          >
                            <PosterArtwork
                              item={rel}
                              src={relImg}
                              alt={rel.Name}
                              loading={isVisibleInPage || isRelLoaded ? 'eager' : 'lazy'}
                              decoding={isRelLoaded ? 'sync' : 'async'}
                              onLoad={() => markImageLoaded(relImg)}
                              isPreparing={isItemPreparing(rel)}
                            />

                            {rel.Type === 'Movie' && (
                              <span
                                role="button"
                                tabIndex={-1}
                                data-gamepad-ignore="true"
                                title={rel.UserData?.Played ? 'Marcar como não assistido' : 'Marcar como assistido'}
                                onClick={(e) => handleToggleRelatedPlayed(e, rel)}
                                className={`absolute top-2.5 right-2.5 z-30 w-8 h-8 rounded-full flex items-center justify-center backdrop-blur-md shadow-lg transition-all duration-200 opacity-0 group-hover:opacity-100 pointer-events-none group-hover:pointer-events-auto cursor-pointer hover:scale-110 active:scale-95 ${
                                  rel.UserData?.Played
                                    ? 'text-red-500 bg-black/75 hover:bg-black/90 border border-red-500/50'
                                    : 'text-white bg-black/60 hover:bg-black/85 border border-white/25 hover:border-white/50'
                                }`}
                              >
                                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M5 13l4 4L19 7" />
                                </svg>
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {safeRelPage < totalRelPages - 1 && (
                    <button 
                      type="button"
                      tabIndex={-1}
                      data-gamepad-ignore="true"
                      onClick={() => setRelPage(Math.min(totalRelPages - 1, safeRelPage + 1))}
                      className="absolute -right-14 top-[45%] -translate-y-1/2 z-40 w-12 h-12 flex items-center justify-center rounded-full lype-glass-pill text-white opacity-0 group-hover/rel:opacity-100 transition-all duration-300 hover:!bg-white hover:!text-black outline-none focus:outline-none"
                    >
                      <svg className="w-7 h-7 pl-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" /></svg>
                    </button>
                  )}
                </div>
              </div>
            )}
            
          </div>
        )}
      </div>

      {/* MODAL DE GERENCIAMENTO DE LEGENDAS */}
      {isSubtitleModalOpen && (
        <SubtitleModal
          item={subtitleTargetItem || fullItem}
          parentItem={subtitleTargetItem ? fullItem : null}
          onClose={() => {
            setIsSubtitleModalOpen(false);
            setSubtitleTargetItem(null);
          }}
          onRefreshItem={async (updatedItem) => {
            if (subtitleTargetItem) {
              if (updatedItem && updatedItem.Id === subtitleTargetItem.Id) {
                setSubtitleTargetItem(updatedItem);
              }
              await fetchEpisodes(selectedSeason);
            } else {
              if (updatedItem) {
                setFullItem(updatedItem);
                setCurrentItem(updatedItem);
              }
              await fetchDetails();
            }
          }}
        />
      )}

      {/* MODAL DE GERENCIAMENTO E BUSCA DE IMAGENS */}
      {isImageEditorOpen && (
        <ImageEditorModal
          item={fullItem}
          onClose={() => setIsImageEditorOpen(false)}
          onImagesUpdated={async () => {
            restoredFromSnapshotRef.current = null;
            const newVer = bumpImageCacheBuster(currentItem.Id);
            setImageVersion(newVer);
            setLogoError(false);
            const freshData = await fetchDetails();
            if (onImagesChanged) onImagesChanged(currentItem.Id, freshData);
          }}
        />
      )}

      {/* MODAL DE IDENTIFICAÇÃO DE METADADOS */}
      {isIdentifyModalOpen && (
        <IdentifyModal
          item={fullItem}
          onClose={() => setIsIdentifyModalOpen(false)}
          onIdentified={async () => {
            restoredFromSnapshotRef.current = null;
            setIsIdentifyModalOpen(false);
            const newVer = bumpImageCacheBuster(currentItem.Id);
            setImageVersion(newVer);
            setLogoError(false);
            const freshData = await fetchDetails();
            if (fullItem.Type === 'Series' && selectedSeason) {
              await fetchEpisodes(selectedSeason);
            }
            if (onImagesChanged) onImagesChanged(currentItem.Id, freshData);
            setContextToast('Título identificado com sucesso!');
            setTimeout(() => setContextToast(null), 3500);
          }}
        />
      )}

      {/* MODAL DE INFORMAÇÕES SOBRE MÍDIA */}
      {isMediaInfoModalOpen && (
        <MediaInfoModal
          item={mediaInfoTargetItem || fullItem}
          onClose={() => {
            setIsMediaInfoModalOpen(false);
            setMediaInfoTargetItem(null);
          }}
        />
      )}

      {/* MODAL DE LEITURA COMPLETA DA SINOPSE */}
      {isSynopsisModalOpen && hasSynopsis && (
        <div
          onClick={() => setIsSynopsisModalOpen(false)}
          onWheel={(e) => e.stopPropagation()}
          className="fixed inset-0 z-[130] bg-black/80 backdrop-blur-md flex items-center justify-center p-4 sm:p-6 animate-in fade-in duration-200 select-none"
        >
          <div
            data-gamepad-scope="synopsis-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="synopsis-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[80vh] sm:max-h-[85vh] lype-glass-modal rounded-3xl flex flex-col overflow-hidden text-white animate-in zoom-in-95 duration-200"
          >
            {/* Cabeçalho do Modal */}
            <div className="px-6 sm:px-7 py-5 bg-white/[0.02] border-b border-white/[0.08] flex items-start justify-between gap-4 shrink-0">
              <div className="min-w-0">
                <span className="block text-[11px] font-bold uppercase tracking-widest text-white/45 mb-1">
                  Sinopse
                </span>
                <h2
                  id="synopsis-modal-title"
                  className="text-xl sm:text-2xl font-extrabold tracking-tight text-white leading-snug break-words"
                >
                  {fullItem.Name || currentItem.Name}
                </h2>
              </div>

              <button
                ref={synopsisCloseBtnRef}
                type="button"
                data-gamepad-autofocus="true"
                onClick={() => setIsSynopsisModalOpen(false)}
                title="Fechar (ESC)"
                aria-label="Fechar sinopse"
                className="!p-0 w-9 h-9 !rounded-full lype-glass-pill flex items-center justify-center text-white/75 hover:text-white hover:!bg-white/20 focus:outline-none focus:ring-2 focus:ring-white transition-all duration-200 shrink-0 cursor-pointer"
              >
                <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Corpo Rolável com a Sinopse Completa */}
            <div
              ref={synopsisModalBodyRef}
              data-gamepad-scroll-container="true"
              className="px-6 sm:px-7 py-6 overflow-y-auto overscroll-contain flex-1 min-h-0"
            >
              <p className="text-white/90 text-base sm:text-lg leading-relaxed font-normal whitespace-pre-line break-words select-text">
                {synopsisText}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
