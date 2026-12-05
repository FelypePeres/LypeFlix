// src/components/MovieNightRow.jsx
import { useState, useEffect, useRef, useCallback } from 'react';
import {
  getItemImageUrl,
  isImageLoaded,
  markImageLoaded,
} from '../api/jellyfin';
import { hasBackdropArtwork } from '../api/itemPreparation';
import useItemPreparation from '../hooks/useItemPreparation';

const AUTO_ADVANCE_INTERVAL_MS = 7000;

export function formatMovieNightMeta(item) {
  if (!item) return '';
  const parts = [];

  if (item.ProductionYear) {
    parts.push(String(item.ProductionYear));
  }

  if (Array.isArray(item.Genres) && item.Genres.length > 0) {
    const firstGenre = typeof item.Genres[0] === 'string' ? item.Genres[0].trim() : '';
    if (firstGenre) {
      parts.push(firstGenre);
    }
  }

  const ticks = Number(item.RunTimeTicks);
  if (Number.isFinite(ticks) && ticks > 0) {
    const totalMinutes = Math.round(ticks / 600000000);
    if (totalMinutes > 0) {
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;
      if (hours > 0 && minutes > 0) {
        parts.push(`${hours}h ${minutes}min`);
      } else if (hours > 0) {
        parts.push(`${hours}h`);
      } else {
        parts.push(`${minutes}min`);
      }
    }
  }

  return parts.join(' • ');
}

export default function MovieNightRow({
  title = 'Noite de cinema',
  items,
  activeIndex = 0,
  onIndexChange,
  onItemClick,
}) {
  const [currentIndex, setCurrentIndex] = useState(() =>
    Array.isArray(items) && items.length > 0
      ? Math.max(0, Math.min(activeIndex, items.length - 1))
      : 0
  );
  const [failedBackdrops, setFailedBackdrops] = useState(() => new Set());
  const [failedLogos, setFailedLogos] = useState(() => new Set());
  const [visibleBackdrop, setVisibleBackdrop] = useState(null);
  const [incomingBackdrop, setIncomingBackdrop] = useState(null);
  const [isNearViewport, setIsNearViewport] = useState(false);
  const [isInViewport, setIsInViewport] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isFocusedInside, setIsFocusedInside] = useState(false);
  const [isPageVisible, setIsPageVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  );
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  );

  const rowRef = useRef(null);
  const prevItemsKeyRef = useRef('');
  const onIndexChangeRef = useRef(onIndexChange);
  const isPointerInteractionRef = useRef(false);
  const { isItemPreparing } = useItemPreparation(items);

  useEffect(() => {
    onIndexChangeRef.current = onIndexChange;
  }, [onIndexChange]);

  useEffect(() => {
    const currentKey = Array.isArray(items) ? items.map((i) => i.Id).join(',') : '';
    if (prevItemsKeyRef.current && prevItemsKeyRef.current !== currentKey) {
      setCurrentIndex(0);
      if (onIndexChangeRef.current) onIndexChangeRef.current(0);
    }
    prevItemsKeyRef.current = currentKey;
  }, [items]);

  useEffect(() => {
    if (!Array.isArray(items) || items.length === 0) return;
    const clamped = Math.max(0, Math.min(activeIndex, items.length - 1));
    setCurrentIndex((prev) => (prev !== clamped ? clamped : prev));
  }, [activeIndex, items]);

  // Observa proximidade para carregar imagem apenas quando perto da área visível
  useEffect(() => {
    const el = rowRef.current;
    if (!el || isNearViewport) return;

    if (typeof IntersectionObserver === 'undefined') {
      setIsNearViewport(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIsNearViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: '400px 0px' }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [isNearViewport]);

  const totalItems = Array.isArray(items) ? items.length : 0;
  const hasItems = totalItems > 0;
  const safeIndex = hasItems ? Math.max(0, Math.min(currentIndex, totalItems - 1)) : 0;
  const hasMultiple = totalItems > 1;

  // Observa visibilidade real da seção (IntersectionObserver + getBoundingClientRect em scroll/resize)
  useEffect(() => {
    const el = rowRef.current;
    if (!el || !hasItems) return;

    const checkRectVisibility = () => {
      if (typeof window === 'undefined' || typeof el.getBoundingClientRect !== 'function') {
        return true;
      }
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight || document.documentElement?.clientHeight || 0;
      if (rect.height <= 0 || vh <= 0) return false;
      const visibleHeight = Math.min(rect.bottom, vh) - Math.max(rect.top, 0);
      return visibleHeight >= Math.min(rect.height * 0.15, 80);
    };

    const syncVisibility = () => {
      setIsInViewport(checkRectVisibility());
    };

    syncVisibility();

    let observer = null;
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          const ioVisible = entries.some((entry) => entry.isIntersecting);
          setIsInViewport(ioVisible || checkRectVisibility());
        },
        { threshold: [0, 0.15, 0.5] }
      );
      observer.observe(el);
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('scroll', syncVisibility, { passive: true, capture: true });
      window.addEventListener('resize', syncVisibility, { passive: true });
    }

    return () => {
      if (observer) observer.disconnect();
      if (typeof window !== 'undefined') {
        window.removeEventListener('scroll', syncVisibility, { capture: true });
        window.removeEventListener('resize', syncVisibility);
      }
    };
  }, [hasItems]);

  // Pausa ao minimizar o app ou ocultar a janela
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibility = () => {
      setIsPageVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  // Respeita preferência de movimento reduzido do sistema
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handleChange = (e) => setPrefersReducedMotion(e.matches);
    setPrefersReducedMotion(mediaQuery.matches);
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
    mediaQuery.addListener(handleChange);
    return () => mediaQuery.removeListener(handleChange);
  }, []);

  const updateIndex = useCallback(
    (nextIdx) => {
      if (totalItems <= 0) return;
      const normalized = ((nextIdx % totalItems) + totalItems) % totalItems;
      setCurrentIndex(normalized);
      if (onIndexChangeRef.current) {
        onIndexChangeRef.current(normalized);
      }
    },
    [totalItems]
  );

  // Rotação automática apenas quando visível, ativa e sem hover/foco nos controles
  useEffect(() => {
    if (
      !hasMultiple ||
      !isInViewport ||
      !isPageVisible ||
      isHovered ||
      isFocusedInside
    ) {
      return;
    }

    const timerId = setInterval(() => {
      updateIndex(safeIndex + 1);
    }, AUTO_ADVANCE_INTERVAL_MS);

    return () => clearInterval(timerId);
  }, [
    hasMultiple,
    isInViewport,
    isPageVisible,
    isHovered,
    isFocusedInside,
    safeIndex,
    updateIndex,
  ]);

  if (!items || totalItems === 0) return null;

  const currentItem = items[safeIndex];

  const handleKeyDown = (e) => {
    if (!hasMultiple) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      updateIndex(safeIndex - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      updateIndex(safeIndex + 1);
    }
  };

  const hasBackdrop =
    hasBackdropArtwork(currentItem) && !failedBackdrops.has(currentItem.Id);
  const backdropUrl = hasBackdrop
    ? getItemImageUrl(currentItem, { type: 'Backdrop', preset: 'backdrop' })
    : '';
  const isBackdropLoaded = Boolean(backdropUrl && isImageLoaded(backdropUrl));

  const hasLogoTag = Boolean(currentItem.ImageTags?.Logo || currentItem.ParentLogoImageTag);
  const logoUrl =
    hasLogoTag && !failedLogos.has(currentItem.Id)
      ? getItemImageUrl(currentItem, { type: 'Logo', preset: 'logo' })
      : '';
  const isLogoLoaded = Boolean(logoUrl && isImageLoaded(logoUrl));

  const metaText = formatMovieNightMeta(currentItem);
  const isPreparing = isItemPreparing(currentItem);
  const fadeDurationMs = prefersReducedMotion ? 150 : 300;
  const fadeClass = prefersReducedMotion
    ? 'transition-opacity duration-150 ease-out'
    : 'transition-opacity duration-300 ease-out';

  // Gerencia crossfade mantendo a arte anterior visível até a próxima estar pronta
  useEffect(() => {
    if (!hasBackdrop || !backdropUrl) {
      setVisibleBackdrop(null);
      setIncomingBackdrop(null);
      return;
    }

    if (visibleBackdrop?.url === backdropUrl) {
      setIncomingBackdrop(null);
      return;
    }

    const alreadyCached = isImageLoaded(backdropUrl);
    if (!visibleBackdrop) {
      setVisibleBackdrop({ url: backdropUrl, itemId: currentItem.Id });
      setIncomingBackdrop(null);
      return;
    }

    setIncomingBackdrop({
      url: backdropUrl,
      itemId: currentItem.Id,
      ready: alreadyCached,
    });
  }, [hasBackdrop, backdropUrl, currentItem.Id, visibleBackdrop?.url]);

  useEffect(() => {
    if (!incomingBackdrop?.ready) return;
    const timer = setTimeout(() => {
      setVisibleBackdrop({ url: incomingBackdrop.url, itemId: incomingBackdrop.itemId });
      setIncomingBackdrop(null);
    }, fadeDurationMs + 20);
    return () => clearTimeout(timer);
  }, [incomingBackdrop, fadeDurationMs]);

  return (
    <section
      ref={rowRef}
      aria-label={title}
      onKeyDown={handleKeyDown}
      onPointerDownCapture={() => {
        isPointerInteractionRef.current = true;
        if (typeof window !== 'undefined') {
          window.setTimeout(() => {
            isPointerInteractionRef.current = false;
          }, 0);
        }
      }}
      onKeyDownCapture={() => {
        isPointerInteractionRef.current = false;
      }}
      onFocusCapture={() => {
        if (!isPointerInteractionRef.current) {
          setIsFocusedInside(true);
        }
      }}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          setIsFocusedInside(false);
        }
      }}
      className="mb-8 select-none"
    >
      <h2 className="text-xl font-bold text-white mb-4 tracking-wide">
        {title}
      </h2>

      <div className="relative w-full lg:h-[440px] xl:h-[480px] 2xl:h-[520px] rounded-[20px] overflow-hidden bg-[#050507] border border-white/[0.08] shadow-[0_20px_50px_rgba(0,0,0,0.85)] flex flex-col lg:block">
        {/* Área do backdrop (~60%+ exposta à direita em desktop) preservando proporção natural sem esticar */}
        <div className="relative w-full aspect-video lg:aspect-auto lg:w-[70%] lg:h-full lg:absolute lg:inset-y-0 lg:right-0 overflow-hidden bg-[#050507]">
          {visibleBackdrop || incomingBackdrop ? (
            <>
              {visibleBackdrop && (
                <img
                  key={`vis-${visibleBackdrop.url}`}
                  src={visibleBackdrop.url}
                  alt={currentItem.Name || 'Filme em destaque'}
                  loading={isNearViewport ? 'eager' : 'lazy'}
                  decoding={isImageLoaded(visibleBackdrop.url) ? 'sync' : 'async'}
                  onLoad={() => markImageLoaded(visibleBackdrop.url)}
                  className={`absolute inset-0 w-full h-full object-cover object-center ${
                    isPreparing ? 'blur-[6px]' : ''
                  }`}
                />
              )}
              {incomingBackdrop && (
                <img
                  key={`inc-${incomingBackdrop.url}`}
                  src={incomingBackdrop.url}
                  alt={currentItem.Name || 'Filme em destaque'}
                  loading={isNearViewport ? 'eager' : 'lazy'}
                  decoding={isImageLoaded(incomingBackdrop.url) ? 'sync' : 'async'}
                  onLoad={() => {
                    markImageLoaded(incomingBackdrop.url);
                    setIncomingBackdrop((prev) =>
                      prev && prev.url === incomingBackdrop.url ? { ...prev, ready: true } : prev
                    );
                  }}
                  onError={() => {
                    setFailedBackdrops((prev) => {
                      if (prev.has(incomingBackdrop.itemId)) return prev;
                      const next = new Set(prev);
                      next.add(incomingBackdrop.itemId);
                      return next;
                    });
                    setIncomingBackdrop(null);
                  }}
                  className={`absolute inset-0 w-full h-full object-cover object-center ${fadeClass} ${
                    incomingBackdrop.ready ? 'opacity-100' : 'opacity-0'
                  } ${isPreparing ? 'blur-[6px]' : ''}`}
                />
              )}
            </>
          ) : (
            <div
              data-panoramic-placeholder="true"
              className="w-full h-full bg-gradient-to-br from-neutral-900 via-neutral-950 to-[#050507]"
            />
          )}

          {/* Transição suave entre os ~40% escuros da esquerda e os ~60% de arte à direita */}
          <div className="hidden lg:block absolute inset-y-0 left-0 w-[34%] bg-gradient-to-r from-[#050507] via-[#050507]/75 to-transparent pointer-events-none" />
          <div className="hidden lg:block absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/55 via-black/20 to-transparent pointer-events-none" />
          <div className="lg:hidden absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#050507] via-[#050507]/70 to-transparent pointer-events-none" />
        </div>

        {/* Conteúdo à esquerda (~40%): logo ou título, metadados e CTA Ver detalhes */}
        <div className="relative z-10 flex flex-col justify-center p-6 sm:p-8 lg:p-10 xl:p-12 lg:w-[44%] lg:h-full gap-3.5 pb-12 lg:pb-12">
          {logoUrl ? (
            <img
              key={logoUrl}
              src={logoUrl}
              alt={currentItem.Name || 'Logo do filme'}
              loading={isLogoLoaded || isNearViewport ? 'eager' : 'lazy'}
              decoding={isLogoLoaded ? 'sync' : 'async'}
              onLoad={() => markImageLoaded(logoUrl)}
              onError={() => {
                setFailedLogos((prev) => {
                  if (prev.has(currentItem.Id)) return prev;
                  const next = new Set(prev);
                  next.add(currentItem.Id);
                  return next;
                });
              }}
              className="max-w-[260px] sm:max-w-[340px] max-h-[76px] sm:max-h-[100px] object-contain object-left drop-shadow-2xl"
            />
          ) : (
            <h3 className="text-2xl sm:text-3xl xl:text-4xl font-extrabold text-white tracking-tight leading-tight line-clamp-2 drop-shadow-2xl text-left">
              {currentItem.Name}
            </h3>
          )}

          {metaText && (
            <p className="text-xs sm:text-sm font-medium text-white/80 tracking-wide drop-shadow truncate">
              {metaText}
            </p>
          )}

          <div
            data-gamepad-row="movie-night"
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            className="flex items-center gap-3 mt-1"
          >
            <button
              type="button"
              onClick={() => onItemClick(currentItem)}
              className="px-6 py-2.5 bg-white text-black rounded-full font-bold text-sm sm:text-base hover:bg-neutral-200 transition-all duration-200 focus:scale-105 focus-visible:scale-105 focus:ring-2 focus:ring-white focus-visible:ring-2 focus-visible:ring-white active:scale-95 shadow-xl cursor-pointer outline-none"
            >
              Ver detalhes
            </button>
          </div>
        </div>

        {/* Bolinhas indicadoras centralizadas perto da base (estilo HeroBanner) */}
        {hasMultiple && (
          <div
            data-gamepad-row="movie-night-dots"
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            className="absolute bottom-3.5 left-1/2 -translate-x-1/2 flex items-center gap-1 z-20"
          >
            {items.map((item, index) => {
              const isActive = index === safeIndex;
              return (
                <button
                  key={item.Id || index}
                  type="button"
                  onClick={(e) => {
                    if (e.detail > 0) {
                      e.currentTarget.blur();
                      setIsFocusedInside(false);
                    }
                    updateIndex(index);
                  }}
                  aria-label={`Ir para filme ${index + 1}`}
                  aria-current={isActive ? 'true' : undefined}
                  className="p-2 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white rounded-full group"
                >
                  <div
                    className={`rounded-full ${
                      prefersReducedMotion ? 'transition-all duration-150' : 'transition-all duration-300'
                    } ${
                      isActive
                        ? 'h-[6px] w-[24px] bg-white shadow-[0_0_8px_rgba(255,255,255,0.9)]'
                        : 'h-[6px] w-[6px] bg-white/40 group-hover:bg-white/80'
                    }`}
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
