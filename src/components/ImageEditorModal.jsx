// src/components/ImageEditorModal.jsx
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  getServerUrl,
  getItemImages,
  deleteItemImage,
  moveBackdropImageIndex,
  uploadItemImage,
  getRemoteImageProviders,
  searchRemoteImages,
  downloadRemoteImage,
  bumpImageCacheBuster,
} from '../api/jellyfin';
import { clearGamepadFocus } from '../hooks/useGamepadNavigation';

const IMAGE_TYPE_LABELS = {
  Primary: 'Pôster',
  Logo: 'Logo',
  Thumb: 'Miniatura',
  Backdrop: 'Imagem de fundo',
  Banner: 'Banner',
  Art: 'Arte',
  Disc: 'Disco',
  Box: 'Caixa',
};

const SEARCHABLE_IMAGE_TYPES = [
  { value: 'Primary', label: 'Pôster' },
  { value: 'Backdrop', label: 'Fundo' },
  { value: 'Logo', label: 'Logo' },
  { value: 'Thumb', label: 'Miniatura' },
  { value: 'Banner', label: 'Banner' },
  { value: 'Art', label: 'Arte' },
  { value: 'Disc', label: 'Disco' },
];

const UPLOADABLE_IMAGE_TYPES = ['Primary', 'Backdrop', 'Logo', 'Thumb', 'Banner', 'Art', 'Disc', 'Box'];
const MAIN_IMAGE_ORDER = ['Primary', 'Logo', 'Thumb', 'Banner', 'Art', 'Disc', 'Box'];
const EDITORIAL_MAIN_TYPES = new Set(['Primary', 'Logo', 'Thumb']);
const PAGE_SIZE = 30;

function formatLanguageLabel(lang) {
  if (!lang || lang === 'null') return 'Sem texto';
  return String(lang).toUpperCase();
}

function formatRemoteRating(remoteImg) {
  const votes = remoteImg?.VoteCount;
  const rating = remoteImg?.CommunityRating;
  if (typeof rating === 'number' && rating > 0 && votes) {
    return `${rating.toFixed(1)} • ${votes} ${votes === 1 ? 'voto' : 'votos'}`;
  }
  if (votes) {
    return `${votes} ${votes === 1 ? 'curtida' : 'curtidas'}`;
  }
  return '';
}

export default function ImageEditorModal({ item, onClose, onImagesUpdated }) {
  const SERVER_URL = getServerUrl();
  const itemId = item?.Id;

  // 'manage' = Tela 1 (Personalizar imagens) | 'search' = Tela 2 (Escolher imagem)
  const [view, setView] = useState('manage');

  // Estado da Tela 1 (Gerenciamento)
  const [activeImages, setActiveImages] = useState([]);
  const [loadingImages, setLoadingImages] = useState(true);
  const [deletingKey, setDeletingKey] = useState(null);
  const [reorderingIdx, setReorderingIdx] = useState(null);
  const [uploadingType, setUploadingType] = useState(null);
  const [uploadTargetType, setUploadTargetType] = useState('Primary');
  const [showUploadTypePicker, setShowUploadTypePicker] = useState(false);
  const [openActionMenuKey, setOpenActionMenuKey] = useState(null);
  const [measuredDims, setMeasuredDims] = useState({});
  const [cacheVersion, setCacheVersion] = useState(() => Date.now());
  const fileInputRef = useRef(null);

  // Estado da Tela 2 (Pesquisa Remota)
  const [providers, setProviders] = useState([]);
  const [selectedProvider, setSelectedProvider] = useState('');
  const [searchType, setSearchType] = useState('Primary');
  const [includeAllLanguages, setIncludeAllLanguages] = useState(false);
  const [languageFilter, setLanguageFilter] = useState('all');
  const [startIndex, setStartIndex] = useState(0);
  const [remoteImages, setRemoteImages] = useState([]);
  const [totalRecords, setTotalRecords] = useState(0);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [downloadingUrl, setDownloadingUrl] = useState(null);
  const [remoteMeasuredDims, setRemoteMeasuredDims] = useState({});
  const [selectedRemoteImg, setSelectedRemoteImg] = useState(null);

  // Feedback visual (Toast)
  const [toast, setToast] = useState(null);

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 3500);
  }, []);

  // Carrega as imagens ativas do item no Jellyfin
  const fetchActiveImages = useCallback(async () => {
    if (!itemId) return;
    setLoadingImages(true);
    try {
      const list = await getItemImages(itemId);
      setActiveImages(Array.isArray(list) ? list : []);
      setCacheVersion(Date.now());
    } catch (err) {
      console.error('Erro ao buscar imagens ativas:', err);
      showToast('Erro ao carregar as imagens atuais deste título.', 'error');
    } finally {
      setLoadingImages(false);
    }
  }, [itemId, showToast]);

  // Carrega os provedores de imagens remotas habilitados no servidor
  useEffect(() => {
    if (!itemId) return;
    fetchActiveImages();
    getRemoteImageProviders(itemId).then((provList) => {
      if (Array.isArray(provList)) {
        setProviders(provList);
      }
    });
  }, [itemId, fetchActiveImages]);

  // Busca as imagens remotas quando na Tela 2 (Escolher imagem)
  const fetchRemoteResults = useCallback(async () => {
    if (!itemId || view !== 'search') return;
    setLoadingRemote(true);
    try {
      const data = await searchRemoteImages(itemId, {
        type: searchType,
        startIndex,
        limit: PAGE_SIZE,
        providerName: selectedProvider,
        includeAllLanguages: includeAllLanguages || languageFilter !== 'all',
      });
      const items = Array.isArray(data?.Images) ? data.Images : [];
      setRemoteImages(items);
      setTotalRecords(typeof data?.TotalRecordCount === 'number' ? data.TotalRecordCount : items.length);
    } catch (err) {
      console.error('Erro ao pesquisar imagens remotas:', err);
      setRemoteImages([]);
      setTotalRecords(0);
      showToast('Erro ao buscar imagens nos provedores remotos.', 'error');
    } finally {
      setLoadingRemote(false);
    }
  }, [itemId, view, searchType, startIndex, selectedProvider, includeAllLanguages, languageFilter, showToast]);

  useEffect(() => {
    if (view === 'search') {
      fetchRemoteResults();
    }
  }, [view, fetchRemoteResults]);

  // Mantém o foco neutro ao alternar entre a Tela 1 e a Tela 2
  useEffect(() => {
    clearGamepadFocus();
  }, [view, searchType, selectedProvider, startIndex]);

  // Tratamento de retorno em cascata (Tecla ESC ou Botão B do controle Xbox)
  const handleBackStep = useCallback(() => {
    if (openActionMenuKey) {
      setOpenActionMenuKey(null);
      return;
    }
    if (showUploadTypePicker) {
      setShowUploadTypePicker(false);
      return;
    }
    if (view === 'search') {
      setView('manage');
      return;
    }
    onClose();
  }, [openActionMenuKey, showUploadTypePicker, view, onClose]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleBackStep();
      }
    };

    const handleCustomBack = (e) => {
      e.preventDefault();
      handleBackStep();
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('lypeflix-image-editor-back', handleCustomBack);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('lypeflix-image-editor-back', handleCustomBack);
    };
  }, [handleBackStep]);

  // Abre a Tela 2 (Escolher imagem) já filtrada para o tipo desejado
  const openSearchForType = (type) => {
    setOpenActionMenuKey(null);
    setShowUploadTypePicker(false);
    setSearchType(type || 'Primary');
    setStartIndex(0);
    setSelectedRemoteImg(null);
    setView('search');
  };

  // Exclui uma imagem ativa
  const handleDeleteImage = async (imgInfo) => {
    const type = imgInfo.ImageType;
    const index = type === 'Backdrop' ? (imgInfo.ImageIndex ?? 0) : null;
    const key = `${type}-${index ?? 0}`;

    setOpenActionMenuKey(null);
    setDeletingKey(key);
    try {
      await deleteItemImage(itemId, type, index);
      bumpImageCacheBuster(itemId);
      await fetchActiveImages();
      if (onImagesUpdated) onImagesUpdated();
      showToast(`Imagem "${IMAGE_TYPE_LABELS[type] || type}" removida com sucesso.`);
    } catch (err) {
      console.error('Erro ao excluir imagem:', err);
      showToast('Não foi possível remover a imagem.', 'error');
    } finally {
      setDeletingKey(null);
    }
  };

  // Move a ordem de um Backdrop (< ou >)
  const handleMoveBackdrop = async (currentIndex, direction) => {
    const newIndex = currentIndex + direction;
    setReorderingIdx(currentIndex);
    try {
      await moveBackdropImageIndex(itemId, currentIndex, newIndex);
      bumpImageCacheBuster(itemId);
      await fetchActiveImages();
      if (onImagesUpdated) onImagesUpdated();
    } catch (err) {
      console.error('Erro ao reordenar imagem de fundo:', err);
      showToast('Não foi possível reordenar a imagem de fundo.', 'error');
    } finally {
      setReorderingIdx(null);
    }
  };

  // Baixa e aplica uma imagem remota imediatamente
  const handleApplyRemoteImage = async (remoteImg) => {
    if (!remoteImg?.Url) return;
    setDownloadingUrl(remoteImg.Url);
    try {
      await downloadRemoteImage(itemId, {
        type: searchType,
        imageUrl: remoteImg.Url,
        providerName: remoteImg.ProviderName || selectedProvider || undefined,
      });
      bumpImageCacheBuster(itemId);
      await fetchActiveImages();
      if (onImagesUpdated) onImagesUpdated();
      showToast(
        `Nova imagem (${IMAGE_TYPE_LABELS[searchType] || searchType}) aplicada com sucesso!`
      );
    } catch (err) {
      console.error('Erro ao baixar/aplicar imagem remota:', err);
      showToast('Erro ao baixar e aplicar a imagem selecionada.', 'error');
    } finally {
      setDownloadingUrl(null);
    }
  };

  // Dispara seletor de arquivo local para upload
  const triggerLocalUpload = (targetType) => {
    setUploadTargetType(targetType);
    setShowUploadTypePicker(false);
    setOpenActionMenuKey(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !itemId) return;

    setUploadingType(uploadTargetType);
    try {
      const base64Data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const commaIdx = result.indexOf(',');
          resolve(commaIdx !== -1 ? result.slice(commaIdx + 1) : result);
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const mimeType = file.type || 'image/jpeg';
      await uploadItemImage(itemId, uploadTargetType, base64Data, mimeType);
      bumpImageCacheBuster(itemId);
      await fetchActiveImages();
      if (onImagesUpdated) onImagesUpdated();
      showToast(`Imagem (${IMAGE_TYPE_LABELS[uploadTargetType] || uploadTargetType}) enviada com sucesso!`);
    } catch (err) {
      console.error('Erro ao enviar imagem local:', err);
      showToast('Erro ao enviar o arquivo de imagem.', 'error');
    } finally {
      setUploadingType(null);
    }
  };

  // Separa as imagens ativas entre Imagens Principais e Imagens de Fundo (Backdrops)
  const mainImages = activeImages
    .filter((img) => img.ImageType !== 'Backdrop')
    .sort((a, b) => {
      const idxA = MAIN_IMAGE_ORDER.indexOf(a.ImageType);
      const idxB = MAIN_IMAGE_ORDER.indexOf(b.ImageType);
      return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
    });

  const backdropImages = activeImages
    .filter((img) => img.ImageType === 'Backdrop')
    .sort((a, b) => (a.ImageIndex ?? 0) - (b.ImageIndex ?? 0));

  const primaryImg = mainImages.find((img) => img.ImageType === 'Primary') || null;
  const logoImg = mainImages.find((img) => img.ImageType === 'Logo') || null;
  const thumbImg = mainImages.find((img) => img.ImageType === 'Thumb') || null;
  const primaryBackdrop = backdropImages[0] || null;
  const otherMainImages = mainImages.filter((img) => !EDITORIAL_MAIN_TYPES.has(img.ImageType));

  // Constrói a URL de visualização da imagem ativa no servidor
  const buildActiveImageUrl = (img) => {
    const type = img.ImageType;
    const indexPart = type === 'Backdrop' ? `/${img.ImageIndex ?? 0}` : '';
    const tagPart = img.ImageTag ? `tag=${encodeURIComponent(img.ImageTag)}&` : '';
    return `${SERVER_URL}/Items/${itemId}/Images/${type}${indexPart}?${tagPart}quality=90&_v=${cacheVersion}`;
  };

  const getDimsLabel = (img, key) => {
    if (!img) return 'Não definido';
    if (img.Width && img.Height) return `${img.Width} × ${img.Height}`;
    return measuredDims[key] || '—';
  };

  // Filtra os resultados remotos por idioma caso o seletor complementar de idioma esteja ativo
  const filteredRemoteImages = remoteImages.filter((img) => {
    if (languageFilter === 'all') return true;
    const lang = (img.Language || '').toLowerCase();
    if (languageFilter === 'pt') return lang === 'pt' || lang === 'por' || lang === 'pt-br';
    if (languageFilter === 'en') return lang === 'en' || lang === 'eng';
    if (languageFilter === 'none') return !lang || lang === 'null';
    return true;
  });

  // Mantém a prévia sincronizada com a lista filtrada
  useEffect(() => {
    if (view !== 'search') return;
    if (filteredRemoteImages.length === 0) {
      setSelectedRemoteImg(null);
      return;
    }
    setSelectedRemoteImg((prev) => {
      if (prev && filteredRemoteImages.some((img) => img.Url === prev.Url)) {
        return prev;
      }
      return filteredRemoteImages[0];
    });
  }, [view, filteredRemoteImages]);

  // Dados de paginação na Tela 2
  const rangeStart = totalRecords === 0 ? 0 : startIndex + 1;
  const rangeEnd = Math.min(startIndex + PAGE_SIZE, totalRecords);
  const canPrevPage = startIndex > 0;
  const canNextPage = startIndex + PAGE_SIZE < totalRecords;

  const titleSubtitle = item?.Name
    ? `${item.Name}${item.ProductionYear ? ` (${item.ProductionYear})` : ''}`
    : '';

  const isPosterCategory = searchType === 'Primary' || searchType === 'Box';
  const isContainCategory =
    searchType === 'Logo' || searchType === 'Disc' || searchType === 'Art' || searchType === 'Banner';

  const renderSlotActionBar = ({ type, img, slotKey, extraControls = null }) => {
    const label = IMAGE_TYPE_LABELS[type] || type;
    const isMenuOpen = openActionMenuKey === slotKey;
    const isDeleting = deletingKey === slotKey;
    const isUploading = uploadingType === type;

    return (
      <div className="flex items-center gap-2 relative shrink-0">
        {extraControls}

        <button
          type="button"
          onClick={() => openSearchForType(type)}
          className="px-3.5 py-1.5 rounded-lg lype-glass-pill text-xs font-semibold text-white/95 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none whitespace-nowrap inline-flex items-center gap-1.5"
        >
          <svg className="w-3.5 h-3.5 shrink-0 text-white/75" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          <span>{img ? 'Trocar imagem' : 'Adicionar'}</span>
        </button>

        <div className="relative">
          <button
            type="button"
            disabled={isDeleting || isUploading}
            onClick={() => setOpenActionMenuKey((prev) => (prev === slotKey ? null : slotKey))}
            title={`Mais opções para ${label}`}
            aria-label={`Mais opções para ${label}`}
            className="!p-0 w-8 h-8 rounded-lg lype-glass-pill flex items-center justify-center text-white/85 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-40"
          >
            <svg className="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 24 24">
              <circle cx="5" cy="12" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="19" cy="12" r="1.8" />
            </svg>
          </button>

          {isMenuOpen && (
            <div className="absolute right-0 bottom-full mb-2 z-40 w-52 py-1.5 rounded-xl lype-glass-dropdown">
              <button
                type="button"
                onClick={() => openSearchForType(type)}
                className="w-full px-3.5 py-2 text-left text-xs font-medium text-white/90 hover:bg-white/10 hover:text-white focus:bg-white/15 transition-colors cursor-pointer outline-none"
              >
                Buscar nos provedores
              </button>
              <button
                type="button"
                onClick={() => triggerLocalUpload(type)}
                className="w-full px-3.5 py-2 text-left text-xs font-medium text-white/90 hover:bg-white/10 hover:text-white focus:bg-white/15 transition-colors cursor-pointer outline-none"
              >
                Enviar do computador
              </button>
              {img && (
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => handleDeleteImage(img)}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-red-300 hover:bg-red-500/15 hover:text-red-200 focus:bg-red-500/20 transition-colors cursor-pointer outline-none border-t border-white/10 mt-1 pt-2 disabled:opacity-40"
                >
                  {isDeleting ? 'Removendo...' : `Remover ${label.toLowerCase()}`}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      data-gamepad-scope="image-editor-modal"
      className="fixed inset-0 z-[120] bg-black/55 backdrop-blur-sm text-white flex items-center justify-center p-2 sm:p-5 font-sans animate-in fade-in duration-200 select-none"
    >
      {/* Input oculto para envio de arquivo de imagem local */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* JANELA MODAL FLUTUANTE COM GLASSMORPHISM */}
      <div className="w-full max-w-[1220px] max-h-[94vh] rounded-2xl lype-glass-modal !bg-[linear-gradient(180deg,rgba(18,18,24,0.68)_0%,rgba(8,8,12,0.78)_100%)] !backdrop-blur-2xl !border-white/[0.12] !shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12),0_24px_64px_rgba(0,0,0,0.85)] flex flex-col overflow-hidden">
        {/* CABEÇALHO FIXO */}
        <header
          data-gamepad-row="image-editor-header"
          className="px-6 sm:px-7 py-4 bg-white/[0.02] border-b border-white/[0.06] flex items-center justify-between gap-4 shrink-0 z-30"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            {view === 'search' && (
              <button
                type="button"
                onClick={handleBackStep}
                title="Voltar para Personalizar imagens"
                aria-label="Voltar para Personalizar imagens"
                className="!p-0 w-9 h-9 rounded-full lype-glass-pill flex items-center justify-center text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none shrink-0"
              >
                <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M15 19l-7-7 7-7" />
                </svg>
              </button>
            )}

            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight text-left truncate">
                {view === 'manage' ? 'Personalizar imagens' : 'Escolher imagem'}
              </h1>
              {titleSubtitle && (
                <p className="text-xs sm:text-sm text-white/60 truncate mt-0.5">{titleSubtitle}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {/* Toast de Confirmação / Status */}
            {toast && (
              <div
                className={`px-3.5 py-1.5 rounded-full text-xs font-semibold tracking-wide border animate-in fade-in duration-200 flex items-center gap-2 max-w-xs sm:max-w-sm truncate ${
                  toast.type === 'error'
                    ? 'bg-red-500/20 border-red-500/40 text-red-200'
                    : 'bg-white/15 border-white/25 text-white'
                }`}
              >
                {toast.type === 'error' ? (
                  <svg className="w-4 h-4 shrink-0 text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                ) : (
                  <svg className="w-4 h-4 shrink-0 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                  </svg>
                )}
                <span className="truncate">{toast.message}</span>
              </div>
            )}

            {/* Botão rápido de envio local na Tela 1 */}
            {view === 'manage' && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setOpenActionMenuKey(null);
                    setShowUploadTypePicker((prev) => !prev);
                  }}
                  disabled={Boolean(uploadingType)}
                  title="Enviar arquivo de imagem do computador"
                  className="px-3.5 py-1.5 rounded-lg lype-glass-pill text-xs font-semibold text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-40 inline-flex items-center gap-1.5"
                >
                  <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5-5m0 0l5 5m-5-5v12" />
                  </svg>
                  <span className="hidden sm:inline">
                    {uploadingType ? 'Enviando...' : 'Enviar arquivo'}
                  </span>
                </button>

                {showUploadTypePicker && (
                  <div className="absolute right-0 top-full mt-2 z-40 w-52 py-1.5 rounded-xl lype-glass-dropdown">
                    <p className="px-3.5 py-1 text-[11px] font-bold uppercase tracking-wider text-white/45">
                      Enviar arquivo como:
                    </p>
                    {UPLOADABLE_IMAGE_TYPES.map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => triggerLocalUpload(t)}
                        className="w-full px-3.5 py-2 text-left text-xs font-medium text-white/90 hover:bg-white/10 hover:text-white focus:bg-white/15 transition-colors cursor-pointer outline-none"
                      >
                        {IMAGE_TYPE_LABELS[t] || t}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              title="Fechar editor de imagens"
              aria-label="Fechar editor de imagens"
              className="!p-0 w-9 h-9 rounded-full lype-glass-pill flex items-center justify-center text-white/85 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none"
            >
              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </header>

        {/* =====================================================================
            ETAPA 1: TELA DE EDIÇÃO DE IMAGENS ("Personalizar imagens")
           ===================================================================== */}
        {view === 'manage' && (
          <div
            data-gamepad-scroll-container="true"
            className="flex-1 overflow-y-auto px-6 sm:px-7 py-6 space-y-7"
          >
            {loadingImages ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-4 aspect-[2/3] rounded-xl bg-white/5 animate-pulse" />
                <div className="lg:col-span-8 flex flex-col gap-5">
                  <div className="aspect-video rounded-xl bg-white/5 animate-pulse" />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <div className="h-36 rounded-xl bg-white/5 animate-pulse" />
                    <div className="h-36 rounded-xl bg-white/5 animate-pulse" />
                  </div>
                </div>
              </div>
            ) : (
              <>
                {/* COMPOSIÇÃO EDITORIAL PRINCIPAL: Pôster à esquerda | Fundo + Logo + Miniatura à direita */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  {/* PÔSTER (Esquerda) */}
                  <section className="lg:col-span-4 flex flex-col gap-3">
                    <div className="w-full aspect-[2/3] rounded-xl bg-black/40 border border-white/[0.08] overflow-hidden flex items-center justify-center shadow-lg">
                      {primaryImg ? (
                        <img
                          src={buildActiveImageUrl(primaryImg)}
                          alt="Pôster"
                          onLoad={(e) => {
                            const nw = e.currentTarget.naturalWidth;
                            const nh = e.currentTarget.naturalHeight;
                            if (nw && nh && (!primaryImg.Width || !primaryImg.Height)) {
                              setMeasuredDims((prev) => ({
                                ...prev,
                                'Primary-0': `${nw} × ${nh}`,
                              }));
                            }
                          }}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="flex flex-col items-center justify-center text-white/30 gap-2 p-6 text-center">
                          <svg className="w-10 h-10" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                          </svg>
                          <span className="text-xs font-medium">Sem pôster</span>
                        </div>
                      )}
                    </div>

                    <div
                      data-gamepad-row="manage-poster-actions"
                      className="flex items-center justify-between gap-3 pt-0.5"
                    >
                      <div className="min-w-0">
                        <h2 className="text-sm font-semibold text-white/95">Pôster</h2>
                        <p className="text-xs text-white/50 truncate">
                          {getDimsLabel(primaryImg, 'Primary-0')}
                        </p>
                      </div>
                      {renderSlotActionBar({
                        type: 'Primary',
                        img: primaryImg,
                        slotKey: 'Primary-0',
                      })}
                    </div>
                  </section>

                  {/* COLUNA DIREITA: Imagem de fundo + Logo & Miniatura */}
                  <div className="lg:col-span-8 flex flex-col gap-6">
                    {/* IMAGEM DE FUNDO PRINCIPAL */}
                    <section className="flex flex-col gap-3">
                      <div className="w-full aspect-video max-h-[300px] rounded-xl bg-black/40 border border-white/[0.08] overflow-hidden flex items-center justify-center shadow-lg relative">
                        {primaryBackdrop ? (
                          <img
                            src={buildActiveImageUrl(primaryBackdrop)}
                            alt="Imagem de fundo principal"
                            onLoad={(e) => {
                              const nw = e.currentTarget.naturalWidth;
                              const nh = e.currentTarget.naturalHeight;
                              const bKey = `Backdrop-${primaryBackdrop.ImageIndex ?? 0}`;
                              if (nw && nh && (!primaryBackdrop.Width || !primaryBackdrop.Height)) {
                                setMeasuredDims((prev) => ({ ...prev, [bKey]: `${nw} × ${nh}` }));
                              }
                            }}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="flex flex-col items-center justify-center text-white/30 gap-2 p-6 text-center">
                            <svg className="w-10 h-10" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                            </svg>
                            <span className="text-xs font-medium">Nenhuma imagem de fundo ativa</span>
                          </div>
                        )}

                        {backdropImages.length > 1 && (
                          <span className="absolute top-3 left-3 px-2.5 py-0.5 rounded-full bg-black/70 border border-white/15 text-[11px] font-semibold text-white/90">
                            1 de {backdropImages.length}
                          </span>
                        )}
                      </div>

                      <div
                        data-gamepad-row="manage-backdrop-primary-actions"
                        className="flex flex-wrap items-center justify-between gap-3 pt-0.5"
                      >
                        <div className="min-w-0">
                          <h2 className="text-sm font-semibold text-white/95">Imagem de fundo</h2>
                          <p className="text-xs text-white/50 truncate">
                            {getDimsLabel(
                              primaryBackdrop,
                              `Backdrop-${primaryBackdrop?.ImageIndex ?? 0}`
                            )}
                          </p>
                        </div>

                        {renderSlotActionBar({
                          type: 'Backdrop',
                          img: primaryBackdrop,
                          slotKey: `Backdrop-${primaryBackdrop?.ImageIndex ?? 0}`,
                          extraControls:
                            backdropImages.length > 1 && primaryBackdrop ? (
                              <button
                                type="button"
                                disabled={reorderingIdx !== null}
                                onClick={() =>
                                  handleMoveBackdrop(primaryBackdrop.ImageIndex ?? 0, 1)
                                }
                                title="Mover imagem de fundo principal para depois"
                                className="!p-0 w-8 h-8 rounded-lg lype-glass-pill flex items-center justify-center text-white/85 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-30"
                              >
                                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M9 5l7 7-7 7" />
                                </svg>
                              </button>
                            ) : null,
                        })}
                      </div>
                    </section>

                    {/* LOGO E MINIATURA LADO A LADO */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                      {/* LOGO */}
                      <section className="flex flex-col gap-3">
                        <div className="w-full h-36 rounded-xl bg-black/35 border border-white/[0.08] overflow-hidden flex items-center justify-center p-4 shadow-lg">
                          {logoImg ? (
                            <img
                              src={buildActiveImageUrl(logoImg)}
                              alt="Logo"
                              onLoad={(e) => {
                                const nw = e.currentTarget.naturalWidth;
                                const nh = e.currentTarget.naturalHeight;
                                if (nw && nh && (!logoImg.Width || !logoImg.Height)) {
                                  setMeasuredDims((prev) => ({
                                    ...prev,
                                    'Logo-0': `${nw} × ${nh}`,
                                  }));
                                }
                              }}
                              className="max-w-full max-h-full object-contain"
                            />
                          ) : (
                            <span className="text-xs font-medium text-white/30">Sem logo</span>
                          )}
                        </div>

                        <div
                          data-gamepad-row="manage-logo-actions"
                          className="flex items-center justify-between gap-2 pt-0.5"
                        >
                          <div className="min-w-0">
                            <h2 className="text-sm font-semibold text-white/95">Logo</h2>
                            <p className="text-xs text-white/50 truncate">
                              {getDimsLabel(logoImg, 'Logo-0')}
                            </p>
                          </div>
                          {renderSlotActionBar({
                            type: 'Logo',
                            img: logoImg,
                            slotKey: 'Logo-0',
                          })}
                        </div>
                      </section>

                      {/* MINIATURA */}
                      <section className="flex flex-col gap-3">
                        <div className="w-full h-36 rounded-xl bg-black/40 border border-white/[0.08] overflow-hidden flex items-center justify-center shadow-lg">
                          {thumbImg ? (
                            <img
                              src={buildActiveImageUrl(thumbImg)}
                              alt="Miniatura"
                              onLoad={(e) => {
                                const nw = e.currentTarget.naturalWidth;
                                const nh = e.currentTarget.naturalHeight;
                                if (nw && nh && (!thumbImg.Width || !thumbImg.Height)) {
                                  setMeasuredDims((prev) => ({
                                    ...prev,
                                    'Thumb-0': `${nw} × ${nh}`,
                                  }));
                                }
                              }}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span className="text-xs font-medium text-white/30">Sem miniatura</span>
                          )}
                        </div>

                        <div
                          data-gamepad-row="manage-thumb-actions"
                          className="flex items-center justify-between gap-2 pt-0.5"
                        >
                          <div className="min-w-0">
                            <h2 className="text-sm font-semibold text-white/95">Miniatura</h2>
                            <p className="text-xs text-white/50 truncate">
                              {getDimsLabel(thumbImg, 'Thumb-0')}
                            </p>
                          </div>
                          {renderSlotActionBar({
                            type: 'Thumb',
                            img: thumbImg,
                            slotKey: 'Thumb-0',
                          })}
                        </div>
                      </section>
                    </div>
                  </div>
                </div>

                {/* GESTÃO DE MÚLTIPLAS IMAGENS DE FUNDO (QUANDO HOUVER > 1) */}
                {backdropImages.length > 1 && (
                  <section className="pt-5 border-t border-white/[0.06]">
                    <div
                      data-gamepad-row="manage-backdrop-header"
                      className="flex flex-wrap items-center justify-between gap-3 mb-4"
                    >
                      <div>
                        <h3 className="text-sm font-semibold text-white/95">
                          Todas as imagens de fundo ({backdropImages.length})
                        </h3>
                        <p className="text-xs text-white/45">
                          Reordene a sequência de exibição ou remova fundos extras.
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openSearchForType('Backdrop')}
                          className="px-3 py-1.5 rounded-lg lype-glass-pill text-xs font-semibold text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none"
                        >
                          Buscar mais fundos
                        </button>
                        <button
                          type="button"
                          onClick={() => triggerLocalUpload('Backdrop')}
                          disabled={Boolean(uploadingType)}
                          className="px-3 py-1.5 rounded-lg lype-glass-pill text-xs font-semibold text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-40"
                        >
                          Enviar fundo
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      {backdropImages.map((img, idx) => {
                        const bdIndex = img.ImageIndex ?? idx;
                        const key = `Backdrop-list-${bdIndex}`;
                        const dimsKey = `Backdrop-${bdIndex}`;
                        const isDeleting = deletingKey === dimsKey;
                        const canMoveLeft = idx > 0 && reorderingIdx === null;
                        const canMoveRight = idx < backdropImages.length - 1 && reorderingIdx === null;

                        return (
                          <div
                            key={key}
                            className="lype-glass-subpanel rounded-xl overflow-hidden flex flex-col justify-between"
                          >
                            <div className="relative aspect-video bg-[#050508] overflow-hidden">
                              <img
                                src={buildActiveImageUrl(img)}
                                alt={`Imagem de fundo ${idx + 1}`}
                                onLoad={(e) => {
                                  const nw = e.currentTarget.naturalWidth;
                                  const nh = e.currentTarget.naturalHeight;
                                  if (nw && nh && (!img.Width || !img.Height)) {
                                    setMeasuredDims((prev) => ({
                                      ...prev,
                                      [dimsKey]: `${nw} × ${nh}`,
                                    }));
                                  }
                                }}
                                className="w-full h-full object-cover"
                              />
                              <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/75 border border-white/15 text-[10px] font-bold text-white/90">
                                {idx === 0 ? 'Principal' : `#${idx + 1}`}
                              </span>
                            </div>

                            <div className="px-3 py-2.5 flex items-center justify-between gap-2">
                              <span className="text-[11px] text-white/55 truncate">
                                {getDimsLabel(img, dimsKey)}
                              </span>

                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={!canMoveLeft}
                                  onClick={() => handleMoveBackdrop(bdIndex, -1)}
                                  title="Mover para a esquerda"
                                  className="!p-0 w-7 h-7 rounded-md flex items-center justify-center !bg-transparent !border-0 !shadow-none text-white/75 hover:text-white hover:!bg-white/10 focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-25 disabled:pointer-events-none"
                                >
                                  <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M15 19l-7-7 7-7" />
                                  </svg>
                                </button>

                                <button
                                  type="button"
                                  disabled={!canMoveRight}
                                  onClick={() => handleMoveBackdrop(bdIndex, 1)}
                                  title="Mover para a direita"
                                  className="!p-0 w-7 h-7 rounded-md flex items-center justify-center !bg-transparent !border-0 !shadow-none text-white/75 hover:text-white hover:!bg-white/10 focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-25 disabled:pointer-events-none"
                                >
                                  <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M9 5l7 7-7 7" />
                                  </svg>
                                </button>

                                <button
                                  type="button"
                                  disabled={isDeleting}
                                  onClick={() => handleDeleteImage(img)}
                                  title="Remover imagem de fundo"
                                  className="!p-0 w-7 h-7 rounded-md flex items-center justify-center !bg-transparent !border-0 !shadow-none text-white/70 hover:text-red-300 hover:!bg-red-500/15 focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-40"
                                >
                                  <svg className="w-3.5 h-3.5 shrink-0" fill="currentColor" viewBox="0 0 24 24">
                                    <path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" />
                                  </svg>
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* OUTRAS IMAGENS ATIVAS (Banner, Arte, Disco, Caixa, etc.) */}
                {otherMainImages.length > 0 && (
                  <section className="pt-5 border-t border-white/[0.06]">
                    <h3 className="text-sm font-semibold text-white/95 mb-4">Outras imagens</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      {otherMainImages.map((img) => {
                        const key = `${img.ImageType}-${img.ImageIndex ?? 0}`;
                        const label = IMAGE_TYPE_LABELS[img.ImageType] || img.ImageType;
                        const isBox = img.ImageType === 'Box';
                        return (
                          <div
                            key={key}
                            className="lype-glass-subpanel rounded-xl overflow-hidden flex flex-col justify-between"
                          >
                            <div
                              className={`w-full bg-black/40 flex items-center justify-center overflow-hidden p-2 ${
                                isBox ? 'aspect-[2/3]' : 'aspect-video'
                              }`}
                            >
                              <img
                                src={buildActiveImageUrl(img)}
                                alt={label}
                                onLoad={(e) => {
                                  const nw = e.currentTarget.naturalWidth;
                                  const nh = e.currentTarget.naturalHeight;
                                  if (nw && nh && (!img.Width || !img.Height)) {
                                    setMeasuredDims((prev) => ({
                                      ...prev,
                                      [key]: `${nw} × ${nh}`,
                                    }));
                                  }
                                }}
                                className="max-w-full max-h-full object-contain"
                              />
                            </div>

                            <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-white/95 truncate">{label}</p>
                                <p className="text-[11px] text-white/50 truncate">
                                  {getDimsLabel(img, key)}
                                </p>
                              </div>
                              {renderSlotActionBar({
                                type: img.ImageType,
                                img,
                                slotKey: key,
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}
              </>
            )}

            <p className="text-center text-xs text-white/40 pt-1">
              As imagens são aplicadas imediatamente à sua biblioteca.
            </p>
          </div>
        )}

        {/* =====================================================================
            ETAPA 2: GALERIA DE BUSCA DE IMAGENS ("Escolher imagem")
           ===================================================================== */}
        {view === 'search' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {/* ABAS DE CATEGORIA + FILTROS COMPACTOS */}
            <div className="px-6 sm:px-7 pt-3 pb-2 space-y-3 shrink-0">
              {/* Abas de tipo de imagem (Indicador ativo suave em BRANCO) */}
              <div
                data-gamepad-row="remote-image-tabs"
                className="flex items-center gap-1 sm:gap-2 overflow-x-auto pb-1 border-b border-white/[0.06]"
              >
                {SEARCHABLE_IMAGE_TYPES.map((t) => {
                  const isActive = searchType === t.value;
                  return (
                    <button
                      key={t.value}
                      type="button"
                      onClick={() => {
                        setSearchType(t.value);
                        setStartIndex(0);
                        setSelectedRemoteImg(null);
                      }}
                      className={`relative px-3.5 py-2 text-xs sm:text-sm font-semibold whitespace-nowrap transition-colors cursor-pointer outline-none !border-0 !shadow-none !rounded-lg ${
                        isActive
                          ? '!bg-white/10 text-white'
                          : '!bg-transparent text-white/55 hover:text-white/90 hover:!bg-white/[0.04]'
                      }`}
                    >
                      <span>{t.label}</span>
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className="absolute left-3 right-3 bottom-0.5 h-[2px] rounded-full bg-white"
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Barra compacta de filtros e paginação */}
              <div
                data-gamepad-row="remote-image-filters"
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex flex-wrap items-center gap-2.5">
                  {/* Fonte / Provedor */}
                  <div className="relative">
                    <select
                      aria-label="Filtrar por fonte"
                      value={selectedProvider}
                      onChange={(e) => {
                        setSelectedProvider(e.target.value);
                        setStartIndex(0);
                      }}
                      className="appearance-none lype-glass-pill text-white text-xs font-medium px-3 py-1.5 pr-8 rounded-lg focus:border-white focus:ring-1 focus:ring-white outline-none cursor-pointer"
                    >
                      <option value="" className="bg-neutral-900 text-white">
                        Fonte: Todas
                      </option>
                      {providers.map((prov) => (
                        <option key={prov.Name} value={prov.Name} className="bg-neutral-900 text-white">
                          Fonte: {prov.Name}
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

                  {/* Idioma */}
                  <div className="relative">
                    <select
                      aria-label="Filtrar por idioma"
                      value={languageFilter}
                      onChange={(e) => {
                        const val = e.target.value;
                        setLanguageFilter(val);
                        if (val !== 'all' && !includeAllLanguages) {
                          setIncludeAllLanguages(true);
                        }
                      }}
                      className="appearance-none lype-glass-pill text-white text-xs font-medium px-3 py-1.5 pr-8 rounded-lg focus:border-white focus:ring-1 focus:ring-white outline-none cursor-pointer"
                    >
                      <option value="all" className="bg-neutral-900 text-white">
                        Idioma: Padrão
                      </option>
                      <option value="pt" className="bg-neutral-900 text-white">
                        Idioma: Português (PT)
                      </option>
                      <option value="en" className="bg-neutral-900 text-white">
                        Idioma: Inglês (EN)
                      </option>
                      <option value="none" className="bg-neutral-900 text-white">
                        Idioma: Sem texto
                      </option>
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

                  {/* Toggle "Todos os idiomas" */}
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={includeAllLanguages}
                    onClick={() => {
                      setIncludeAllLanguages((prev) => !prev);
                      setStartIndex(0);
                    }}
                    className="flex items-center gap-2 text-xs font-medium text-white/85 hover:text-white focus:ring-2 focus:ring-white rounded-lg px-2.5 py-1.5 lype-glass-pill transition-all cursor-pointer outline-none"
                  >
                    <span
                      className={`w-3.5 h-3.5 rounded-sm border flex items-center justify-center transition-colors ${
                        includeAllLanguages
                          ? 'bg-white border-white text-black'
                          : 'border-white/50 bg-transparent'
                      }`}
                    >
                      {includeAllLanguages && (
                        <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </span>
                    <span>Todos os idiomas</span>
                  </button>
                </div>

                {/* Contagem + Paginação */}
                <div className="flex items-center gap-2">
                  <span className="text-xs text-white/60 font-medium tabular-nums">
                    {totalRecords === 0
                      ? '0 imagens'
                      : totalRecords <= PAGE_SIZE
                        ? `${filteredRemoteImages.length} ${
                            filteredRemoteImages.length === 1 ? 'imagem' : 'imagens'
                          }`
                        : `${rangeStart}–${rangeEnd} de ${totalRecords}`}
                  </span>

                  {(canPrevPage || canNextPage) && (
                    <div className="flex items-center gap-1 ml-1">
                      <button
                        type="button"
                        disabled={!canPrevPage || loadingRemote}
                        onClick={() => setStartIndex((prev) => Math.max(0, prev - PAGE_SIZE))}
                        title="Página anterior"
                        aria-label="Página anterior"
                        className="!p-0 w-7 h-7 rounded-lg lype-glass-pill flex items-center justify-center text-white/85 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-25 disabled:pointer-events-none"
                      >
                        <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.3} d="M15 19l-7-7 7-7" />
                        </svg>
                      </button>

                      <button
                        type="button"
                        disabled={!canNextPage || loadingRemote}
                        onClick={() => setStartIndex((prev) => prev + PAGE_SIZE)}
                        title="Próxima página"
                        aria-label="Próxima página"
                        className="!p-0 w-7 h-7 rounded-lg lype-glass-pill flex items-center justify-center text-white/85 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-25 disabled:pointer-events-none"
                      >
                        <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.3} d="M9 5l7 7-7 7" />
                        </svg>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* CORPO PRINCIPAL DA GALERIA: GRADE À ESQUERDA + PRÉVIA À DIREITA */}
            <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-5 px-6 sm:px-7 py-5 overflow-y-auto lg:overflow-hidden">
              {/* GRADE DE RESULTADOS */}
              <div
                data-gamepad-scroll-container="true"
                className="flex-1 min-h-0 lg:overflow-y-auto pr-0.5"
              >
                {loadingRemote ? (
                  <div
                    className={`grid gap-4 ${
                      isPosterCategory
                        ? 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4'
                        : 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3'
                    }`}
                  >
                    {Array.from({ length: 9 }).map((_, idx) => (
                      <div
                        key={idx}
                        className={`rounded-xl bg-white/5 animate-pulse ${
                          isPosterCategory ? 'aspect-[2/3]' : 'aspect-video'
                        }`}
                      />
                    ))}
                  </div>
                ) : filteredRemoteImages.length === 0 ? (
                  <div className="h-full min-h-[240px] flex flex-col items-center justify-center py-12 text-center">
                    <p className="text-white/55 text-sm font-medium mb-3">
                      Nenhuma imagem encontrada para os filtros selecionados.
                    </p>
                    {!includeAllLanguages && (
                      <button
                        type="button"
                        onClick={() => setIncludeAllLanguages(true)}
                        className="px-4 py-2 rounded-lg bg-white text-black text-xs font-bold hover:bg-white/90 focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none"
                      >
                        Ativar &quot;Todos os idiomas&quot;
                      </button>
                    )}
                  </div>
                ) : (
                  <div
                    className={`grid gap-4 pb-4 ${
                      isPosterCategory
                        ? 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4'
                        : 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3'
                    }`}
                  >
                    {filteredRemoteImages.map((remoteImg, idx) => {
                      const rawPreviewUrl = remoteImg.ThumbnailUrl || remoteImg.Url;
                      const previewUrl =
                        typeof rawPreviewUrl === 'string' && /^https?:\/\//i.test(rawPreviewUrl.trim())
                          ? rawPreviewUrl.trim()
                          : '';
                      const provider = remoteImg.ProviderName || 'Remoto';
                      const dimsKey = remoteImg.Url || String(idx);
                      const resolution =
                        remoteImg.Width && remoteImg.Height
                          ? `${remoteImg.Width} × ${remoteImg.Height}`
                          : remoteMeasuredDims[dimsKey] || '—';
                      const langLabel = formatLanguageLabel(remoteImg.Language);
                      const isSelected = selectedRemoteImg?.Url === remoteImg.Url;

                      return (
                        <button
                          key={`${remoteImg.Url}-${idx}`}
                          type="button"
                          onClick={() => setSelectedRemoteImg(remoteImg)}
                          onDoubleClick={() => handleApplyRemoteImage(remoteImg)}
                          className={`gamepad-card group text-left rounded-xl overflow-hidden flex flex-col bg-transparent p-0 transition-all cursor-pointer outline-none ${
                            isSelected
                              ? 'border-2 border-white ring-2 ring-white/40 shadow-[0_0_24px_rgba(255,255,255,0.16)]'
                              : 'border border-white/10 hover:border-white/35'
                          }`}
                        >
                          {/* Prévia da imagem respeitando o formato */}
                          <div
                            className={`relative w-full bg-black/40 flex items-center justify-center overflow-hidden ${
                              isPosterCategory ? 'aspect-[2/3]' : 'aspect-video'
                            }`}
                          >
                            <img
                              src={previewUrl}
                              alt={`${provider} ${resolution}`}
                              loading="lazy"
                              onLoad={(e) => {
                                const nw = e.currentTarget.naturalWidth;
                                const nh = e.currentTarget.naturalHeight;
                                if (nw && nh && (!remoteImg.Width || !remoteImg.Height)) {
                                  setRemoteMeasuredDims((prev) => ({
                                    ...prev,
                                    [dimsKey]: `${nw} × ${nh}`,
                                  }));
                                }
                              }}
                              className={
                                isContainCategory
                                  ? 'max-w-full max-h-full object-contain p-3'
                                  : 'w-full h-full object-cover'
                              }
                            />

                            {/* Indicador de seleção em BRANCO */}
                            {isSelected && (
                              <span
                                aria-label="Selecionada"
                                className="absolute top-2 right-2 w-6 h-6 rounded-full bg-white text-black flex items-center justify-center shadow-lg"
                              >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                                </svg>
                              </span>
                            )}
                          </div>

                          {/* Metadados compactos */}
                          <div className="w-full px-2.5 py-2 bg-white/[0.03] border-t border-white/[0.06] flex items-center justify-between gap-2 text-[11px] text-white/65">
                            <span className="font-medium text-white/90 truncate">{provider}</span>
                            <span className="truncate shrink-0">
                              {resolution}
                              {remoteImg.Language ? ` • ${langLabel}` : ''}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* PAINEL LATERAL DE PRÉVIA E APLICAÇÃO */}
              <aside className="w-full lg:w-[320px] xl:w-[340px] shrink-0 bg-white/[0.035] border border-white/[0.08] shadow-[inset_0_1px_0_0_rgba(255,255,255,0.06)] rounded-xl p-4 flex flex-col justify-between gap-4">
                <div className="space-y-4">
                  <h2 className="text-sm font-semibold text-white/95">Prévia</h2>

                  {selectedRemoteImg ? (
                    <>
                      <div
                        className={`w-full rounded-lg bg-black/40 border border-white/[0.08] overflow-hidden flex items-center justify-center ${
                          isPosterCategory ? 'aspect-[2/3] max-h-[280px] mx-auto' : 'aspect-video'
                        }`}
                      >
                        <img
                          src={(() => {
                            const raw = selectedRemoteImg.ThumbnailUrl || selectedRemoteImg.Url;
                            return typeof raw === 'string' && /^https?:\/\//i.test(raw.trim()) ? raw.trim() : '';
                          })()}
                          alt="Prévia selecionada"
                          className={
                            isContainCategory
                              ? 'max-w-full max-h-full object-contain p-3'
                              : 'w-full h-full object-cover'
                          }
                        />
                      </div>

                      <dl className="space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <dt className="text-white/50">Fonte</dt>
                          <dd className="font-medium text-white/95 truncate">
                            {selectedRemoteImg.ProviderName || 'Remoto'}
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <dt className="text-white/50">Resolução</dt>
                          <dd className="font-medium text-white/95 tabular-nums">
                            {selectedRemoteImg.Width && selectedRemoteImg.Height
                              ? `${selectedRemoteImg.Width} × ${selectedRemoteImg.Height}`
                              : remoteMeasuredDims[selectedRemoteImg.Url] || '—'}
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <dt className="text-white/50">Idioma</dt>
                          <dd className="font-medium text-white/95">
                            {formatLanguageLabel(selectedRemoteImg.Language)}
                          </dd>
                        </div>
                        {formatRemoteRating(selectedRemoteImg) && (
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-white/50">Avaliação</dt>
                            <dd className="font-medium text-white/95">
                              {formatRemoteRating(selectedRemoteImg)}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </>
                  ) : (
                    <div className="aspect-video rounded-lg bg-black/35 border border-dashed border-white/15 flex items-center justify-center text-xs text-white/45 text-center p-4">
                      Selecione uma imagem na galeria para visualizar os detalhes.
                    </div>
                  )}
                </div>

                {/* Botões principais: Branco com texto escuro para ação primária */}
                <div data-gamepad-row="remote-preview-actions" className="flex flex-col gap-2.5 pt-2">
                  <button
                    type="button"
                    disabled={!selectedRemoteImg || Boolean(downloadingUrl)}
                    onClick={() => handleApplyRemoteImage(selectedRemoteImg)}
                    className="w-full py-2.5 px-4 rounded-lg bg-white text-black text-sm font-bold hover:bg-white/90 focus:ring-2 focus:ring-white focus:ring-offset-2 focus:ring-offset-black transition-all cursor-pointer outline-none disabled:opacity-40 disabled:pointer-events-none flex items-center justify-center gap-2"
                  >
                    {downloadingUrl ? (
                      <>
                        <svg className="w-4 h-4 shrink-0 animate-spin text-black" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                        </svg>
                        <span>Aplicando...</span>
                      </>
                    ) : (
                      <>
                        <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                        </svg>
                        <span>Usar esta imagem</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setView('manage')}
                    className="w-full py-2.5 px-4 rounded-lg lype-glass-pill text-sm font-semibold text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none"
                  >
                    Cancelar
                  </button>
                </div>
              </aside>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
