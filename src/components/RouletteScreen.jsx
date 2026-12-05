// src/components/RouletteScreen.jsx
import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import {
  getServerUrl,
  getItemImageUrl,
  isImageLoaded,
  markImageLoaded,
} from '../api/jellyfin';
import {
  MAX_ROULETTE_RING_ITEMS,
  normalizeMediaType,
  filterEligibleItems,
  extractAvailableGenres,
  pickUniformWinner,
  buildRouletteRing,
  prepareSpinRing,
  computeSpinTargetAngle,
  easeRoulette,
  computeCylinderCardPose,
  fetchEligibleCatalog,
} from '../api/roulette';
import { getCachedCatalogItems, setCachedCatalogItems } from './CatalogView';
import { clearGamepadFocus } from '../hooks/useGamepadNavigation';

const SPIN_DURATION_MS = 3500;
const SPIN_FULL_TURNS = 2;
const REDUCED_MOTION_REVEAL_MS = 220;

const rouletteSessionState = {
  userId: null,
  serverUrl: null,
  mediaType: 'Movie',
  selectedGenre: '',
  ringItems: [],
  rotationDeg: 0,
  winner: null,
  phase: 'idle', // 'idle' | 'spinning' | 'revealed'
};

export function resetRouletteSession() {
  rouletteSessionState.userId = null;
  rouletteSessionState.serverUrl = null;
  rouletteSessionState.mediaType = 'Movie';
  rouletteSessionState.selectedGenre = '';
  rouletteSessionState.ringItems = [];
  rouletteSessionState.rotationDeg = 0;
  rouletteSessionState.winner = null;
  rouletteSessionState.phase = 'idle';
}

function getSyncedRouletteSession(userId, serverUrl) {
  if (
    (rouletteSessionState.userId && userId && rouletteSessionState.userId !== userId) ||
    (rouletteSessionState.serverUrl && serverUrl && rouletteSessionState.serverUrl !== serverUrl)
  ) {
    resetRouletteSession();
  }
  if (userId) rouletteSessionState.userId = userId;
  if (serverUrl) rouletteSessionState.serverUrl = serverUrl;
  return rouletteSessionState;
}

function SpinIcon({ spinning = false, className = 'w-5 h-5 shrink-0' }) {
  return (
    <svg
      className={`${className} ${spinning ? 'animate-spin' : ''}`}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2.2}
        d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
      />
    </svg>
  );
}

function PosterPlaceholder({ title }) {
  return (
    <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center bg-gradient-to-b from-neutral-800/90 via-neutral-900 to-black border border-white/10 rounded-[12px]">
      <svg
        className="w-8 h-8 text-white/30 mb-2 shrink-0"
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.5}
          d="M7 4v16M17 4v16M3 8h4m10 0h4M3 12h18M3 16h4m10 0h4M4 20h16a1 1 0 001-1V5a1 1 0 00-1-1H4a1 1 0 00-1 1v14a1 1 0 001 1z"
        />
      </svg>
      <span className="text-xs font-semibold text-white/75 line-clamp-3 leading-snug">
        {title || 'Sem capa'}
      </span>
    </div>
  );
}

export default function RouletteScreen({ onBack, onItemClick }) {
  const userId = localStorage.getItem('jellyfin_user_id');
  const serverUrl = getServerUrl();
  const initialSession = getSyncedRouletteSession(userId, serverUrl);

  const [mediaType, setMediaType] = useState(() => normalizeMediaType(initialSession.mediaType));
  const [selectedGenre, setSelectedGenre] = useState(() => initialSession.selectedGenre || '');
  const [catalogByType, setCatalogByType] = useState(() => ({
    Movie: getCachedCatalogItems('Movie', userId, serverUrl),
    Series: getCachedCatalogItems('Series', userId, serverUrl),
  }));
  const [catalogStatus, setCatalogStatus] = useState(() =>
    getCachedCatalogItems(normalizeMediaType(initialSession.mediaType), userId, serverUrl)
      ? 'ready'
      : 'loading'
  );
  const [catalogError, setCatalogError] = useState('');
  const [retryCounter, setRetryCounter] = useState(0);

  const [ringItems, setRingItems] = useState(() =>
    Array.isArray(initialSession.ringItems) ? initialSession.ringItems : []
  );
  const [winner, setWinner] = useState(() => initialSession.winner || null);
  const [phase, setPhase] = useState(() =>
    initialSession.phase === 'revealed' && initialSession.winner ? 'revealed' : 'idle'
  );
  const [imageFailStage, setImageFailStage] = useState({});
  const [stageWidth, setStageWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  );

  const rotationDegRef = useRef(
    typeof initialSession.rotationDeg === 'number' ? initialSession.rotationDeg : 0
  );
  const cardRefs = useRef(new Map());
  const stageRef = useRef(null);
  const rafIdRef = useRef(null);
  const timeoutRef = useRef(null);
  const spinTokenRef = useRef(0);
  const isSpinningRef = useRef(false);

  const cardWidth = stageWidth < 640 ? 136 : stageWidth < 1024 ? 164 : 185;

  const currentTypeItems = catalogByType[mediaType];

  const availableGenres = useMemo(
    () => extractAvailableGenres(currentTypeItems || [], mediaType),
    [currentTypeItems, mediaType]
  );

  const eligibleItems = useMemo(
    () => filterEligibleItems(currentTypeItems || [], mediaType, selectedGenre),
    [currentTypeItems, mediaType, selectedGenre]
  );

  const cancelOngoingAnimation = useCallback(() => {
    spinTokenRef.current += 1;
    isSpinningRef.current = false;
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (timeoutRef.current !== null) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const applyCylinderPoses = useCallback(
    (angleDeg, itemsToRender = ringItems) => {
      const totalSlots = itemsToRender.length;
      if (totalSlots === 0) return;

      for (let i = 0; i < totalSlots; i++) {
        const item = itemsToRender[i];
        const el = item ? cardRefs.current.get(item.Id) : null;
        if (!el) continue;

        const pose = computeCylinderCardPose({
          index: i,
          totalSlots,
          rotationDeg: angleDeg,
          cardWidth,
        });

        el.style.transform = `translate3d(calc(-50% + ${pose.x.toFixed(2)}px), calc(-50% + ${pose.y.toFixed(2)}px), ${pose.z.toFixed(2)}px) rotateY(${pose.rotY.toFixed(2)}deg) scale(${pose.scale.toFixed(4)})`;
        el.style.opacity = pose.opacity.toFixed(3);
        el.style.zIndex = String(pose.zIndex);
        el.style.filter =
          pose.blur > 0.05
            ? `brightness(${pose.brightness.toFixed(3)}) blur(${pose.blur}px)`
            : `brightness(${pose.brightness.toFixed(3)})`;
      }
    },
    [ringItems, cardWidth]
  );

  // Mantém dimensões responsivas do cilindro ao redimensionar a janela
  useEffect(() => {
    const updateWidth = () => {
      const measured = stageRef.current?.clientWidth || window.innerWidth;
      setStageWidth(measured);
    };
    updateWidth();
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  // Carrega ou reutiliza catálogo completo do tipo de mídia selecionado
  useEffect(() => {
    if (!userId || !serverUrl) {
      setCatalogStatus('error');
      setCatalogError('Sessão ou servidor não configurado.');
      return;
    }

    const cached = getCachedCatalogItems(mediaType, userId, serverUrl);
    if (cached) {
      setCatalogByType((prev) => (prev[mediaType] === cached ? prev : { ...prev, [mediaType]: cached }));
      setCatalogStatus('ready');
      setCatalogError('');
      return;
    }

    const controller = new AbortController();
    let active = true;
    setCatalogStatus('loading');
    setCatalogError('');

    fetchEligibleCatalog({
      userId,
      itemType: mediaType,
      signal: controller.signal,
    })
      .then((items) => {
        if (!active) return;
        setCachedCatalogItems(mediaType, userId, serverUrl, items);
        setCatalogByType((prev) => ({ ...prev, [mediaType]: items }));
        setCatalogStatus('ready');
      })
      .catch((err) => {
        if (!active || err?.name === 'AbortError') return;
        console.error('Erro ao consultar catálogo para a Roleta:', err);
        setCatalogStatus('error');
        setCatalogError('Não foi possível carregar o catálogo no Jellyfin.');
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [mediaType, userId, serverUrl, retryCounter]);

  // Se o gênero salvo não existir mais no tipo atual, limpa para "Todos os gêneros"
  useEffect(() => {
    if (catalogStatus !== 'ready') return;
    if (selectedGenre && !availableGenres.includes(selectedGenre)) {
      setSelectedGenre('');
      rouletteSessionState.selectedGenre = '';
    }
  }, [catalogStatus, selectedGenre, availableGenres]);

  // Monta o anel inicial quando não há resultado ativo ou quando a lista elegível muda
  useEffect(() => {
    if (catalogStatus !== 'ready' || isSpinningRef.current) return;

    if (eligibleItems.length === 0) {
      setRingItems([]);
      setWinner(null);
      setPhase('idle');
      rotationDegRef.current = 0;
      rouletteSessionState.ringItems = [];
      rouletteSessionState.winner = null;
      rouletteSessionState.phase = 'idle';
      rouletteSessionState.rotationDeg = 0;
      return;
    }

    const winnerStillEligible =
      phase === 'revealed' &&
      winner &&
      eligibleItems.some((item) => item.Id === winner.Id);

    if (winnerStillEligible && ringItems.length > 0) {
      return;
    }

    const { ringItems: initialRing } = buildRouletteRing(
      eligibleItems,
      null,
      MAX_ROULETTE_RING_ITEMS
    );
    rotationDegRef.current = 0;
    setRingItems(initialRing);
    setWinner(null);
    setPhase('idle');
    setImageFailStage({});

    rouletteSessionState.ringItems = initialRing;
    rouletteSessionState.winner = null;
    rouletteSessionState.phase = 'idle';
    rouletteSessionState.rotationDeg = 0;
  }, [catalogStatus, eligibleItems, phase, winner, ringItems.length]);

  // Aplica poses 3D de forma síncrona após atualizar os cards do anel ou o tamanho da tela
  useLayoutEffect(() => {
    if (isSpinningRef.current) return;
    applyCylinderPoses(rotationDegRef.current, ringItems);
  }, [applyCylinderPoses, ringItems, phase, stageWidth]);

  // Limpa foco fantasma e animações pendentes ao desmontar
  useEffect(() => {
    clearGamepadFocus();
    return () => {
      cancelOngoingAnimation();
    };
  }, [cancelOngoingAnimation]);

  // Tecla Escape volta para a tela anterior (cancelando giro se houver)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelOngoingAnimation();
        onBack?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onBack, cancelOngoingAnimation]);

  const handleMediaTypeChange = (nextType) => {
    const normalized = normalizeMediaType(nextType);
    if (normalized === mediaType || isSpinningRef.current) return;
    cancelOngoingAnimation();
    setMediaType(normalized);
    setSelectedGenre('');
    setWinner(null);
    setPhase('idle');
    setRingItems([]);
    rotationDegRef.current = 0;

    rouletteSessionState.mediaType = normalized;
    rouletteSessionState.selectedGenre = '';
    rouletteSessionState.winner = null;
    rouletteSessionState.phase = 'idle';
    rouletteSessionState.ringItems = [];
    rouletteSessionState.rotationDeg = 0;
  };

  const handleGenreChange = (nextGenre) => {
    if (nextGenre === selectedGenre || isSpinningRef.current) return;
    cancelOngoingAnimation();
    setSelectedGenre(nextGenre);
    setWinner(null);
    setPhase('idle');
    setRingItems([]);
    rotationDegRef.current = 0;

    rouletteSessionState.selectedGenre = nextGenre;
    rouletteSessionState.winner = null;
    rouletteSessionState.phase = 'idle';
    rouletteSessionState.ringItems = [];
    rouletteSessionState.rotationDeg = 0;
  };

  const handleSpin = useCallback(() => {
    if (isSpinningRef.current || catalogStatus !== 'ready' || eligibleItems.length === 0) {
      return;
    }

    const pickedWinner = pickUniformWinner(eligibleItems);
    if (!pickedWinner) return;

    const { ringItems: nextRing, winnerIndex } = prepareSpinRing(
      ringItems,
      eligibleItems,
      pickedWinner,
      rotationDegRef.current,
      MAX_ROULETTE_RING_ITEMS
    );
    if (nextRing.length === 0 || winnerIndex < 0) return;

    cancelOngoingAnimation();
    const currentSpinToken = spinTokenRef.current;
    isSpinningRef.current = true;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

    if (nextRing !== ringItems) {
      setRingItems(nextRing);
    }
    setWinner(pickedWinner);
    setPhase('spinning');
    clearGamepadFocus();

    const finishSpin = (finalAngle) => {
      if (spinTokenRef.current !== currentSpinToken) return;
      rotationDegRef.current = finalAngle;
      applyCylinderPoses(finalAngle, nextRing);
      isSpinningRef.current = false;
      setPhase('revealed');

      rouletteSessionState.mediaType = mediaType;
      rouletteSessionState.selectedGenre = selectedGenre;
      rouletteSessionState.ringItems = nextRing;
      rouletteSessionState.rotationDeg = finalAngle;
      rouletteSessionState.winner = pickedWinner;
      rouletteSessionState.phase = 'revealed';
    };

    if (prefersReducedMotion || nextRing.length === 1) {
      const alignedAngle = computeSpinTargetAngle({
        currentAngle: rotationDegRef.current,
        winnerIndex,
        totalSlots: nextRing.length,
        fullTurns: 0,
      });
      rotationDegRef.current = alignedAngle;
      requestAnimationFrame(() => {
        if (spinTokenRef.current !== currentSpinToken) return;
        applyCylinderPoses(alignedAngle, nextRing);
      });
      timeoutRef.current = setTimeout(() => {
        timeoutRef.current = null;
        finishSpin(alignedAngle);
      }, REDUCED_MOTION_REVEAL_MS);
      return;
    }

    const startAngle = rotationDegRef.current;
    const targetAngle = computeSpinTargetAngle({
      currentAngle: startAngle,
      winnerIndex,
      totalSlots: nextRing.length,
      fullTurns: SPIN_FULL_TURNS,
    });
    const angleDelta = targetAngle - startAngle;
    const startTime = performance.now();

    const step = () => {
      if (spinTokenRef.current !== currentSpinToken) return;
      const elapsed = Math.max(0, performance.now() - startTime);
      const t = Math.min(1, elapsed / SPIN_DURATION_MS);
      const eased = easeRoulette(t);
      const currentAngle = startAngle + angleDelta * eased;

      rotationDegRef.current = currentAngle;
      applyCylinderPoses(currentAngle, nextRing);

      if (t < 1) {
        rafIdRef.current = requestAnimationFrame(step);
      } else {
        rafIdRef.current = null;
        finishSpin(targetAngle);
      }
    };

    rafIdRef.current = requestAnimationFrame(step);
  }, [
    catalogStatus,
    eligibleItems,
    ringItems,
    cancelOngoingAnimation,
    applyCylinderPoses,
    mediaType,
    selectedGenre,
  ]);

  const handleOpenWinnerDetails = useCallback(() => {
    if (!winner || phase !== 'revealed' || isSpinningRef.current) return;
    rouletteSessionState.mediaType = mediaType;
    rouletteSessionState.selectedGenre = selectedGenre;
    rouletteSessionState.ringItems = ringItems;
    rouletteSessionState.rotationDeg = rotationDegRef.current;
    rouletteSessionState.winner = winner;
    rouletteSessionState.phase = 'revealed';
    onItemClick?.(winner);
  }, [winner, phase, mediaType, selectedGenre, ringItems, onItemClick]);

  const isSpinning = phase === 'spinning';
  const isEmpty = catalogStatus === 'ready' && eligibleItems.length === 0;
  const canSpin = catalogStatus === 'ready' && eligibleItems.length > 0 && !isSpinning;

  const emptyMessage = useMemo(() => {
    if (!isEmpty) return '';
    if (selectedGenre) {
      return `Nenhum título encontrado em "${selectedGenre}".`;
    }
    return mediaType === 'Series'
      ? 'Nenhuma série disponível no catálogo.'
      : 'Nenhum filme disponível no catálogo.';
  }, [isEmpty, selectedGenre, mediaType]);

  const winnerMetaLine = useMemo(() => {
    if (!winner) return '';
    const parts = [];
    if (winner.ProductionYear) parts.push(String(winner.ProductionYear));
    parts.push(winner.Type === 'Series' ? 'Série' : 'Filme');
    if (Array.isArray(winner.Genres) && winner.Genres.length > 0) {
      parts.push(winner.Genres.slice(0, 2).join(' • '));
    }
    return parts.join('  ·  ');
  }, [winner]);

  return (
    <div
      data-gamepad-scope="roulette-screen"
      className="min-h-screen w-full bg-[#040406] bg-[radial-gradient(ellipse_at_center,rgba(255,255,255,0.065)_0%,rgba(7,7,11,0.92)_56%,#000000_100%)] text-white flex flex-col justify-between px-6 sm:px-14 py-6 sm:py-8 select-none overflow-hidden"
    >
      {/* CABEÇALHO E FILTROS */}
      <div className="w-full max-w-6xl mx-auto flex flex-col items-center gap-5">
        <div
          data-gamepad-row="roulette-header"
          className="w-full grid grid-cols-3 items-center gap-4"
        >
          <div className="flex items-center justify-start">
            <button
              type="button"
              data-gamepad-back="true"
              onClick={() => {
                cancelOngoingAnimation();
                onBack?.();
              }}
              title="Voltar (ESC)"
              className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-full !bg-transparent !border !border-transparent !shadow-none text-white/85 hover:text-white hover:!bg-white/10 focus-visible:ring-2 focus-visible:ring-white transition-all cursor-pointer outline-none"
            >
              <svg
                className="w-5 h-5 shrink-0"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2.2}
                  d="M10 19l-7-7m0 0l7-7m-7 7h18"
                />
              </svg>
              <span className="text-lg sm:text-xl font-extrabold tracking-tight">
                LypeFlix
              </span>
            </button>
          </div>

          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white text-center">
            Roleta
          </h1>

          <div className="flex items-center justify-end">
            {catalogStatus === 'ready' && (
              <span className="text-xs font-medium text-white/45 tracking-wide hidden sm:inline">
                {eligibleItems.length}{' '}
                {eligibleItems.length === 1 ? 'título elegível' : 'títulos elegíveis'}
              </span>
            )}
          </div>
        </div>

        {/* CONTROLES DE TIPO E GÊNERO */}
        <div
          data-gamepad-row="roulette-filters"
          className="flex flex-wrap items-center justify-center gap-5 sm:gap-7"
        >
          <div className="flex items-center gap-2.5">
            <span className="text-xs sm:text-sm font-medium text-white/55">Tipo</span>
            <div className="lype-glass-pill rounded-full p-1 flex items-center gap-1">
              <button
                type="button"
                disabled={isSpinning}
                onClick={() => handleMediaTypeChange('Movie')}
                className={`px-4 py-1.5 rounded-full text-xs sm:text-sm font-semibold transition-all duration-200 outline-none focus-visible:ring-2 focus-visible:ring-white cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                  mediaType === 'Movie'
                    ? '!bg-white !text-black shadow-md'
                    : '!bg-transparent !border-transparent !shadow-none text-white/75 hover:text-white hover:!bg-white/[0.06]'
                }`}
              >
                Filmes
              </button>
              <button
                type="button"
                disabled={isSpinning}
                onClick={() => handleMediaTypeChange('Series')}
                className={`px-4 py-1.5 rounded-full text-xs sm:text-sm font-semibold transition-all duration-200 outline-none focus-visible:ring-2 focus-visible:ring-white cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                  mediaType === 'Series'
                    ? '!bg-white !text-black shadow-md'
                    : '!bg-transparent !border-transparent !shadow-none text-white/75 hover:text-white hover:!bg-white/[0.06]'
                }`}
              >
                Séries
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <label
              htmlFor="roulette-genre-select"
              className="text-xs sm:text-sm font-medium text-white/55"
            >
              Gênero
            </label>
            <div className="relative">
              <select
                id="roulette-genre-select"
                value={selectedGenre}
                disabled={isSpinning || catalogStatus === 'loading' || availableGenres.length === 0}
                onChange={(e) => handleGenreChange(e.target.value)}
                className="appearance-none lype-glass-pill text-white/90 px-4 py-2 pr-9 rounded-full font-medium text-xs sm:text-sm focus-visible:ring-2 focus-visible:ring-white transition-all duration-200 cursor-pointer outline-none disabled:opacity-50 disabled:cursor-not-allowed min-w-[175px]"
              >
                <option value="" className="bg-neutral-900 text-white">
                  Todos os gêneros
                </option>
                {availableGenres.map((genre) => (
                  <option key={genre} value={genre} className="bg-neutral-900 text-white">
                    {genre}
                  </option>
                ))}
              </select>
              <div className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-white/60">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2.2}
                    d="M19 9l-7 7-7-7"
                  />
                </svg>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* PALCO CENTRAL DO CILINDRO 3D */}
      <div
        ref={stageRef}
        className="relative flex-1 flex items-center justify-center w-full max-w-6xl mx-auto my-2 min-h-[320px] sm:min-h-[390px]"
      >
        {catalogStatus === 'loading' ? (
          <div className="flex flex-col items-center justify-center gap-3 text-center py-12">
            <div className="w-10 h-10 border-2 border-white/20 border-t-white rounded-full animate-spin" />
            <p className="text-sm font-medium text-white/65">Carregando catálogo...</p>
          </div>
        ) : catalogStatus === 'error' ? (
          <div className="lype-glass-panel rounded-2xl px-8 py-7 max-w-md text-center space-y-4">
            <p className="text-sm sm:text-base font-medium text-white/85">
              {catalogError || 'Erro ao consultar o catálogo.'}
            </p>
            <button
              type="button"
              onClick={() => setRetryCounter((c) => c + 1)}
              className="px-6 py-2.5 rounded-full !bg-white !text-black hover:!bg-neutral-200 font-bold text-sm focus-visible:ring-2 focus-visible:ring-white transition-all cursor-pointer outline-none"
            >
              Tentar novamente
            </button>
          </div>
        ) : isEmpty ? (
          <div className="lype-glass-panel rounded-2xl px-8 py-7 max-w-md text-center space-y-3">
            <p className="text-base font-semibold text-white/85">{emptyMessage}</p>
            {selectedGenre && (
              <button
                type="button"
                onClick={() => handleGenreChange('')}
                className="px-5 py-2 rounded-full lype-glass-pill text-xs font-semibold text-white/85 hover:text-white focus-visible:ring-2 focus-visible:ring-white transition-all cursor-pointer outline-none"
              >
                Mostrar todos os gêneros
              </button>
            )}
          </div>
        ) : (
          <div
            data-gamepad-row="roulette-stage"
            className="relative w-full h-[330px] sm:h-[400px]"
            style={{
              perspective: '1250px',
              perspectiveOrigin: '50% 48%',
            }}
          >
            {ringItems.map((item) => {
              const isWinnerCard = phase === 'revealed' && winner?.Id === item.Id;
              const hasPrimaryTag = Boolean(item.ImageTags?.Primary);
              const hasBackdropTag =
                Array.isArray(item.BackdropImageTags) && item.BackdropImageTags.length > 0;
              const failStage = imageFailStage[item.Id] || (hasPrimaryTag ? 0 : 1);

              const primaryUrl = getItemImageUrl(item, { type: 'Primary', preset: 'poster' });
              const fallbackUrl = hasBackdropTag
                ? getItemImageUrl(item, { type: 'Backdrop', preset: 'poster' })
                : '';

              const activeSrc =
                failStage === 0 ? primaryUrl : failStage === 1 && fallbackUrl ? fallbackUrl : '';
              const alreadyLoaded = Boolean(activeSrc && isImageLoaded(activeSrc));

              return (
                <button
                  key={item.Id}
                  ref={(el) => {
                    if (el) {
                      cardRefs.current.set(item.Id, el);
                    } else {
                      cardRefs.current.delete(item.Id);
                    }
                  }}
                  type="button"
                  tabIndex={isWinnerCard ? 0 : -1}
                  disabled={!isWinnerCard}
                  data-gamepad-ignore={isWinnerCard ? undefined : 'true'}
                  onClick={isWinnerCard ? handleOpenWinnerDetails : undefined}
                  aria-label={isWinnerCard ? `Abrir detalhes de ${item.Name}` : item.Name}
                  style={{
                    width: `${cardWidth}px`,
                    transformStyle: 'preserve-3d',
                    backfaceVisibility: 'hidden',
                  }}
                  className={`absolute left-1/2 top-1/2 aspect-[2/3] !p-0 rounded-xl overflow-hidden bg-neutral-900 outline-none focus-visible:ring-2 focus-visible:ring-white will-change-transform transition-[box-shadow,border-color] duration-300 ${
                    isWinnerCard
                      ? 'cursor-pointer pointer-events-auto border-2 border-white shadow-[0_0_48px_rgba(255,255,255,0.22),0_20px_50px_rgba(0,0,0,0.95)]'
                      : 'cursor-default pointer-events-none border border-white/15 shadow-[0_18px_40px_rgba(0,0,0,0.85)]'
                  }`}
                >
                  {activeSrc ? (
                    <img
                      src={activeSrc}
                      alt={item.Name}
                      loading="eager"
                      decoding={alreadyLoaded ? 'sync' : 'async'}
                      onLoad={() => markImageLoaded(activeSrc)}
                      onError={() => {
                        setImageFailStage((prev) => ({
                          ...prev,
                          [item.Id]: failStage === 0 && fallbackUrl ? 1 : 2,
                        }));
                      }}
                      draggable={false}
                      className="w-full h-full object-cover rounded-[10px]"
                    />
                  ) : (
                    <PosterPlaceholder title={item.Name} />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* RODAPÉ: DESTAQUE DO VENCEDOR E BOTÕES DE AÇÃO */}
      <div className="w-full max-w-4xl mx-auto flex flex-col items-center gap-4 pb-2 min-h-[104px] justify-end">
        {phase === 'revealed' && winner ? (
          <>
            <div className="text-center space-y-1 animate-in fade-in duration-300 px-4">
              <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white line-clamp-1">
                {winner.Name}
              </h2>
              {winnerMetaLine && (
                <p className="text-xs sm:text-sm font-medium text-white/55">
                  {winnerMetaLine}
                </p>
              )}
            </div>

            <div
              data-gamepad-row="roulette-actions"
              className="flex flex-wrap items-center justify-center gap-3.5"
            >
              <button
                type="button"
                data-gamepad-autofocus="true"
                onClick={handleOpenWinnerDetails}
                className="inline-flex items-center gap-2 px-7 py-3 rounded-full !bg-white !text-black hover:!bg-neutral-200 font-bold text-sm sm:text-base shadow-[0_8px_28px_rgba(255,255,255,0.16)] focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black transition-all cursor-pointer outline-none"
              >
                <span>Ver detalhes</span>
                <svg
                  className="w-4 h-4 shrink-0"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2.4}
                    d="M9 5l7 7-7 7"
                  />
                </svg>
              </button>

              <button
                type="button"
                disabled={!canSpin}
                onClick={handleSpin}
                className="inline-flex items-center gap-2.5 px-6 py-3 rounded-full lype-glass-pill text-white/95 hover:text-white font-semibold text-sm sm:text-base focus-visible:ring-2 focus-visible:ring-white transition-all cursor-pointer outline-none disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <SpinIcon className="w-4 h-4 shrink-0" />
                <span>Girar novamente</span>
              </button>
            </div>
          </>
        ) : (
          <div data-gamepad-row="roulette-actions" className="flex items-center justify-center">
            <button
              type="button"
              data-gamepad-autofocus="true"
              disabled={!canSpin}
              onClick={handleSpin}
              className="inline-flex items-center justify-center gap-3 px-9 py-3.5 rounded-full !bg-white !text-black hover:!bg-neutral-200 font-bold text-base sm:text-lg shadow-[0_10px_34px_rgba(255,255,255,0.18)] focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black transition-all cursor-pointer outline-none disabled:opacity-35 disabled:cursor-not-allowed"
            >
              <SpinIcon spinning={isSpinning} className="w-5 h-5 shrink-0" />
              <span>{isSpinning ? 'Girando...' : 'Girar roleta'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
