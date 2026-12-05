// src/components/SubtitleModal.jsx
import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import {
  uploadSubtitle,
  deleteSubtitle,
  verifySubtitleStreamRegistered,
  fetchItemFullDetails,
} from '../api/jellyfin';
import {
  searchOpenSubtitles,
  downloadOpenSubtitlesSubtitle,
  mapOpenSubtitlesLangToJellyfin,
  calculateSubtitleCompatibility,
  OPENSUBTITLES_LANGUAGES,
} from '../api/opensubtitles';

const LOCAL_LANGUAGE_OPTIONS = [
  { label: 'Português (Brasil)', value: 'pob' },
  { label: 'Português', value: 'por' },
  { label: 'Inglês (English)', value: 'eng' },
  { label: 'Espanhol (Español)', value: 'spa' },
  { label: 'Francês (Français)', value: 'fre' },
  { label: 'Italiano (Italiano)', value: 'ita' },
  { label: 'Alemão (Deutsch)', value: 'ger' },
  { label: 'Japonês (日本語)', value: 'jpn' },
  { label: 'Coreano (한국어)', value: 'kor' },
  { label: 'Chinês (中文)', value: 'chi' },
  { label: 'Russo (Русский)', value: 'rus' },
];

const ALLOWED_EXTENSIONS = ['srt', 'ass', 'ssa', 'vtt', 'sub', 'smi', 'dfxp', 'ttml'];

export default function SubtitleModal({ item, parentItem, onClose, onRefreshItem }) {
  const fileInputRef = useRef(null);

  // Estado interno sincronizado para refletir indexações e uploads instantaneamente
  const [internalItem, setInternalItem] = useState(item);

  useEffect(() => {
    setInternalItem(item);
  }, [item]);

  const currentTargetId = internalItem?.Id || item?.Id;
  const isEpisode = (internalItem?.Type || item?.Type) === 'Episode';
  const itemKindLabel = isEpisode ? 'episódio' : 'filme';

  // Modo de visualização: 'manage' (gerenciamento local) ou 'search' (pesquisa online no OpenSubtitles)
  const [viewMode, setViewMode] = useState('manage');

  // Estados do upload manual
  const [selectedFile, setSelectedFile] = useState(null);
  const [language, setLanguage] = useState('pob');
  const [isForced, setIsForced] = useState(false);
  const [isHearingImpaired, setIsHearingImpaired] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deletingIndex, setDeletingIndex] = useState(null);
  const [statusMsg, setStatusMsg] = useState(null);

  // Estados da Instalação Online (Três Estados Claramente Diferenciados)
  const [onlineInstallState, setOnlineInstallState] = useState(null);
  const [installedSubIds, setInstalledSubIds] = useState(() => new Set());
  const [checkingAgain, setCheckingAgain] = useState(false);
  const [showSearchDetails, setShowSearchDetails] = useState(false);
  const [showInstallDetails, setShowInstallDetails] = useState(false);

  // Toast compacto de sucesso (5s com pausa em hover/foco e limpeza de timer)
  const [successToast, setSuccessToast] = useState(null);
  const [isToastPaused, setIsToastPaused] = useState(false);
  const toastTimerRef = useRef(null);
  const toastRemainingMsRef = useRef(5000);
  const toastStartedAtRef = useRef(0);

  const dismissSuccessToast = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setSuccessToast(null);
    setIsToastPaused(false);
  }, []);

  const showSuccessToast = useCallback((message) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    toastRemainingMsRef.current = 5000;
    toastStartedAtRef.current = Date.now();
    setIsToastPaused(false);
    setSuccessToast({ id: Date.now() + Math.random(), message });
  }, []);

  useEffect(() => {
    if (!successToast) return;

    if (isToastPaused) {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
        const elapsed = Date.now() - toastStartedAtRef.current;
        toastRemainingMsRef.current = Math.max(0, toastRemainingMsRef.current - elapsed);
      }
      return;
    }

    const delay = Math.max(200, toastRemainingMsRef.current);
    toastStartedAtRef.current = Date.now();
    const activeToastId = successToast.id;

    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setSuccessToast((prev) => (prev?.id === activeToastId ? null : prev));
    }, delay);

    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [successToast, isToastPaused]);

  // Metadados do arquivo local e streams de vídeo
  const mediaSource = internalItem?.MediaSources?.[0] || item?.MediaSources?.[0] || null;
  const allStreams = mediaSource?.MediaStreams || [];
  const videoStream = allStreams.find((s) => s.Type === 'Video') || null;

  const rawPath = mediaSource?.Path || internalItem?.Path || internalItem?.Name || '';
  const fileName = rawPath.split(/[\\/]/).pop() || internalItem?.Name || '';

  // Extração de Identificadores Externos (IMDb / TMDb / Temporada / Episódio)
  const imdbId = useMemo(() => {
    return (
      internalItem?.ProviderIds?.Imdb ||
      internalItem?.ProviderIds?.imdb ||
      item?.ProviderIds?.Imdb ||
      item?.ProviderIds?.imdb ||
      null
    );
  }, [internalItem, item]);

  const tmdbId = useMemo(() => {
    return (
      internalItem?.ProviderIds?.Tmdb ||
      internalItem?.ProviderIds?.tmdb ||
      item?.ProviderIds?.Tmdb ||
      item?.ProviderIds?.tmdb ||
      null
    );
  }, [internalItem, item]);

  const parentImdbId = useMemo(() => {
    return parentItem?.ProviderIds?.Imdb || parentItem?.ProviderIds?.imdb || null;
  }, [parentItem]);

  const parentTmdbId = useMemo(() => {
    return parentItem?.ProviderIds?.Tmdb || parentItem?.ProviderIds?.tmdb || null;
  }, [parentItem]);

  const seasonNumber = isEpisode
    ? internalItem?.ParentIndexNumber ?? item?.ParentIndexNumber ?? null
    : null;
  const episodeNumber = isEpisode
    ? internalItem?.IndexNumber ?? item?.IndexNumber ?? null
    : null;

  // Termo padrão de busca textual
  const defaultQuery = useMemo(() => {
    if (isEpisode) {
      const seriesTitle =
        internalItem?.SeriesName || item?.SeriesName || parentItem?.Name || '';
      if (seriesTitle && seasonNumber && episodeNumber) {
        return `${seriesTitle} S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(2, '0')}`;
      }
      return seriesTitle || fileName.replace(/\.[^.]+$/, '');
    }
    const movieTitle = internalItem?.Name || item?.Name || '';
    const prodYear = internalItem?.ProductionYear || item?.ProductionYear;
    if (movieTitle && prodYear) {
      return `${movieTitle} ${prodYear}`;
    }
    return movieTitle || fileName.replace(/\.[^.]+$/, '');
  }, [isEpisode, internalItem, item, parentItem, seasonNumber, episodeNumber, fileName]);

  // Estados da Pesquisa Online (OpenSubtitles)
  const [searchQuery, setSearchQuery] = useState(defaultQuery);
  const [searchLanguage, setSearchLanguage] = useState('pt-br');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState([]);
  const [searchError, setSearchError] = useState(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [downloadingSubId, setDownloadingSubId] = useState(null);
  const [downloadStep, setDownloadStep] = useState(null); // 'downloading' | 'uploading' | 'verifying'

  // Lista de legendas embutidas ocultadas localmente caso o usuário remova uma faixa interna do MKV
  const storageKey = `lypeflix_hidden_subs_${currentTargetId}`;
  const [hiddenIndices, setHiddenIndices] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      setHiddenIndices(saved ? JSON.parse(saved) : []);
    } catch {
      setHiddenIndices([]);
    }
  }, [storageKey]);

  // Escuta evento de voltar (Gamepad Back / Escape em cascata)
  useEffect(() => {
    const handleBackEvent = (e) => {
      if (viewMode === 'search') {
        e.preventDefault();
        setViewMode('manage');
      }
    };
    window.addEventListener('lypeflix-subtitle-back', handleBackEvent);
    return () => window.removeEventListener('lypeflix-subtitle-back', handleBackEvent);
  }, [viewMode]);

  const showMessage = useCallback((type, text) => {
    setStatusMsg({ type, text });
  }, []);

  // Extrai todas as streams de legenda do item atual
  const subtitleStreams = allStreams
    .filter((s) => s.Type === 'Subtitle')
    .filter((s) => !hiddenIndices.includes(s.Index));

  const formatSubtitleTitle = (stream) => {
    if (stream.DisplayTitle) return stream.DisplayTitle;
    const parts = [];
    if (stream.Title) parts.push(stream.Title);
    if (stream.Language) parts.push(stream.Language.toUpperCase());
    if (stream.Codec) parts.push(stream.Codec.toUpperCase());
    return parts.length > 0 ? parts.join(' - ') : `Legenda #${stream.Index}`;
  };

  // Converte o arquivo selecionado para Base64 puro (sem prefixo data:...)
  const readFileAsBase64 = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const base64 = result.includes(',') ? result.split(',')[1] : result;
        resolve(base64);
      };
      reader.onerror = (err) => reject(err);
      reader.readAsDataURL(file);
    });

  const handleFileSelect = useCallback(
    (file) => {
      if (!file) return;
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      if (!ALLOWED_EXTENSIONS.includes(ext)) {
        showMessage(
          'error',
          `Formato ".${ext}" não suportado. Selecione um arquivo .srt, .ass, .ssa, .vtt, .sub, .smi, .dfxp ou .ttml.`
        );
        return;
      }
      setSelectedFile(file);
      setStatusMsg(null);
    },
    [showMessage]
  );

  // Escuta o evento nativo de Drag & Drop do Tauri (quando o usuário arrasta um arquivo do Windows Explorer)
  useEffect(() => {
    let unlisten = null;
    let mounted = true;

    const setupTauriDragDrop = async () => {
      try {
        const webview = getCurrentWebview();
        unlisten = await webview.onDragDropEvent(async (event) => {
          if (!mounted) return;
          const { type, paths } = event.payload || {};

          if (type === 'enter' || type === 'over') {
            setIsDragging(true);
          } else if (type === 'leave') {
            setIsDragging(false);
          } else if (type === 'drop') {
            setIsDragging(false);
            if (paths && paths.length > 0) {
              const droppedPath = paths[0];
              const ext = droppedPath.split('.').pop()?.toLowerCase() || '';
              if (!ALLOWED_EXTENSIONS.includes(ext)) {
                showMessage(
                  'error',
                  `Formato ".${ext}" não suportado. Solte um arquivo .srt, .ass, .ssa, .vtt, .sub, .smi, .dfxp ou .ttml.`
                );
                return;
              }
              try {
                const payload = await invoke('read_subtitle_file', { path: droppedPath });
                if (payload && payload.base64) {
                  setSelectedFile({
                    name: payload.name,
                    size: payload.size,
                    base64: payload.base64,
                  });
                  setStatusMsg(null);
                }
              } catch (err) {
                console.error('Erro ao ler arquivo arrastado via Tauri:', err);
                showMessage('error', 'Não foi possível ler o arquivo solto.');
              }
            }
          }
        });
      } catch (err) {
        console.warn('Tauri drag-drop listener fallback para HTML5:', err);
      }
    };

    setupTauriDragDrop();

    return () => {
      mounted = false;
      if (unlisten) unlisten();
    };
  }, [showMessage]);

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFileSelect(e.dataTransfer.files[0]);
    }
  };

  // Enviar nova legenda para o servidor Jellyfin (Upload Manual)
  const handleUpload = async () => {
    if (!selectedFile) {
      showMessage('error', 'Selecione ou arraste um arquivo de legenda primeiro.');
      return;
    }

    setUploading(true);
    setStatusMsg(null);

    try {
      const format = selectedFile.name.split('.').pop()?.toLowerCase() || 'srt';
      const base64Data = selectedFile.base64
        ? selectedFile.base64
        : await readFileAsBase64(selectedFile);

      const prevExternalCount = subtitleStreams.filter((s) => s.IsExternal).length;

      await uploadSubtitle(currentTargetId, {
        language,
        format,
        isForced,
        isHearingImpaired,
        data: base64Data,
      });

      const { verified, itemData } = await verifySubtitleStreamRegistered(
        currentTargetId,
        prevExternalCount,
        language,
        5
      );

      const uploadedName = selectedFile.name;
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';

      if (itemData) {
        setInternalItem(itemData);
      }

      if (onRefreshItem) {
        await onRefreshItem(itemData);
      }

      if (verified) {
        showSuccessToast('Legenda adicionada e disponível para reprodução.');
      } else {
        showMessage(
          'info',
          `Legenda "${uploadedName}" enviada ao servidor Jellyfin. Indexação em processamento.`
        );
      }
    } catch (err) {
      console.error('Erro ao enviar legenda:', err);
      showMessage(
        'error',
        'Não foi possível enviar a legenda. Verifique se sua conta possui permissão no servidor Jellyfin.'
      );
    } finally {
      setUploading(false);
    }
  };

  // Remover legenda existente
  const handleDelete = async (stream) => {
    setDeletingIndex(stream.Index);
    setStatusMsg(null);

    try {
      await deleteSubtitle(currentTargetId, stream.Index);
      const updatedItem = await fetchItemFullDetails(currentTargetId);
      if (updatedItem) {
        setInternalItem(updatedItem);
      }
      if (onRefreshItem) {
        await onRefreshItem(updatedItem);
      }
      showMessage(
        'success',
        `Legenda "${formatSubtitleTitle(stream)}" removida com sucesso!`
      );
    } catch (err) {
      console.warn('Aviso ao excluir legenda no servidor:', err);
      if (!stream.IsExternal) {
        const updated = [...hiddenIndices, stream.Index];
        setHiddenIndices(updated);
        localStorage.setItem(storageKey, JSON.stringify(updated));
        showMessage(
          'info',
          `A legenda embutida "${formatSubtitleTitle(stream)}" foi removida da lista.`
        );
      } else {
        showMessage('error', 'Erro ao remover a legenda do servidor. Verifique suas permissões.');
      }
    } finally {
      setDeletingIndex(null);
    }
  };

  const handleRestoreHidden = () => {
    setHiddenIndices([]);
    localStorage.removeItem(storageKey);
    showMessage('info', 'Legendas embutidas originais restauradas na lista.');
  };

  // ==========================================================================
  // PESQUISA ONLINE NO OPENSUBTITLES.COM
  // ==========================================================================

  const executeOnlineSearch = useCallback(
    async (queryToSearch, langToSearch) => {
      setSearching(true);
      setSearchError(null);
      setHasSearched(true);

      try {
        const results = await searchOpenSubtitles({
          query: queryToSearch?.trim() || null,
          imdbId,
          tmdbId,
          seasonNumber,
          episodeNumber,
          parentImdbId,
          parentTmdbId,
          language: langToSearch || 'pt-br',
        });

        // Enriquece cada resultado com a análise de compatibilidade frente ao arquivo local
        const enriched = (results || []).map((sub) => {
          const compatibility = calculateSubtitleCompatibility(sub, fileName, videoStream);
          return {
            ...sub,
            compatibility,
          };
        });

        // Ordena por pontuação de compatibilidade decrescente; desempate por downloads
        enriched.sort((a, b) => {
          if (b.compatibility.score !== a.compatibility.score) {
            return b.compatibility.score - a.compatibility.score;
          }
          return (b.download_count || 0) - (a.download_count || 0);
        });

        setSearchResults(enriched);
      } catch (err) {
        console.error('Erro ao pesquisar legendas no OpenSubtitles:', err);
        setSearchError(
          typeof err === 'string'
            ? err
            : 'Erro ao conectar à API do OpenSubtitles.com. Verifique suas credenciais em Menu > Integrações.'
        );
        setSearchResults([]);
      } finally {
        setSearching(false);
      }
    },
    [imdbId, tmdbId, seasonNumber, episodeNumber, parentImdbId, parentTmdbId, fileName, videoStream]
  );

  const handleOpenSearchMode = () => {
    setViewMode('search');
    if (!hasSearched) {
      executeOnlineSearch(searchQuery, searchLanguage);
    }
  };

  const handleManualSearchSubmit = (e) => {
    if (e) e.preventDefault();
    executeOnlineSearch(searchQuery, searchLanguage);
  };

  const handleLanguageChange = (newLang) => {
    setSearchLanguage(newLang);
    executeOnlineSearch(searchQuery, newLang);
  };

  const handleDownloadAndInstall = async (sub) => {
    if (!sub || !sub.file_id) return;
    setStatusMsg(null);

    const targetJellyfinLang = mapOpenSubtitlesLangToJellyfin(sub.language);
    const cleanTitle = sub.release || sub.file_name || 'Legenda';

    // 1. Verificação de Duplicação
    const existingDuplicate = subtitleStreams.find((s) => {
      if (!s.IsExternal) return false;
      const sLang = (s.Language || '').toLowerCase();
      if (sLang !== targetJellyfinLang) return false;
      const title = (s.Title || s.DisplayTitle || '').toLowerCase();
      const rel = cleanTitle.toLowerCase();
      return title && rel && (title.includes(rel) || rel.includes(title));
    });

    if (existingDuplicate) {
      const confirmOverwrite = window.confirm(
        `Uma legenda similar em ${sub.language.toUpperCase()} já está instalada neste título. Deseja baixar e adicionar esta nova versão mesmo assim?`
      );
      if (!confirmOverwrite) {
        return;
      }
    }

    setDownloadingSubId(sub.id);
    setDownloadStep('downloading');

    try {
      // ======================================================================
      // ESTADO 1: DOWNLOAD NO OPENSUBTITLES (Consome 1 da cota oficial)
      // ======================================================================
      const payload = await downloadOpenSubtitlesSubtitle(sub.file_id, sub.format);

      if (!payload || !payload.base64) {
        throw new Error('O arquivo de legenda baixado está vazio ou corrompido.');
      }

      const prevExternalCount = subtitleStreams.filter((s) => s.IsExternal).length;

      // Armazena payload em memória para permitir reenvio e checagens sem gastar mais cota
      const installStateBase = {
        subTitle: cleanTitle,
        subFormat: payload.format || 'srt',
        targetLang: targetJellyfinLang,
        payload,
        sub,
        prevExternalCount,
      };

      setOnlineInstallState({
        ...installStateBase,
        stage: 'downloaded',
        message: 'Download concluído no OpenSubtitles.com. Cota diária consumida.',
      });

      // ======================================================================
      // ESTADO 2: ENVIO E ACEITE PELO JELLYFIN (HTTP 200/204)
      // ======================================================================
      setDownloadStep('uploading');
      await uploadSubtitle(currentTargetId, {
        language: targetJellyfinLang,
        format: payload.format || 'srt',
        isForced: Boolean(sub.foreign_parts_only),
        isHearingImpaired: Boolean(sub.hearing_impaired),
        data: payload.base64,
      });

      setOnlineInstallState({
        ...installStateBase,
        stage: 'uploaded',
        message: 'Arquivo enviado e aceito pelo Jellyfin. Verificando indexação da faixa...',
      });

      // ======================================================================
      // ESTADO 3: VERIFICAÇÃO ATIVA DO REGISTRO EM MEDIASTREAMS
      // ======================================================================
      setDownloadStep('verifying');
      const { verified, itemData } = await verifySubtitleStreamRegistered(
        currentTargetId,
        prevExternalCount,
        targetJellyfinLang,
        5
      );

      if (itemData) {
        setInternalItem(itemData);
        if (onRefreshItem) {
          await onRefreshItem(itemData);
        }
      }

      // Transita para o modo de gerenciamento para que o usuário veja a lista e o painel de status
      setViewMode('manage');

      if (verified) {
        setInstalledSubIds((prev) => new Set(prev).add(sub.id));
        setOnlineInstallState(null);
        showSuccessToast('Legenda adicionada e disponível para reprodução.');
      } else {
        // NÃO exibe mensagem de instalação concluída antes da confirmação real
        setOnlineInstallState({
          ...installStateBase,
          stage: 'indexing',
          message:
            'Arquivo aceito pelo Jellyfin, mas a faixa externa ainda está sendo processada pelo servidor.',
        });
        showMessage(
          'info',
          `Legenda "${cleanTitle}" enviada ao servidor. A indexação ainda está em processamento no Jellyfin. Você pode verificar novamente no painel acima.`
        );
      }
    } catch (err) {
      console.error('Erro ao baixar/instalar legenda do OpenSubtitles:', err);
      const errMsg =
        typeof err === 'string'
          ? err
          : err?.message || 'Falha ao baixar e instalar a legenda. Verifique a cota ou conexão.';
      showMessage('error', errMsg);
    } finally {
      setDownloadingSubId(null);
      setDownloadStep(null);
    }
  };

  // Re-verifica se o Jellyfin finalizou a indexação da faixa sem gastar cota do OpenSubtitles
  const handleCheckIndexationAgain = async () => {
    if (!onlineInstallState) return;
    setCheckingAgain(true);
    setStatusMsg(null);

    try {
      const prevCount = onlineInstallState.prevExternalCount || 0;
      const { verified, itemData } = await verifySubtitleStreamRegistered(
        currentTargetId,
        prevCount,
        onlineInstallState.targetLang,
        4
      );

      if (itemData) {
        setInternalItem(itemData);
        if (onRefreshItem) {
          await onRefreshItem(itemData);
        }
      }

      if (verified) {
        if (onlineInstallState?.sub?.id) {
          setInstalledSubIds((prev) => new Set(prev).add(onlineInstallState.sub.id));
        }
        setOnlineInstallState(null);
        showSuccessToast('Legenda adicionada e disponível para reprodução.');
      } else {
        showMessage(
          'info',
          'O servidor Jellyfin ainda está finalizando a indexação da faixa externa. Tente verificar novamente em alguns instantes.'
        );
      }
    } catch (err) {
      console.warn('Erro ao verificar indexação:', err);
      showMessage('error', 'Não foi possível verificar a indexação no Jellyfin.');
    } finally {
      setCheckingAgain(false);
    }
  };

  // Reenvia o arquivo já baixado para o Jellyfin usando o Base64 em memória (sem gastar cota)
  const handleRetryUploadToJellyfin = async () => {
    if (!onlineInstallState?.payload?.base64) return;
    setCheckingAgain(true);
    setStatusMsg(null);

    try {
      const { payload, subTitle, targetLang, sub, prevExternalCount } = onlineInstallState;
      await uploadSubtitle(currentTargetId, {
        language: targetLang,
        format: payload.format || 'srt',
        isForced: Boolean(sub?.foreign_parts_only),
        isHearingImpaired: Boolean(sub?.hearing_impaired),
        data: payload.base64,
      });

      const { verified, itemData } = await verifySubtitleStreamRegistered(
        currentTargetId,
        prevExternalCount,
        targetLang,
        5
      );

      if (itemData) {
        setInternalItem(itemData);
        if (onRefreshItem) {
          await onRefreshItem(itemData);
        }
      }

      if (verified) {
        if (onlineInstallState?.sub?.id) {
          setInstalledSubIds((prev) => new Set(prev).add(onlineInstallState.sub.id));
        }
        setOnlineInstallState(null);
        showSuccessToast('Legenda adicionada e disponível para reprodução.');
      } else {
        showMessage(
          'info',
          'Legenda reenviada ao servidor. O Jellyfin ainda está finalizando a indexação.'
        );
      }
    } catch (err) {
      console.error('Erro ao reenviar legenda:', err);
      showMessage('error', 'Falha ao reenviar arquivo para o Jellyfin.');
    } finally {
      setCheckingAgain(false);
    }
  };

  const titleSubtitle = isEpisode
    ? [
        item?.SeriesName || parentItem?.Name,
        seasonNumber ? `T${seasonNumber}` : null,
        episodeNumber ? `Ep. ${episodeNumber}` : null,
        item?.Name,
      ]
        .filter(Boolean)
        .join(' • ')
    : `${item?.Name || ''}${item?.ProductionYear ? ` (${item.ProductionYear})` : ''}`;

  // Helper para renderizar o bloco compacto de andamento/recuperação da instalação online
  const renderCompactInstallProgress = ({ activeStep = null, state = null } = {}) => {
    const step = activeStep || (state?.stage === 'confirmed' ? 'confirmed' : state?.stage === 'uploaded' || state?.stage === 'indexing' ? 'indexing' : state?.stage === 'downloaded' ? 'uploading' : null);
    if (!step) return null;

    const downloadedDone = step !== 'downloading';
    const uploadedDone = step === 'verifying' || step === 'indexing' || step === 'confirmed';
    const confirmedDone = step === 'confirmed';

    const statusMessage =
      state?.message ||
      (step === 'downloading'
        ? 'Baixando arquivo de legenda no OpenSubtitles.com...'
        : step === 'uploading'
        ? 'Enviando legenda ao servidor Jellyfin...'
        : 'Arquivo enviado. Aguardando indexação na biblioteca...');

    return (
      <div className="mt-3 pt-3 border-t border-white/[0.06] space-y-2.5 animate-in fade-in duration-200">
        {/* Linha de mensagem */}
        <div className="flex items-center justify-between gap-3 text-xs">
          <p className="text-white/75">{statusMessage}</p>
          {state?.stage === 'confirmed' && (
            <button
              type="button"
              onClick={() => setOnlineInstallState(null)}
              className="!p-0 w-6 h-6 rounded-md !bg-transparent !border-0 !shadow-none flex items-center justify-center text-white/45 hover:text-white cursor-pointer shrink-0"
              title="Dispensar aviso"
              aria-label="Dispensar aviso"
            >
              <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>

        {/* Etapas reais em linha compacta + Ações de recuperação */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs">
            {/* Etapa 1: Download */}
            <span className={`inline-flex items-center gap-1.5 ${downloadedDone ? 'text-white' : 'text-white/80'}`}>
              {downloadedDone ? (
                <svg className="w-3.5 h-3.5 shrink-0 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M5 13l4 4L19 7" />
                </svg>
              ) : (
                <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
              )}
              <span>{downloadedDone ? 'Baixado' : 'Baixando'}</span>
            </span>

            <span className="w-4 h-[1px] bg-white/20" />

            {/* Etapa 2: Envio ao Jellyfin */}
            <span
              className={`inline-flex items-center gap-1.5 ${
                uploadedDone ? 'text-white' : step === 'uploading' ? 'text-white/85' : 'text-white/40'
              }`}
            >
              {uploadedDone ? (
                <svg className="w-3.5 h-3.5 shrink-0 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M5 13l4 4L19 7" />
                </svg>
              ) : step === 'uploading' ? (
                <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
              ) : (
                <span className="w-2 h-2 rounded-full bg-white/25 shrink-0" />
              )}
              <span>{uploadedDone ? 'Enviado' : step === 'uploading' ? 'Enviando' : 'Envio'}</span>
            </span>

            <span className="w-4 h-[1px] bg-white/20" />

            {/* Etapa 3: Indexação / Confirmação */}
            <span
              className={`inline-flex items-center gap-1.5 ${
                confirmedDone
                  ? 'text-white font-medium'
                  : uploadedDone
                  ? 'text-white/85'
                  : 'text-white/40'
              }`}
            >
              {confirmedDone ? (
                <svg className="w-3.5 h-3.5 shrink-0 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M5 13l4 4L19 7" />
                </svg>
              ) : uploadedDone ? (
                <span className="w-3.5 h-3.5 border-2 border-white/80 border-t-transparent rounded-full animate-spin shrink-0" />
              ) : (
                <span className="w-2 h-2 rounded-full bg-white/25 shrink-0" />
              )}
              <span>{confirmedDone ? 'Confirmada' : 'Indexando'}</span>
            </span>
          </div>

          {/* Botões de recuperação quando aceito pelo servidor mas ainda não confirmado */}
          {state && state.stage !== 'confirmed' && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCheckIndexationAgain}
                disabled={checkingAgain}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg lype-glass-pill text-xs font-semibold text-white/95 hover:text-white focus:ring-2 focus:ring-white cursor-pointer outline-none disabled:opacity-45"
              >
                {checkingAgain ? (
                  <span className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
                ) : (
                  <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                    />
                  </svg>
                )}
                <span>Verificar indexação</span>
              </button>

              <button
                type="button"
                onClick={handleRetryUploadToJellyfin}
                disabled={checkingAgain}
                title="Reenvia o mesmo arquivo já baixado sem gastar cota do OpenSubtitles"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg lype-glass-pill text-xs font-semibold text-white/80 hover:text-white focus:ring-2 focus:ring-white cursor-pointer outline-none disabled:opacity-45"
              >
                <span>Reenviar ao Jellyfin</span>
              </button>
            </div>
          )}
        </div>

        {/* Detalhes expansíveis (quando há estado salvo) */}
        {state && (
          <div>
            <button
              type="button"
              onClick={() => setShowInstallDetails((prev) => !prev)}
              className="!p-0 !bg-transparent !border-0 !shadow-none inline-flex items-center gap-1 text-[11px] text-white/50 hover:text-white/85 cursor-pointer outline-none"
            >
              <svg
                className={`w-3 h-3 shrink-0 transition-transform ${showInstallDetails ? 'rotate-90' : ''}`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M9 5l7 7-7 7" />
              </svg>
              <span>Detalhes</span>
            </button>

            {showInstallDetails && (
              <p className="mt-1.5 text-[11px] text-white/55 break-all">
                Arquivo: {state.subTitle} • Formato: {state.subFormat?.toUpperCase() || 'SRT'} • OpenSubtitles → Jellyfin (cota diária consumida apenas no download inicial)
              </p>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      onClick={() => {
        if (viewMode === 'search') {
          setViewMode('manage');
        } else {
          onClose();
        }
      }}
      className="fixed inset-0 z-[120] bg-black/55 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 animate-in fade-in duration-200 select-none"
    >
      <div
        data-gamepad-scope="subtitle-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[92vh] lype-glass-modal !bg-[linear-gradient(180deg,rgba(18,18,24,0.68)_0%,rgba(8,8,12,0.78)_100%)] !backdrop-blur-2xl !border-white/[0.12] !shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12),0_24px_64px_rgba(0,0,0,0.85)] rounded-2xl flex flex-col overflow-hidden text-white"
      >
        {/* CABEÇALHO DA JANELA */}
        <header
          data-gamepad-row="subtitle-modal-header"
          className="px-6 sm:px-7 py-4 bg-white/[0.02] border-b border-white/[0.06] flex items-center justify-between gap-4 shrink-0"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <button
              type="button"
              data-gamepad-autofocus="true"
              onClick={() => {
                if (viewMode === 'search') {
                  setViewMode('manage');
                } else {
                  onClose();
                }
              }}
              title={viewMode === 'search' ? 'Voltar para Gerenciador' : 'Voltar'}
              aria-label={viewMode === 'search' ? 'Voltar para Gerenciador' : 'Voltar'}
              className="!p-0 w-9 h-9 rounded-full lype-glass-pill flex items-center justify-center text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none shrink-0"
            >
              <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M15 19l-7-7 7-7" />
              </svg>
            </button>

            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-bold tracking-tight text-white truncate">
                {viewMode === 'search' ? 'Buscar legendas' : 'Legendas'}
              </h2>
              <p className="text-xs sm:text-sm text-white/60 truncate mt-0.5">
                {titleSubtitle}
                {viewMode === 'search' ? ' • OpenSubtitles.com' : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            title="Fechar gerenciador de legendas"
            aria-label="Fechar gerenciador de legendas"
            className="!p-0 w-9 h-9 rounded-full lype-glass-pill flex items-center justify-center text-white/85 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none shrink-0"
          >
            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </header>

        {/* CORPO ROLÁVEL */}
        <div
          data-gamepad-scroll-container="true"
          className="px-6 sm:px-7 py-5 overflow-y-auto space-y-6 flex-1"
        >
          {/* Notificação de Status (cores semânticas apenas para avisos/erros/sucesso) */}
          {statusMsg && (
            <div
              className={`px-4 py-3 rounded-xl border flex items-center justify-between gap-3 text-xs sm:text-sm font-medium transition-all ${
                statusMsg.type === 'success'
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-100'
                  : statusMsg.type === 'error'
                  ? 'bg-red-500/15 border-red-500/35 text-red-200'
                  : 'bg-white/[0.06] border-white/[0.12] text-white/90'
              }`}
            >
              <span>{statusMsg.text}</span>
              <button
                type="button"
                onClick={() => setStatusMsg(null)}
                aria-label="Fechar aviso"
                className="!p-0 w-6 h-6 rounded-md !bg-transparent !border-0 !shadow-none flex items-center justify-center text-white/60 hover:text-white cursor-pointer shrink-0"
              >
                <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          )}

          {/* Status compacto da instalação online apenas enquanto pendente / aguardando indexação */}
          {viewMode === 'manage' && onlineInstallState && onlineInstallState.stage !== 'confirmed' && (
            <div className="p-4 rounded-xl bg-white/[0.035] border border-white/[0.08]">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-semibold text-white/95 truncate" title={onlineInstallState.subTitle}>
                  {onlineInstallState.subTitle}
                </p>
                <span className="text-[11px] text-white/55 shrink-0">
                  Aguardando indexação
                </span>
              </div>
              {renderCompactInstallProgress({ state: onlineInstallState })}
            </div>
          )}

          {/* ================================================================ */}
          {/* MODO 1: GERENCIADOR DE LEGENDAS (LISTA COMPACTA + UPLOAD LOCAL)  */}
          {/* ================================================================ */}
          {viewMode === 'manage' && (
            <>
              {/* SEÇÃO 1: FAIXAS DISPONÍVEIS */}
              <section>
                <div className="flex items-center justify-between gap-3 mb-2.5">
                  <h3 className="text-sm font-semibold text-white/95">
                    Disponíveis neste {itemKindLabel}
                  </h3>

                  <div className="flex items-center gap-3">
                    {hiddenIndices.length > 0 && (
                      <button
                        type="button"
                        onClick={handleRestoreHidden}
                        className="!py-1 !px-2.5 rounded-lg lype-glass-pill text-[11px] font-semibold text-white/85 hover:text-white focus:ring-2 focus:ring-white transition-colors cursor-pointer outline-none"
                      >
                        Restaurar ocultas ({hiddenIndices.length})
                      </button>
                    )}
                    <span className="text-xs text-white/50 tabular-nums">
                      {subtitleStreams.length}{' '}
                      {subtitleStreams.length === 1 ? 'faixa' : 'faixas'}
                    </span>
                  </div>
                </div>

                {subtitleStreams.length === 0 ? (
                  <div className="py-7 px-4 rounded-xl bg-white/[0.025] border border-white/[0.06] text-center">
                    <p className="text-white/55 text-xs sm:text-sm">
                      Nenhuma legenda encontrada neste {itemKindLabel}. Envie um arquivo abaixo ou busque online.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-white/[0.06] max-h-60 overflow-y-auto pr-1">
                    {subtitleStreams.map((stream) => {
                      const secondaryParts = [
                        stream.Codec ? stream.Codec.toUpperCase() : null,
                        stream.IsExternal ? 'Arquivo externo' : 'Embutida',
                        stream.IsForced ? 'Forçada' : null,
                        stream.IsHearingImpaired ? 'SDH' : null,
                      ].filter(Boolean);

                      return (
                        <div
                          key={stream.Index}
                          className="py-3 flex items-center justify-between gap-4 hover:bg-white/[0.03] px-2 -mx-2 rounded-lg transition-colors"
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            <svg
                              className="w-4 h-4 shrink-0 text-white/55"
                              fill="none"
                              stroke="currentColor"
                              viewBox="0 0 24 24"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={1.9}
                                d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z"
                              />
                            </svg>

                            <div className="min-w-0">
                              <p className="text-sm font-medium text-white/95 truncate">
                                {formatSubtitleTitle(stream)}
                              </p>
                              <p className="text-xs text-white/50 truncate mt-0.5">
                                {secondaryParts.join(' • ')}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-2.5 shrink-0">
                            {stream.IsDefault && (
                              <span className="px-2.5 py-0.5 rounded-md bg-white/10 border border-white/15 text-[11px] font-semibold text-white/90">
                                Padrão
                              </span>
                            )}

                            <button
                              type="button"
                              onClick={() => handleDelete(stream)}
                              disabled={deletingIndex === stream.Index}
                              title={
                                stream.IsExternal
                                  ? 'Remover legenda do servidor'
                                  : 'Ocultar legenda embutida da lista'
                              }
                              aria-label={`Remover ${formatSubtitleTitle(stream)}`}
                              className="!p-0 w-8 h-8 rounded-lg !bg-transparent !border-0 !shadow-none flex items-center justify-center text-white/50 hover:text-red-300 hover:!bg-red-500/15 focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-40"
                            >
                              {deletingIndex === stream.Index ? (
                                <span className="w-3.5 h-3.5 border-2 border-white/70 border-t-transparent rounded-full animate-spin shrink-0" />
                              ) : (
                                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    strokeWidth={2}
                                    d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                                  />
                                </svg>
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* SEÇÃO 2: ENVIO LOCAL COMPACTO + ACESSO À BUSCA ONLINE */}
              <section className="pt-4 border-t border-white/[0.06] space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-white/95">Adicionar legenda</h3>
                  {fileName && (
                    <p className="text-xs text-white/45 truncate mt-0.5" title={fileName}>
                      {fileName}
                    </p>
                  )}
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".srt,.ass,.ssa,.vtt,.sub,.smi,.dfxp,.ttml"
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      handleFileSelect(e.target.files[0]);
                    }
                  }}
                  className="hidden"
                />

                {/* Área compacta de seleção e arrastar/soltar */}
                <div
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsDragging(true);
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsDragging(false);
                  }}
                  onDrop={handleDrop}
                  className={`w-full rounded-xl border border-dashed px-4 py-3.5 transition-all cursor-pointer flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 ${
                    isDragging
                      ? 'border-white bg-white/10'
                      : selectedFile
                      ? 'border-white/45 bg-white/[0.06]'
                      : 'border-white/20 hover:border-white/40 bg-black/25 hover:bg-black/35'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <svg className="w-5 h-5 shrink-0 text-white/65" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      {selectedFile ? (
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M5 13l4 4L19 7" />
                      ) : (
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={1.8}
                          d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5-5m0 0l5 5m-5-5v12"
                        />
                      )}
                    </svg>

                    <div className="min-w-0">
                      {selectedFile ? (
                        <>
                          <p className="text-xs sm:text-sm font-semibold text-white truncate">
                            {selectedFile.name}
                          </p>
                          <p className="text-[11px] text-white/55">
                            {(selectedFile.size / 1024).toFixed(1)} KB • Clique para trocar
                          </p>
                        </>
                      ) : (
                        <>
                          <p className="text-xs sm:text-sm font-medium text-white/90">
                            Arraste um arquivo ou escolha no computador
                          </p>
                          <p className="text-[11px] text-white/45">
                            SRT, ASS, SSA, VTT, SUB, SMI, DFXP, TTML
                          </p>
                        </>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      fileInputRef.current?.click();
                    }}
                    className="px-3.5 py-1.5 rounded-lg bg-white text-black text-xs font-bold hover:bg-white/90 focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none shrink-0"
                  >
                    {selectedFile ? 'Trocar arquivo' : 'Escolher arquivo'}
                  </button>
                </div>

                {/* Idioma + Opções Forçada e SDH */}
                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex items-center gap-2.5">
                    <label htmlFor="subtitle-local-lang" className="text-xs font-medium text-white/70">
                      Idioma:
                    </label>
                    <div className="relative">
                      <select
                        id="subtitle-local-lang"
                        value={language}
                        onChange={(e) => setLanguage(e.target.value)}
                        className="appearance-none lype-glass-pill text-white text-xs font-medium px-3 py-1.5 pr-8 rounded-lg focus:border-white focus:ring-1 focus:ring-white outline-none cursor-pointer"
                      >
                        {LOCAL_LANGUAGE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value} className="bg-neutral-900 text-white">
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <svg
                        className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-white/60"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-xs font-medium text-white/80 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isForced}
                      onChange={(e) => setIsForced(e.target.checked)}
                      className="w-3.5 h-3.5 rounded accent-white cursor-pointer"
                    />
                    <span>Forçada</span>
                  </label>

                  <label
                    className="flex items-center gap-2 text-xs font-medium text-white/80 cursor-pointer"
                    title="Legenda para Deficientes Auditivos (SDH)"
                  >
                    <input
                      type="checkbox"
                      checked={isHearingImpaired}
                      onChange={(e) => setIsHearingImpaired(e.target.checked)}
                      className="w-3.5 h-3.5 rounded accent-white cursor-pointer"
                    />
                    <span>SDH</span>
                  </label>
                </div>

                {/* Botões de Ação */}
                <div
                  data-gamepad-row="subtitle-manage-actions"
                  className="flex flex-wrap items-center justify-between gap-3 pt-1"
                >
                  <button
                    type="button"
                    onClick={handleOpenSearchMode}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg lype-glass-pill text-xs font-semibold text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none"
                  >
                    <svg className="w-3.5 h-3.5 shrink-0 text-white/80" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2.2}
                        d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                      />
                    </svg>
                    <span>Buscar online</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleUpload}
                    disabled={!selectedFile || uploading}
                    className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-white text-black text-xs font-bold hover:bg-white/90 focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:bg-white/15 disabled:text-white/40 disabled:cursor-not-allowed"
                  >
                    {uploading ? (
                      <>
                        <span className="w-3.5 h-3.5 border-2 border-black border-t-transparent rounded-full animate-spin shrink-0" />
                        <span>Enviando...</span>
                      </>
                    ) : (
                      <span>Adicionar legenda</span>
                    )}
                  </button>
                </div>
              </section>
            </>
          )}

          {/* ================================================================ */}
          {/* MODO 2: BUSCA ONLINE (OPENSUBTITLES.COM)                         */}
          {/* ================================================================ */}
          {viewMode === 'search' && (
            <div className="space-y-5 animate-in fade-in duration-200">
              {/* Barra de Busca no Topo */}
              <form onSubmit={handleManualSearchSubmit} className="space-y-2.5">
                <div
                  data-gamepad-row="subtitle-search-bar"
                  className="flex flex-wrap sm:flex-nowrap items-center gap-2.5"
                >
                  <label htmlFor="subtitle-search-query" className="text-xs font-medium text-white/70 shrink-0">
                    Pesquisa
                  </label>

                  <div className="relative flex-1 min-w-[180px]">
                    <input
                      id="subtitle-search-query"
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Nome do filme, série ou release"
                      className="w-full lype-glass-input text-white px-3.5 py-2 pr-8 rounded-lg focus:border-white focus:ring-1 focus:ring-white outline-none text-xs sm:text-sm placeholder:text-white/35"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="Limpar busca"
                        className="!p-0 w-7 h-7 !bg-transparent !border-0 !shadow-none absolute right-1 top-1/2 -translate-y-1/2 flex items-center justify-center text-white/45 hover:text-white cursor-pointer"
                      >
                        <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </button>
                    )}
                  </div>

                  <div className="relative shrink-0">
                    <select
                      aria-label="Idioma da legenda"
                      value={searchLanguage}
                      onChange={(e) => handleLanguageChange(e.target.value)}
                      className="appearance-none lype-glass-pill text-white text-xs font-medium px-3 py-2 pr-8 rounded-lg focus:border-white focus:ring-1 focus:ring-white outline-none cursor-pointer"
                    >
                      {OPENSUBTITLES_LANGUAGES.map((lang) => (
                        <option key={lang.value} value={lang.value} className="bg-neutral-900 text-white">
                          {lang.label}
                        </option>
                      ))}
                    </select>
                    <svg
                      className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-white/60"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M19 9l-7 7-7-7" />
                    </svg>
                  </div>

                  <button
                    type="submit"
                    disabled={searching}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white text-black text-xs font-bold hover:bg-white/90 focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-50 shrink-0"
                  >
                    {searching ? (
                      <span className="w-3.5 h-3.5 border-2 border-black border-t-transparent rounded-full animate-spin shrink-0" />
                    ) : (
                      <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                      </svg>
                    )}
                    <span>{searching ? 'Pesquisando...' : 'Pesquisar'}</span>
                  </button>
                </div>

                {/* Área expansível "Detalhes da busca" */}
                <div>
                  <button
                    type="button"
                    onClick={() => setShowSearchDetails((prev) => !prev)}
                    className="!p-0 !bg-transparent !border-0 !shadow-none inline-flex items-center gap-1.5 text-xs text-white/55 hover:text-white/90 cursor-pointer outline-none"
                  >
                    <svg
                      className={`w-3.5 h-3.5 shrink-0 transition-transform ${showSearchDetails ? 'rotate-90' : ''}`}
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M9 5l7 7-7 7" />
                    </svg>
                    <span>Detalhes da busca</span>
                  </button>

                  {showSearchDetails && (
                    <div className="mt-2 px-3.5 py-2.5 rounded-lg bg-white/[0.03] border border-white/[0.07] flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-white/65">
                      {imdbId && (
                        <span>
                          IMDb: <strong className="font-mono text-white/90">{imdbId}</strong>
                        </span>
                      )}
                      {tmdbId && (
                        <span>
                          TMDb: <strong className="font-mono text-white/90">{tmdbId}</strong>
                        </span>
                      )}
                      {isEpisode && seasonNumber && episodeNumber && (
                        <span>
                          Episódio:{' '}
                          <strong className="font-mono text-white/90">
                            S{String(seasonNumber).padStart(2, '0')}E{String(episodeNumber).padStart(2, '0')}
                          </strong>
                        </span>
                      )}
                      <span>
                        Idioma prioritário:{' '}
                        <strong className="text-white/90 uppercase">
                          {searchLanguage === 'pt-br' ? 'PT-BR' : searchLanguage}
                        </strong>
                      </span>
                      {fileName && (
                        <span className="truncate max-w-full" title={fileName}>
                          Arquivo local: <span className="text-white/85">{fileName}</span>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </form>

              {/* Mensagem de Erro de Pesquisa */}
              {searchError && (
                <div className="p-3.5 rounded-xl border border-red-500/35 bg-red-500/15 text-red-200 text-xs font-medium flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <svg className="w-4 h-4 shrink-0 text-red-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                      />
                    </svg>
                    <span>{searchError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => executeOnlineSearch(searchQuery, searchLanguage)}
                    className="px-3 py-1 rounded-lg lype-glass-pill text-white text-xs font-semibold cursor-pointer shrink-0"
                  >
                    Tentar novamente
                  </button>
                </div>
              )}

              {/* Estado de Carregando */}
              {searching && (
                <div className="py-12 flex flex-col items-center justify-center gap-3 text-center">
                  <span className="w-7 h-7 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <p className="text-sm font-medium text-white/85">
                    Buscando legendas no OpenSubtitles.com...
                  </p>
                  <p className="text-xs text-white/45">
                    Consultando identificadores e release compatível
                  </p>
                </div>
              )}

              {/* Estado Vazio (Sem Resultados) */}
              {!searching && hasSearched && !searchError && searchResults.length === 0 && (
                <div className="py-10 px-4 rounded-xl bg-white/[0.025] border border-white/[0.06] text-center space-y-2">
                  <p className="text-sm font-semibold text-white/85">
                    Nenhuma legenda encontrada para estes filtros no OpenSubtitles.com.
                  </p>
                  <p className="text-xs text-white/50 max-w-md mx-auto">
                    Tente simplificar o termo de busca no campo acima, remover o ano ou alterar o idioma para encontrar releases compatíveis.
                  </p>
                </div>
              )}

              {/* LISTA DE RESULTADOS EM LINHAS LEVES */}
              {!searching && searchResults.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <h3 className="text-sm font-semibold text-white/95">Resultados</h3>
                    <span className="text-white/55">
                      {searchResults.length}{' '}
                      {searchResults.length === 1 ? 'encontrada' : 'encontradas'} • Ordenados por compatibilidade
                    </span>
                  </div>

                  <div className="divide-y divide-white/[0.06] max-h-[380px] overflow-y-auto pr-1">
                    {searchResults.map((sub) => {
                      const comp = sub.compatibility || {};
                      const isHighComp = comp.level === 'high';
                      const isMediumComp = comp.level === 'medium';
                      const isActiveDownload = downloadingSubId === sub.id;
                      const isMatchedState =
                        !isActiveDownload &&
                        onlineInstallState?.sub?.id === sub.id &&
                        onlineInstallState?.stage !== 'confirmed';
                      const isInstalledResult = installedSubIds.has(sub.id);
                      const displayTitle = sub.release || sub.file_name;

                      const metaLine = [
                        sub.language?.toUpperCase() || 'PT-BR',
                        sub.format?.toUpperCase() || 'SRT',
                        sub.fps ? `${sub.fps} fps` : null,
                        `${(sub.download_count || 0).toLocaleString()} downloads`,
                        sub.ratings ? `Nota ${sub.ratings.toFixed(1)}` : null,
                      ]
                        .filter(Boolean)
                        .join(' • ');

                      const featureFlags = [
                        sub.hd ? 'HD' : null,
                        sub.hearing_impaired ? 'SDH' : null,
                        sub.foreign_parts_only ? 'Forçada' : null,
                        sub.ai_translated || sub.machine_translated ? 'Tradução automática' : null,
                      ].filter(Boolean);

                      return (
                        <div key={sub.id} className="py-3.5 first:pt-2">
                          <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-4">
                            <div className="min-w-0 flex-1 space-y-1">
                              {/* Nome do release/arquivo */}
                              <h4
                                title={displayTitle}
                                className="text-xs sm:text-sm font-semibold text-white/95 break-words leading-snug"
                              >
                                {displayTitle}
                              </h4>

                              {/* Linha secundária de metadados */}
                              <p className="text-[11px] text-white/60 leading-relaxed">
                                {metaLine}
                              </p>

                              {/* Linha terciária: uploader, características e tokens compatíveis */}
                              {(sub.uploader_name ||
                                featureFlags.length > 0 ||
                                (comp.matchedTokens && comp.matchedTokens.length > 0)) && (
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-white/45">
                                  {sub.uploader_name && (
                                    <span className="inline-flex items-center gap-1">
                                      <span>Enviado por {sub.uploader_name}</span>
                                      {sub.from_trusted && (
                                        <svg
                                          className="w-3 h-3 shrink-0 text-white/80"
                                          fill="none"
                                          stroke="currentColor"
                                          viewBox="0 0 24 24"
                                          title="Uploader confiável"
                                        >
                                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                                        </svg>
                                      )}
                                    </span>
                                  )}

                                  {featureFlags.map((flag) => (
                                    <span
                                      key={flag}
                                      className="px-1.5 py-0.5 rounded bg-white/[0.06] text-white/70 text-[10px]"
                                    >
                                      {flag}
                                    </span>
                                  ))}

                                  {comp.matchedTokens &&
                                    comp.matchedTokens.map((tok) => (
                                      <span
                                        key={tok}
                                        className="font-mono text-[10px] text-white/65"
                                      >
                                        {tok}
                                      </span>
                                    ))}
                                </div>
                              )}
                            </div>

                            {/* Compatibilidade discreta + Botão Baixar */}
                            <div className="flex items-center gap-4 shrink-0">
                              {isInstalledResult ? (
                                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-white/85 whitespace-nowrap">
                                  <svg className="w-3.5 h-3.5 shrink-0 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M5 13l4 4L19 7" />
                                  </svg>
                                  <span>Instalada</span>
                                </span>
                              ) : (isHighComp || isMediumComp) ? (
                                <span className="inline-flex items-center gap-1.5 text-xs text-white/75 whitespace-nowrap">
                                  <svg className="w-3.5 h-3.5 shrink-0 text-white/85" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M5 13l4 4L19 7" />
                                  </svg>
                                  <span>{isHighComp ? 'Alta compatibilidade' : 'Compatível'}</span>
                                </span>
                              ) : null}

                              <button
                                type="button"
                                onClick={() => handleDownloadAndInstall(sub)}
                                disabled={Boolean(downloadingSubId) || checkingAgain}
                                title="Baixar e adicionar ao título"
                                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white text-black text-xs font-bold hover:bg-white/90 focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:bg-white/15 disabled:text-white/45 disabled:cursor-not-allowed"
                              >
                                {isActiveDownload ? (
                                  <>
                                    <span className="w-3.5 h-3.5 border-2 border-white/80 border-t-transparent rounded-full animate-spin shrink-0" />
                                    <span>
                                      {downloadStep === 'downloading'
                                        ? 'Baixando...'
                                        : downloadStep === 'uploading'
                                        ? 'Enviando...'
                                        : 'Aguardando indexação'}
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        strokeWidth={2.2}
                                        d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                                      />
                                    </svg>
                                    <span>Baixar</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </div>

                          {/* Progresso compacto associado ao resultado escolhido */}
                          {isActiveDownload &&
                            renderCompactInstallProgress({
                              activeStep: downloadStep,
                              state: onlineInstallState,
                            })}
                          {isMatchedState &&
                            renderCompactInstallProgress({
                              state: onlineInstallState,
                            })}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Toast flutuante compacto de sucesso (5s, pausa em hover/foco, sem deslocar conteúdo) */}
      {successToast && (
        <div
          role="status"
          aria-live="polite"
          onClick={(e) => e.stopPropagation()}
          onMouseEnter={() => setIsToastPaused(true)}
          onMouseLeave={() => setIsToastPaused(false)}
          onFocusCapture={() => setIsToastPaused(true)}
          onBlurCapture={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) {
              setIsToastPaused(false);
            }
          }}
          className="fixed bottom-5 right-5 z-[140] max-w-sm px-4 py-2.5 rounded-xl lype-glass-bar !bg-[rgba(16,16,22,0.88)] border border-white/[0.14] text-white/95 text-xs sm:text-sm font-medium flex items-center gap-3 shadow-[0_12px_32px_rgba(0,0,0,0.8)] animate-in fade-in slide-in-from-bottom-2 duration-200"
        >
          <svg className="w-4 h-4 shrink-0 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
          </svg>
          <span className="leading-snug">{successToast.message}</span>
          <button
            type="button"
            onClick={dismissSuccessToast}
            aria-label="Fechar notificação"
            title="Fechar"
            className="!p-0 w-6 h-6 rounded-md !bg-transparent !border-0 !shadow-none flex items-center justify-center text-white/55 hover:text-white focus:ring-2 focus:ring-white cursor-pointer outline-none shrink-0"
          >
            <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}
