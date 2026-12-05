// src/components/ControlPanel.jsx
import { useEffect, useState, useCallback } from 'react';
import {
  fetchWithAuth,
  getServerUrl,
  getItemCounts,
  getSystemInfo,
  getUserLibraries,
  refreshAllLibraries,
  refreshLibraryById,
  restartServer,
  shutdownServer,
} from '../api/jellyfin';

function LibraryTypeIcon({ collectionType }) {
  if (collectionType === 'movies') {
    return (
      <svg className="w-4 h-4 shrink-0 text-white/70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.9}
          d="M7 4v16M17 4v16M3 8h4m10 0h4M3 12h18M3 16h4m10 0h4M4 20h16a1 1 0 001-1V5a1 1 0 00-1-1H4a1 1 0 00-1 1v14a1 1 0 001 1z"
        />
      </svg>
    );
  }
  if (collectionType === 'tvshows') {
    return (
      <svg className="w-4 h-4 shrink-0 text-white/70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.9}
          d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
        />
      </svg>
    );
  }
  if (collectionType === 'boxsets') {
    return (
      <svg className="w-4 h-4 shrink-0 text-white/70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.9}
          d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"
        />
      </svg>
    );
  }
  return (
    <svg className="w-4 h-4 shrink-0 text-white/70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.9}
        d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"
      />
    </svg>
  );
}

export default function ControlPanel({ onBack, onLibraryRefresh }) {
  const userId = localStorage.getItem('jellyfin_user_id');
  const serverUrl = getServerUrl();

  const [systemInfo, setSystemInfo] = useState(null);
  const [counts, setCounts] = useState({
    MovieCount: 0,
    SeriesCount: 0,
    EpisodeCount: 0,
    BoxSetCount: 0,
  });
  const [libraries, setLibraries] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);

  // Estados de ação e feedback
  const [scanningTarget, setScanningTarget] = useState(null); // 'all' | 'movies' | 'series' | lib.Id | null
  const [statusMessage, setStatusMessage] = useState(null); // { type: 'success' | 'error' | 'info', text: string }
  const [confirmModal, setConfirmModal] = useState(null); // 'restart' | 'shutdown' | null
  const [powerLoading, setPowerLoading] = useState(false);

  const showNotification = (type, text, duration = 6000) => {
    setStatusMessage({ type, text });
    if (duration > 0) {
      setTimeout(() => {
        setStatusMessage((prev) => (prev?.text === text ? null : prev));
      }, duration);
    }
  };

  const loadPanelData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [infoRes, countsRes, libsRes, sessionsRes] = await Promise.allSettled([
        getSystemInfo(),
        getItemCounts(userId),
        getUserLibraries(userId),
        fetchWithAuth('/Sessions'),
      ]);

      if (infoRes.status === 'fulfilled' && infoRes.value) {
        setSystemInfo(infoRes.value);
      }
      if (countsRes.status === 'fulfilled' && countsRes.value) {
        setCounts(countsRes.value);
      }
      if (libsRes.status === 'fulfilled' && Array.isArray(libsRes.value)) {
        setLibraries(libsRes.value);
      }
      if (sessionsRes.status === 'fulfilled' && Array.isArray(sessionsRes.value)) {
        setSessions(sessionsRes.value);
      }
    } catch (err) {
      console.error('Erro ao carregar dados do Painel de Controle:', err);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    loadPanelData();
  }, [loadPanelData]);

  // Identifica bibliotecas de Filmes e de Séries
  const findMovieLibraries = () => {
    return libraries.filter(
      (lib) =>
        lib.CollectionType === 'movies' ||
        /filme|movie/i.test(lib.Name || '')
    );
  };

  const findSeriesLibraries = () => {
    return libraries.filter(
      (lib) =>
        lib.CollectionType === 'tvshows' ||
        /s[eé]rie|tv|show|anime/i.test(lib.Name || '')
    );
  };

  // Dispara polling automático após atualizar biblioteca para refletir contadores e catálogo imediatamente
  const triggerPostScanRefresh = () => {
    if (onLibraryRefresh) {
      onLibraryRefresh();
    }
    const delays = [2500, 5000, 9000, 14000];
    delays.forEach((ms) => {
      setTimeout(() => {
        loadPanelData(true);
        if (onLibraryRefresh) onLibraryRefresh();
      }, ms);
    });
  };

  // Atualizar Biblioteca de Filmes
  const handleRefreshMovies = async () => {
    setScanningTarget('movies');
    try {
      const movieLibs = findMovieLibraries();
      if (movieLibs.length > 0) {
        await Promise.all(movieLibs.map((lib) => refreshLibraryById(lib.Id)));
        const names = movieLibs.map((l) => l.Name).join(', ');
        showNotification(
          'success',
          `Varredura iniciada na biblioteca de Filmes (${names})! Os novos filmes aparecerão em instantes.`
        );
      } else {
        await refreshAllLibraries();
        showNotification(
          'success',
          'Varredura de Filmes iniciada! Atualizando catálogo...'
        );
      }
      triggerPostScanRefresh();
    } catch (err) {
      console.error('Erro ao atualizar biblioteca de filmes:', err);
      showNotification(
        'error',
        'Erro ao solicitar atualização da biblioteca de Filmes. Verifique as permissões do usuário.'
      );
    } finally {
      setTimeout(() => setScanningTarget(null), 1500);
    }
  };

  // Atualizar Biblioteca de Séries
  const handleRefreshSeries = async () => {
    setScanningTarget('series');
    try {
      const seriesLibs = findSeriesLibraries();
      if (seriesLibs.length > 0) {
        await Promise.all(seriesLibs.map((lib) => refreshLibraryById(lib.Id)));
        const names = seriesLibs.map((l) => l.Name).join(', ');
        showNotification(
          'success',
          `Varredura iniciada na biblioteca de Séries (${names})! Os novos episódios aparecerão em instantes.`
        );
      } else {
        await refreshAllLibraries();
        showNotification(
          'success',
          'Varredura de Séries iniciada! Atualizando catálogo...'
        );
      }
      triggerPostScanRefresh();
    } catch (err) {
      console.error('Erro ao atualizar biblioteca de séries:', err);
      showNotification(
        'error',
        'Erro ao solicitar atualização da biblioteca de Séries. Verifique as permissões do usuário.'
      );
    } finally {
      setTimeout(() => setScanningTarget(null), 1500);
    }
  };

  // Atualizar Todas as Bibliotecas
  const handleRefreshBoth = async () => {
    setScanningTarget('all');
    try {
      await refreshAllLibraries();
      showNotification(
        'success',
        'Varredura completa iniciada em todas as bibliotecas (Filmes e Séries)!'
      );
      triggerPostScanRefresh();
    } catch (err) {
      console.error('Erro ao atualizar todas as bibliotecas:', err);
      showNotification(
        'error',
        'Erro ao atualizar as bibliotecas. Verifique se sua conta possui permissão de administrador.'
      );
    } finally {
      setTimeout(() => setScanningTarget(null), 1500);
    }
  };

  // Reiniciar ou Desligar o Servidor
  const handleConfirmPowerAction = async () => {
    if (!confirmModal) return;
    setPowerLoading(true);
    const action = confirmModal;

    try {
      if (action === 'restart') {
        await restartServer();
        showNotification(
          'info',
          'Comando enviado: O servidor Jellyfin está reiniciando. Aguarde alguns segundos até que ele volte a ficar online.',
          10000
        );
      } else if (action === 'shutdown') {
        await shutdownServer();
        showNotification(
          'info',
          'Comando enviado: O servidor Jellyfin foi desligado com sucesso.',
          10000
        );
      }
    } catch (err) {
      console.error(`Erro ao executar ${action}:`, err);
      showNotification(
        'error',
        `Não foi possível ${action === 'restart' ? 'reiniciar' : 'desligar'} o servidor. Verifique se o usuário atual é administrador.`
      );
    } finally {
      setPowerLoading(false);
      setConfirmModal(null);
    }
  };

  const formatNumber = (num) => {
    return Number(num || 0).toLocaleString('pt-BR');
  };

  const serverPaths = systemInfo
    ? [
        { label: 'Cache', path: systemInfo.CachePath },
        { label: 'Dados da aplicação', path: systemInfo.ProgramDataPath },
        { label: 'Registros (logs)', path: systemInfo.LogPath },
        { label: 'Metadados', path: systemInfo.InternalMetadataPath },
        { label: 'Transcodificação', path: systemInfo.TranscodingTempPath },
        { label: 'Web', path: systemInfo.WebPath },
      ].filter((item) => Boolean(item.path))
    : [];

  return (
    <div className="min-h-screen pt-24 sm:pt-28 px-6 sm:px-10 lg:px-14 pb-20 bg-black text-white animate-in fade-in duration-300 select-none">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* 1. CABEÇALHO DA PÁGINA */}
        <div
          data-gamepad-row="control-panel-header"
          className="flex flex-wrap items-center justify-between gap-4 pb-2"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <button
              type="button"
              onClick={onBack}
              title="Voltar para a Tela Principal"
              aria-label="Voltar para a Tela Principal"
              className="!p-0 w-9 h-9 rounded-full lype-glass-pill flex items-center justify-center text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none shrink-0"
            >
              <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <div className="min-w-0">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white text-left truncate">
                Painel de controle
              </h1>
              <p className="text-white/55 text-xs sm:text-sm mt-0.5">
                Servidor e bibliotecas
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => loadPanelData(false)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg lype-glass-pill text-xs font-semibold text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none shrink-0"
          >
            <svg
              className={`w-4 h-4 shrink-0 ${loading ? 'animate-spin' : ''}`}
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2.1}
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
            <span>Atualizar status</span>
          </button>
        </div>

        {/* Notificação de Status */}
        {statusMessage && (
          <div
            role="status"
            className={`px-4 py-3 rounded-xl border flex items-center justify-between gap-4 text-xs sm:text-sm font-medium transition-all ${
              statusMessage.type === 'success'
                ? 'bg-white/[0.08] border-white/[0.16] text-white'
                : statusMessage.type === 'error'
                ? 'bg-red-500/15 border-red-500/35 text-red-200'
                : 'bg-amber-500/15 border-amber-500/35 text-amber-100'
            }`}
          >
            <div className="flex items-center gap-3">
              <span className="w-2 h-2 rounded-full bg-current shrink-0" />
              <span>{statusMessage.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              className="!p-0 w-6 h-6 rounded-md !bg-transparent !border-0 !shadow-none flex items-center justify-center text-white/60 hover:text-white cursor-pointer shrink-0"
              aria-label="Fechar aviso"
            >
              <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        )}

        {/* 2. RESUMO SUPERIOR COMPACTO */}
        <section className="lype-glass-panel rounded-2xl px-6 py-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            {/* Servidor e endereço */}
            <div className="min-w-0 space-y-0.5">
              <p className="text-lg sm:text-xl font-bold text-white tracking-tight truncate">
                {systemInfo?.ServerName || 'Servidor Jellyfin'}
              </p>
              <p className="text-xs text-white/50">Servidor</p>
              <p className="text-xs font-mono text-white/75 break-all select-text pt-0.5">
                {serverUrl}
              </p>
            </div>

            {/* Faixa compacta de contagens */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-6 sm:gap-8 lg:gap-10">
              <div>
                <p className="text-xl sm:text-2xl font-bold text-white tabular-nums tracking-tight">
                  {formatNumber(counts.MovieCount)}
                </p>
                <p className="text-xs text-white/55">Filmes</p>
              </div>
              <div>
                <p className="text-xl sm:text-2xl font-bold text-white tabular-nums tracking-tight">
                  {formatNumber(counts.SeriesCount)}
                </p>
                <p className="text-xs text-white/55">Séries</p>
              </div>
              <div>
                <p className="text-xl sm:text-2xl font-bold text-white tabular-nums tracking-tight">
                  {formatNumber(counts.EpisodeCount)}
                </p>
                <p className="text-xs text-white/55">Episódios</p>
              </div>
              <div>
                <p className="text-xl sm:text-2xl font-bold text-white tabular-nums tracking-tight">
                  {formatNumber(counts.BoxSetCount)}
                </p>
                <p className="text-xs text-white/55">Coleções</p>
              </div>
            </div>

            {/* Versões */}
            <div className="space-y-1 text-xs shrink-0">
              <div className="flex items-center justify-between lg:justify-end gap-4">
                <span className="text-white/50">Versão do servidor</span>
                <span className="font-semibold text-white/95 tabular-nums">
                  {systemInfo?.Version || '—'}
                </span>
              </div>
              <div className="flex items-center justify-between lg:justify-end gap-4">
                <span className="text-white/50">Versão web</span>
                <span className="font-semibold text-white/95 tabular-nums">
                  {systemInfo?.Version || '—'}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* 3. CONTEÚDO EM DUAS COLUNAS */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* COLUNA PRINCIPAL (Bibliotecas + Dispositivos ativos) */}
          <div className="xl:col-span-7 space-y-6">
            {/* BIBLIOTECAS */}
            <section className="lype-glass-panel rounded-2xl p-6 space-y-4">
              <div className="flex items-baseline justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-white">Bibliotecas</h2>
                  <p className="text-xs text-white/50">
                    {libraries.length}{' '}
                    {libraries.length === 1 ? 'configurada' : 'configuradas'}
                  </p>
                </div>
              </div>

              {libraries.length === 0 ? (
                <p className="text-xs sm:text-sm text-white/50 py-3">
                  Nenhuma biblioteca listada.
                </p>
              ) : (
                <div className="divide-y divide-white/[0.06]">
                  {libraries.map((lib) => {
                    const typeLabel =
                      lib.CollectionType === 'movies'
                        ? 'Filmes'
                        : lib.CollectionType === 'tvshows'
                        ? 'Séries'
                        : lib.CollectionType || 'Mídia';
                    const isLibScanning = scanningTarget === lib.Id;

                    return (
                      <div
                        key={lib.Id}
                        className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-4"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <LibraryTypeIcon collectionType={lib.CollectionType} />
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-white/95 truncate">
                              {lib.Name}
                            </p>
                            <p className="text-xs text-white/50 truncate">{typeLabel}</p>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={scanningTarget !== null}
                          onClick={async () => {
                            setScanningTarget(lib.Id);
                            try {
                              await refreshLibraryById(lib.Id);
                              showNotification(
                                'success',
                                `Atualizando biblioteca "${lib.Name}"...`
                              );
                              triggerPostScanRefresh();
                            } catch {
                              showNotification('error', `Erro ao atualizar "${lib.Name}".`);
                            } finally {
                              setTimeout(() => setScanningTarget(null), 1500);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg lype-glass-pill text-xs font-medium text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-45 shrink-0"
                        >
                          <svg
                            className={`w-3.5 h-3.5 shrink-0 ${isLibScanning ? 'animate-spin' : ''}`}
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2.1}
                              d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                            />
                          </svg>
                          <span>{isLibScanning ? 'Varrendo...' : 'Atualizar'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Atualizações rápidas (agrupadas na seção de bibliotecas) */}
              <div
                data-gamepad-row="control-panel-quick-scans"
                className="pt-3 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-3"
              >
                <span className="text-xs text-white/55">Atualizações rápidas</span>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-gamepad-autofocus="true"
                    onClick={handleRefreshBoth}
                    disabled={scanningTarget !== null}
                    title="Executar varredura completa em todas as bibliotecas"
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white text-black text-xs font-bold hover:bg-white/90 focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-50"
                  >
                    <svg
                      className={`w-3.5 h-3.5 shrink-0 ${scanningTarget === 'all' ? 'animate-spin' : ''}`}
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2.3}
                        d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                      />
                    </svg>
                    <span>
                      {scanningTarget === 'all' ? 'Atualizando...' : 'Todas as bibliotecas'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={handleRefreshMovies}
                    disabled={scanningTarget !== null}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg lype-glass-pill text-xs font-medium text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-50"
                  >
                    <svg
                      className={`w-3.5 h-3.5 shrink-0 ${scanningTarget === 'movies' ? 'animate-spin' : ''}`}
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2.1}
                        d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                      />
                    </svg>
                    <span>
                      {scanningTarget === 'movies' ? 'Varrendo filmes...' : 'Somente filmes'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={handleRefreshSeries}
                    disabled={scanningTarget !== null}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg lype-glass-pill text-xs font-medium text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-50"
                  >
                    <svg
                      className={`w-3.5 h-3.5 shrink-0 ${scanningTarget === 'series' ? 'animate-spin' : ''}`}
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2.1}
                        d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                      />
                    </svg>
                    <span>
                      {scanningTarget === 'series' ? 'Varrendo séries...' : 'Somente séries'}
                    </span>
                  </button>
                </div>
              </div>
            </section>

            {/* DISPOSITIVOS ATIVOS */}
            <section className="lype-glass-panel rounded-2xl p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-white">Dispositivos ativos</h2>
                <p className="text-xs text-white/50">
                  {sessions.length}{' '}
                  {sessions.length === 1 ? 'dispositivo' : 'dispositivos'}
                </p>
              </div>

              {sessions.length === 0 ? (
                <p className="text-xs sm:text-sm text-white/50 py-2">
                  Nenhum dispositivo ativo no momento.
                </p>
              ) : (
                <div className="divide-y divide-white/[0.06]">
                  {sessions.map((session) => (
                    <div
                      key={session.Id}
                      className="py-3 first:pt-1 last:pb-1 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <svg
                          className="w-4 h-4 shrink-0 text-white/70"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={1.9}
                            d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
                          />
                        </svg>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-white/95 truncate">
                            {session.DeviceName || 'Dispositivo'}
                          </p>
                          <p className="text-xs text-white/50 truncate">
                            {[
                              [session.Client, session.ApplicationVersion].filter(Boolean).join(' '),
                              session.UserName || 'Usuário',
                            ]
                              .filter(Boolean)
                              .join(' • ')}
                          </p>
                        </div>
                      </div>

                      <span className="text-xs text-white/65 truncate max-w-full sm:max-w-[220px]">
                        {session.NowPlayingItem
                          ? `Reproduzindo: ${session.NowPlayingItem.Name}`
                          : 'Online agora'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* COLUNA SECUNDÁRIA (Localizações) */}
          <div className="xl:col-span-5">
            <section className="lype-glass-panel rounded-2xl p-6 space-y-4">
              <h2 className="text-base font-semibold text-white">Localizações</h2>

              {serverPaths.length === 0 ? (
                <p className="text-xs sm:text-sm text-white/50">
                  {loading
                    ? 'Carregando caminhos do servidor...'
                    : 'Nenhuma localização retornada pelo servidor.'}
                </p>
              ) : (
                <dl className="divide-y divide-white/[0.06]">
                  {serverPaths.map((item) => (
                    <div
                      key={item.label}
                      className="py-3 first:pt-1 last:pb-1 grid grid-cols-1 sm:grid-cols-12 gap-1.5 sm:gap-4 items-baseline"
                    >
                      <dt className="sm:col-span-4 text-xs font-medium text-white/80">
                        {item.label}
                      </dt>
                      <dd className="sm:col-span-8 text-xs font-mono text-white/60 break-all select-text leading-relaxed">
                        {item.path}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>
          </div>
        </div>

        {/* OPERAÇÕES DO SERVIDOR */}
        <section
          data-gamepad-row="control-panel-power"
          className="lype-glass-panel rounded-2xl px-6 py-4 flex flex-wrap items-center justify-between gap-4"
        >
          <div>
            <h2 className="text-sm sm:text-base font-semibold text-white">
              Operações do servidor
            </h2>
            <p className="text-xs text-white/50">
              Estas ações podem interromper as sessões ativas.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setConfirmModal('restart')}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg lype-glass-pill text-xs font-semibold text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none"
            >
              <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2.2}
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
              <span>Reiniciar servidor</span>
            </button>

            <button
              type="button"
              onClick={() => setConfirmModal('shutdown')}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg lype-glass-pill text-xs font-semibold text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none"
            >
              <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2.2}
                  d="M13 3v7m4.95-4.95a7 7 0 11-9.9 0"
                />
              </svg>
              <span>Desligar servidor</span>
            </button>
          </div>
        </section>
      </div>

      {/* Modal de Confirmação para Reiniciar ou Desligar o Servidor */}
      {confirmModal && (
        <div
          data-gamepad-scope="confirm-modal"
          onClick={() => !powerLoading && setConfirmModal(null)}
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md lype-glass-modal !bg-[linear-gradient(180deg,rgba(18,18,24,0.68)_0%,rgba(8,8,12,0.78)_100%)] !backdrop-blur-2xl !border-white/[0.12] !shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12),0_24px_64px_rgba(0,0,0,0.85)] rounded-2xl p-6"
          >
            <h3 className="text-lg font-bold text-white mb-2">
              {confirmModal === 'restart'
                ? 'Reiniciar o servidor Jellyfin?'
                : 'Desligar o servidor Jellyfin?'}
            </h3>
            <p className="text-xs sm:text-sm text-white/70 mb-6 leading-relaxed">
              {confirmModal === 'restart'
                ? 'O servidor será reiniciado imediatamente e ficará indisponível por alguns instantes durante a reinicialização.'
                : 'O servidor Jellyfin será encerrado. Para assistir novamente, será necessário iniciá-lo na máquina do servidor.'}
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                data-gamepad-autofocus="true"
                onClick={() => setConfirmModal(null)}
                disabled={powerLoading}
                className="px-4 py-2 rounded-lg lype-glass-pill text-xs sm:text-sm font-semibold text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-colors cursor-pointer outline-none"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmPowerAction}
                disabled={powerLoading}
                className="px-4 py-2 rounded-lg bg-[#c62828] hover:bg-[#b71c1c] text-xs sm:text-sm font-bold text-white focus:ring-2 focus:ring-white transition-colors cursor-pointer disabled:opacity-50 outline-none"
              >
                {powerLoading
                  ? 'Enviando...'
                  : confirmModal === 'restart'
                  ? 'Sim, reiniciar'
                  : 'Sim, desligar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
