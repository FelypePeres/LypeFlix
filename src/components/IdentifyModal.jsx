// src/components/IdentifyModal.jsx
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { searchRemoteMetadata, applyRemoteMetadata } from '../api/jellyfin';
import { clearGamepadFocus } from '../hooks/useGamepadNavigation';

export default function IdentifyModal({ item, onClose, onIdentified }) {
  const itemId = item?.Id;
  const itemType = item?.Type || 'Movie';
  const itemTypeLabel = itemType === 'Series' ? 'Série' : 'Filme';

  // Formulário de busca: todos os campos iniciam vazios e limpos
  const [name, setName] = useState('');
  const [year, setYear] = useState('');
  const [imdbId, setImdbId] = useState('');
  const [tmdbId, setTmdbId] = useState('');
  const [showIdentifiers, setShowIdentifiers] = useState(false);

  // Estado da busca e resultados
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchError, setSearchError] = useState(null);
  const [brokenImages, setBrokenImages] = useState({});

  // Etapa de confirmação
  const [selectedResult, setSelectedResult] = useState(null);
  const [replaceAllImages, setReplaceAllImages] = useState(true);
  const [applying, setApplying] = useState(false);

  // Feedback Toast
  const [toast, setToast] = useState(null);

  const nameInputRef = useRef(null);
  const containerRef = useRef(null);
  const scrollContainerRef = useRef(null);
  const savedScrollTopRef = useRef(0);

  const showToast = useCallback((message, type = 'info') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4000);
  }, []);

  // Foca no campo de nome na abertura
  useEffect(() => {
    if (nameInputRef.current) {
      nameInputRef.current.focus();
    }
  }, []);

  // Restaura a posição de rolagem dos resultados ao retornar da confirmação
  useEffect(() => {
    if (!selectedResult && scrollContainerRef.current && savedScrollTopRef.current > 0) {
      scrollContainerRef.current.scrollTop = savedScrollTopRef.current;
    }
  }, [selectedResult]);

  const handleSearch = async (
    queryName = name,
    queryYear = year,
    queryImdb = imdbId,
    queryTmdb = tmdbId
  ) => {
    if (!itemId) return;
    if (!queryName && !queryImdb && !queryTmdb) {
      showToast('Digite ao menos o nome do título ou um ID externo para pesquisar.', 'error');
      return;
    }

    setLoading(true);
    setSearchError(null);
    setHasSearched(true);
    setSelectedResult(null);
    setBrokenImages({});
    savedScrollTopRef.current = 0;

    try {
      const data = await searchRemoteMetadata(itemId, itemType, {
        name: queryName,
        year: queryYear,
        imdbId: queryImdb,
        tmdbId: queryTmdb,
      });

      setResults(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error('Erro ao pesquisar metadados remotos:', err);
      setSearchError(
        'Não foi possível consultar os provedores de metadados. Verifique a conexão com o servidor.'
      );
      setResults([]);
    } finally {
      setLoading(false);
    }
  };

  const handleSelectResult = (res) => {
    if (scrollContainerRef.current) {
      savedScrollTopRef.current = scrollContainerRef.current.scrollTop;
    }
    setSelectedResult(res);
  };

  const handleConfirmIdentify = async () => {
    if (!selectedResult || !itemId) return;

    setApplying(true);
    try {
      await applyRemoteMetadata(itemId, selectedResult, { replaceAllImages });
      showToast('Título identificado com sucesso! Atualizando informações...', 'success');

      // Aguarda 1,2s para que o Jellyfin grave as informações antes de recarregar a tela
      setTimeout(async () => {
        if (onIdentified) {
          await onIdentified();
        }
      }, 1200);
    } catch (err) {
      console.error('Erro ao aplicar metadados:', err);
      showToast('Falha ao aplicar a identificação no servidor Jellyfin.', 'error');
      setApplying(false);
    }
  };

  // Navegação e suporte a ESC / Botão B do controle Xbox
  const handleBackStep = useCallback(() => {
    if (applying) return;
    if (selectedResult) {
      setSelectedResult(null);
      return;
    }
    onClose();
  }, [applying, selectedResult, onClose]);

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
    window.addEventListener('lypeflix-identify-back', handleCustomBack);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('lypeflix-identify-back', handleCustomBack);
    };
  }, [handleBackStep]);

  useEffect(() => {
    clearGamepadFocus();
  }, [selectedResult, results.length]);

  const modalMaxWidthClass =
    !selectedResult && (results.length > 0 || loading) ? 'max-w-5xl' : 'max-w-3xl';

  return (
    <div
      ref={containerRef}
      onClick={handleBackStep}
      className="fixed inset-0 z-[120] bg-black/55 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 font-sans animate-in fade-in duration-200 select-none"
    >
      {/* Toast flutuante de notificação */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          onClick={(e) => e.stopPropagation()}
          className={`fixed bottom-5 right-5 z-[150] max-w-sm px-4 py-2.5 rounded-xl lype-glass-bar border text-xs sm:text-sm font-medium flex items-center gap-3 shadow-[0_12px_32px_rgba(0,0,0,0.8)] animate-in fade-in slide-in-from-bottom-2 duration-200 ${
            toast.type === 'error'
              ? 'bg-red-500/20 border-red-500/40 text-red-200'
              : '!bg-[rgba(16,16,22,0.88)] border-white/[0.14] text-white/95'
          }`}
        >
          {toast.type === 'success' && (
            <svg className="w-4 h-4 text-white shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
            </svg>
          )}
          {toast.type === 'error' && (
            <svg className="w-4 h-4 text-red-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
            </svg>
          )}
          <span>{toast.message}</span>
        </div>
      )}

      {/* JANELA MODAL EM VIDRO ESCURO */}
      <div
        data-gamepad-scope="identify-modal"
        onClick={(e) => e.stopPropagation()}
        className={`w-full ${modalMaxWidthClass} max-h-[92vh] lype-glass-modal !bg-[linear-gradient(180deg,rgba(18,18,24,0.68)_0%,rgba(8,8,12,0.78)_100%)] !backdrop-blur-2xl !border-white/[0.12] !shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12),0_24px_64px_rgba(0,0,0,0.85)] rounded-2xl flex flex-col overflow-hidden text-white transition-[max-width] duration-200`}
      >
        {/* CABEÇALHO ÚNICO */}
        <header
          data-gamepad-row="identify-header"
          className="px-6 sm:px-7 py-4 bg-white/[0.02] border-b border-white/[0.06] flex items-center justify-between gap-4 shrink-0"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <button
              type="button"
              onClick={handleBackStep}
              disabled={applying}
              title={selectedResult ? 'Voltar para os resultados' : 'Voltar para a tela de detalhes'}
              aria-label={selectedResult ? 'Voltar para os resultados' : 'Voltar para a tela de detalhes'}
              className="!p-0 w-9 h-9 rounded-full lype-glass-pill flex items-center justify-center text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none shrink-0 disabled:opacity-40"
            >
              <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M15 19l-7-7 7-7" />
              </svg>
            </button>

            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight text-left truncate">
                {selectedResult ? 'Confirmar identificação' : 'Identificar título'}
              </h1>
              <p className="text-xs sm:text-sm text-white/60 truncate mt-0.5">
                {item?.Name ? `Título atual: ${item.Name} • ${itemTypeLabel}` : itemTypeLabel}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={applying}
            title="Fechar (ESC)"
            aria-label="Fechar"
            className="!p-0 w-9 h-9 rounded-full lype-glass-pill flex items-center justify-center text-white/85 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none shrink-0 disabled:opacity-40"
          >
            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </header>

        {/* ÁREA DE CONTEÚDO ROLÁVEL */}
        <div
          ref={scrollContainerRef}
          data-gamepad-scroll-container="true"
          className="flex-1 overflow-y-auto px-6 sm:px-7 py-5"
        >
          {!selectedResult ? (
            <div className="space-y-6">
              {/* ETAPA 1: FORMULÁRIO DE BUSCA */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSearch();
                }}
                className="space-y-3.5"
              >
                <p className="text-xs sm:text-sm text-white/65">
                  Pesquise o título correto para atualizar a identificação.
                </p>

                <div
                  data-gamepad-row="identify-search-main"
                  className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
                >
                  {/* Nome do Título */}
                  <div className="sm:col-span-7">
                    <label
                      htmlFor="identify-title-name"
                      className="block text-xs font-medium text-white/75 mb-1.5"
                    >
                      Nome do título
                    </label>
                    <input
                      id="identify-title-name"
                      ref={nameInputRef}
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={
                        itemType === 'Series'
                          ? 'Digite o nome da série'
                          : 'Digite o nome do filme'
                      }
                      className="w-full lype-glass-input focus:border-white rounded-lg px-3.5 py-2 text-sm text-white placeholder-white/35 outline-none transition-all focus:ring-1 focus:ring-white select-text"
                    />
                  </div>

                  {/* Ano de Lançamento */}
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="identify-title-year"
                      className="block text-xs font-medium text-white/75 mb-1.5"
                    >
                      Ano
                    </label>
                    <input
                      id="identify-title-year"
                      type="text"
                      maxLength={4}
                      value={year}
                      onChange={(e) => setYear(e.target.value.replace(/\D/g, ''))}
                      placeholder="Opcional"
                      className="w-full lype-glass-input focus:border-white rounded-lg px-3 py-2 text-sm text-white placeholder-white/35 outline-none transition-all focus:ring-1 focus:ring-white select-text text-center font-mono"
                    />
                  </div>

                  {/* Botão de Pesquisar */}
                  <div className="sm:col-span-3">
                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full py-2 px-4 rounded-lg bg-white text-black font-bold text-sm hover:bg-white/90 focus:ring-2 focus:ring-white transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed outline-none inline-flex items-center justify-center gap-2"
                    >
                      {loading ? (
                        <>
                          <span className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin shrink-0" />
                          <span>Buscando...</span>
                        </>
                      ) : (
                        <>
                          <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                          </svg>
                          <span>Pesquisar</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Seção expansível: Buscar por identificadores */}
                <div>
                  <button
                    type="button"
                    onClick={() => setShowIdentifiers((prev) => !prev)}
                    className="!p-0 !bg-transparent !border-0 !shadow-none inline-flex items-center gap-1.5 text-xs text-white/65 hover:text-white cursor-pointer outline-none"
                  >
                    <svg
                      className={`w-3.5 h-3.5 shrink-0 transition-transform ${showIdentifiers ? 'rotate-90' : ''}`}
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M9 5l7 7-7 7" />
                    </svg>
                    <span>
                      Buscar por <strong className="font-semibold text-white/90">identificadores</strong>
                    </span>
                  </button>

                  {showIdentifiers && (
                    <div
                      data-gamepad-row="identify-search-ids"
                      className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3"
                    >
                      <div>
                        <label
                          htmlFor="identify-imdb-id"
                          className="block text-xs font-medium text-white/75 mb-1.5"
                        >
                          IMDb ID
                        </label>
                        <input
                          id="identify-imdb-id"
                          type="text"
                          value={imdbId}
                          onChange={(e) => setImdbId(e.target.value)}
                          placeholder="Identificador IMDb (ex: tt0816692)"
                          className="w-full lype-glass-input focus:border-white rounded-lg px-3.5 py-2 text-xs sm:text-sm text-white placeholder-white/35 outline-none transition-all focus:ring-1 focus:ring-white select-text font-mono"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="identify-tmdb-id"
                          className="block text-xs font-medium text-white/75 mb-1.5"
                        >
                          TMDb ID
                        </label>
                        <input
                          id="identify-tmdb-id"
                          type="text"
                          value={tmdbId}
                          onChange={(e) => setTmdbId(e.target.value)}
                          placeholder="Identificador TMDb (ex: 157336)"
                          className="w-full lype-glass-input focus:border-white rounded-lg px-3.5 py-2 text-xs sm:text-sm text-white placeholder-white/35 outline-none transition-all focus:ring-1 focus:ring-white select-text font-mono"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </form>

              {/* ETAPA 2: GRADE DE RESULTADOS */}
              {loading ? (
                <div className="py-16 flex flex-col items-center justify-center gap-3">
                  <span className="w-8 h-8 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <p className="text-white/70 text-xs sm:text-sm font-medium">
                    Consultando provedores de metadados...
                  </p>
                </div>
              ) : searchError ? (
                <div className="p-5 text-center bg-red-500/15 border border-red-500/35 rounded-xl max-w-xl mx-auto">
                  <p className="text-red-200 text-xs sm:text-sm font-medium">{searchError}</p>
                </div>
              ) : results.length > 0 ? (
                <div className="space-y-3.5 pt-2 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="text-sm font-semibold text-white/95">Resultados</h2>
                    <span className="text-xs text-white/55 tabular-nums">
                      {results.length}{' '}
                      {results.length === 1 ? 'encontrado' : 'encontrados'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                    {results.map((res, index) => {
                      const imgKey = `${res.Name}-${res.ProductionYear}-${index}`;
                      const safeImgUrl =
                        typeof res.ImageUrl === 'string' && /^https?:\/\//i.test(res.ImageUrl.trim())
                          ? res.ImageUrl.trim()
                          : '';
                      const hasImage = Boolean(safeImgUrl) && !brokenImages[imgKey];
                      const provider = res.SearchProviderName || 'Provedor';
                      const yearStr = res.ProductionYear ? String(res.ProductionYear) : '';

                      return (
                        <button
                          key={imgKey}
                          type="button"
                          data-identify-card="true"
                          onClick={() => handleSelectResult(res)}
                          className="gamepad-card group flex flex-col text-left !bg-transparent !border-0 !shadow-none !p-0 rounded-xl transition-all duration-200 cursor-pointer outline-none"
                        >
                          {/* Pôster limpo 2:3 sem etiquetas sobrepostas */}
                          <div className="aspect-[2/3] w-full rounded-xl bg-black/40 border border-white/[0.08] group-hover:border-white/40 overflow-hidden shrink-0 flex items-center justify-center">
                            {hasImage ? (
                              <img
                                src={safeImgUrl}
                                alt={res.Name}
                                loading="lazy"
                                className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                                onError={() => {
                                  setBrokenImages((prev) => ({ ...prev, [imgKey]: true }));
                                }}
                              />
                            ) : (
                              <div className="w-full h-full flex flex-col items-center justify-center p-3 text-center bg-white/[0.025]">
                                <svg className="w-7 h-7 text-white/25 mb-1.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 4v16M17 4v16M3 8h4m10 0h4M3 12h18M3 16h4m10 0h4M4 20h16a1 1 0 001-1V5a1 1 0 00-1-1H4a1 1 0 00-1 1v14a1 1 0 001 1z" />
                                </svg>
                                <span className="text-[11px] text-white/40">Sem imagem</span>
                              </div>
                            )}
                          </div>

                          {/* Nome, ano e provedor abaixo do pôster */}
                          <div className="pt-2 px-0.5 space-y-0.5 w-full min-w-0">
                            <h3
                              title={res.Name}
                              className="text-xs sm:text-sm font-semibold text-white/95 group-hover:text-white line-clamp-2 leading-snug"
                            >
                              {res.Name}
                            </h3>
                            {res.OriginalTitle && res.OriginalTitle !== res.Name && (
                              <p
                                title={res.OriginalTitle}
                                className="text-[11px] text-white/45 truncate"
                              >
                                {res.OriginalTitle}
                              </p>
                            )}
                            <p className="text-[11px] text-white/55 truncate">
                              {[yearStr || 'Ano desconhecido', provider].join(' • ')}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : hasSearched ? (
                <div className="py-10 px-6 text-center bg-white/[0.025] border border-white/[0.06] rounded-xl space-y-2">
                  <h3 className="text-sm font-semibold text-white/90">Nenhum resultado encontrado</h3>
                  <p className="text-xs text-white/55 max-w-md mx-auto leading-relaxed">
                    Não encontramos títulos correspondentes. Tente simplificar o nome, ajustar o ano ou informar o IMDb ID ou TMDb ID em &quot;Buscar por identificadores&quot;.
                  </p>
                </div>
              ) : null}
            </div>
          ) : (
            /* ETAPA 3: CONFIRMAÇÃO DA IDENTIFICAÇÃO */
            <div className="space-y-6 animate-in fade-in duration-200">
              <div className="flex flex-col sm:flex-row gap-6 items-start">
                {/* Pôster à esquerda */}
                <div className="w-40 sm:w-48 aspect-[2/3] rounded-xl bg-black/40 border border-white/[0.08] overflow-hidden shrink-0 flex items-center justify-center shadow-lg mx-auto sm:mx-0">
                  {typeof selectedResult.ImageUrl === 'string' && /^https?:\/\//i.test(selectedResult.ImageUrl.trim()) ? (
                    <img
                      src={selectedResult.ImageUrl.trim()}
                      alt={selectedResult.Name}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="flex flex-col items-center justify-center p-4 text-center text-white/35 gap-1.5">
                      <svg className="w-8 h-8 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 4v16M17 4v16M3 8h4m10 0h4M3 12h18M3 16h4m10 0h4M4 20h16a1 1 0 001-1V5a1 1 0 00-1-1H4a1 1 0 00-1 1v14a1 1 0 001 1z" />
                      </svg>
                      <span className="text-xs">Sem pôster</span>
                    </div>
                  )}
                </div>

                {/* Informações do resultado escolhido à direita */}
                <div className="flex-1 min-w-0 space-y-3">
                  <div>
                    <span className="text-[11px] font-medium text-white/50">
                      Resultado escolhido
                    </span>
                    <h2 className="text-xl sm:text-2xl font-bold text-white leading-tight mt-0.5 break-words">
                      {selectedResult.Name}
                    </h2>
                    {selectedResult.OriginalTitle &&
                      selectedResult.OriginalTitle !== selectedResult.Name && (
                        <p className="text-xs text-white/55 italic mt-0.5">
                          Título original: {selectedResult.OriginalTitle}
                        </p>
                      )}
                    <p className="text-xs sm:text-sm text-white/65 mt-1">
                      {[
                        selectedResult.ProductionYear || null,
                        itemTypeLabel,
                        selectedResult.SearchProviderName || 'Provedor',
                      ]
                        .filter(Boolean)
                        .join(' • ')}
                    </p>
                  </div>

                  {selectedResult.Overview && (
                    <div className="max-h-36 overflow-y-auto pr-1 text-xs sm:text-sm text-white/75 leading-relaxed">
                      {selectedResult.Overview}
                    </div>
                  )}

                  {selectedResult.ProviderIds &&
                    Object.keys(selectedResult.ProviderIds).length > 0 && (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-white/50">
                        {Object.entries(selectedResult.ProviderIds).map(([key, val]) => (
                          <span key={key}>
                            {key}: <span className="font-mono text-white/75">{val}</span>
                          </span>
                        ))}
                      </div>
                    )}

                  {/* Opção de Substituição de Imagens (checkbox branco) */}
                  <div className="pt-2">
                    <label className="flex items-start gap-3 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={replaceAllImages}
                        onChange={(e) => setReplaceAllImages(e.target.checked)}
                        disabled={applying}
                        className="mt-0.5 w-4 h-4 rounded accent-white cursor-pointer shrink-0"
                      />
                      <div>
                        <span className="text-xs sm:text-sm font-semibold text-white block">
                          Substituir imagens existentes
                        </span>
                        <span className="text-xs text-white/55 block mt-0.5 leading-relaxed">
                          Atualiza capas, imagens de fundo e logos com as artes do provedor.
                        </span>
                      </div>
                    </label>
                  </div>
                </div>
              </div>

              {/* Barra inferior de ações da confirmação */}
              <div
                data-gamepad-row="identify-confirm-actions"
                className="pt-4 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-3"
              >
                <button
                  type="button"
                  onClick={() => setSelectedResult(null)}
                  disabled={applying}
                  className="!p-0 !bg-transparent !border-0 !shadow-none inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium text-white/75 hover:text-white focus:ring-2 focus:ring-white rounded-lg px-2 py-1 transition cursor-pointer outline-none disabled:opacity-40"
                >
                  <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M15 19l-7-7 7-7" />
                  </svg>
                  <span>Escolher outro resultado</span>
                </button>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setSelectedResult(null)}
                    disabled={applying}
                    className="px-4 py-2 rounded-lg lype-glass-pill text-xs sm:text-sm font-semibold text-white/90 hover:text-white focus:ring-2 focus:ring-white transition cursor-pointer outline-none disabled:opacity-40"
                  >
                    Cancelar
                  </button>

                  <button
                    type="button"
                    onClick={handleConfirmIdentify}
                    disabled={applying}
                    className="px-5 py-2 rounded-lg bg-white text-black text-xs sm:text-sm font-bold hover:bg-white/90 focus:ring-2 focus:ring-white transition-all inline-flex items-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed outline-none"
                  >
                    {applying ? (
                      <>
                        <span className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin shrink-0" />
                        <span>Aplicando...</span>
                      </>
                    ) : (
                      <>
                        <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                        </svg>
                        <span>Confirmar e aplicar</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
