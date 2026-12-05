// src/components/HeroBanner.jsx
import { invoke } from '@tauri-apps/api/core';
import { useState, useEffect, useRef } from 'react';
import {
  getServerUrl,
  reportPlaybackStart,
  syncPlaybackProgress,
  getItemImageUrl,
  isImageLoaded,
  markImageLoaded,
} from '../api/jellyfin';

export default function HeroBanner({ items, onDetailsClick, onPlaybackFinished }) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [failedLogos, setFailedLogos] = useState(new Set());
  const [playbackError, setPlaybackError] = useState(null);
  const bannerRef = useRef(null);

  const SERVER_URL = getServerUrl();
  const token = localStorage.getItem('jellyfin_token');

  useEffect(() => {
    if (!items || items.length === 0) return;
    const interval = setInterval(() => {
      // Se o foco do controle/teclado estiver nos botões do HeroBanner, preserva o slide atual para não perder o foco
      if (bannerRef.current && bannerRef.current.contains(document.activeElement)) {
        return;
      }
      setCurrentIndex((prev) => (prev + 1) % items.length);
    }, 8000);
    return () => clearInterval(interval);
  }, [items, currentIndex]);

  useEffect(() => {
    if (!items || items.length === 0) return;
    setFailedLogos((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set(prev);
      for (const id of prev) {
        const item = items.find((i) => i.Id === id);
        if (item && (item.ImageTags?.Logo || item.ParentLogoImageTag)) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [items]);

  if (!items || items.length === 0) {
    return <div className="w-full h-[85vh] animate-pulse bg-[#050505] font-sans" />;
  }

  const handlePlay = async (item) => {
    const streamUrl = `${SERVER_URL}/Videos/${item.Id}/stream.mkv?Static=true`;
    const resumeTime = (item.UserData?.PlaybackPositionTicks || 0) / 10000000;
    const wasAlreadyPlayed = Boolean(item.UserData?.Played);

    try {
      setPlaybackError(null);
      window.__LYPEFLIX_MPV_ACTIVE__ = true;
      await reportPlaybackStart(item.Id, resumeTime);
      const stoppedAtSeconds = await invoke('play_in_mpv', {
        streamUrl,
        title: item.Name,
        audioId: 1,
        subtitleId: 0,
        startTime: resumeTime,
        toneMapping: 'bt.2390',
        authToken: token,
      });
      await syncPlaybackProgress({
        itemId: item.Id,
        seconds: stoppedAtSeconds,
        runtimeTicks: item.RunTimeTicks,
        wasAlreadyPlayed,
      });
      if (onPlaybackFinished) onPlaybackFinished();
    } catch (e) {
      console.error('Erro ao iniciar MPV:', e);
      setPlaybackError(typeof e === 'string' ? e : e?.message || 'Não foi possível iniciar o reprodutor MPV.');
    } finally {
      window.__LYPEFLIX_MPV_ACTIVE__ = false;
    }
  };

  const handleLogoError = (id) => {
    setFailedLogos((prev) => {
      const newSet = new Set(prev);
      newSet.add(id);
      return newSet;
    });
  };

  return (
    <div ref={bannerRef} className="relative w-full h-[85vh] shrink-0 bg-black font-sans">
      {items.map((item, index) => {
        const backdropUrl = getItemImageUrl(item, { type: 'Backdrop', preset: 'backdrop' });
        const hasLogoTag = Boolean(item.ImageTags?.Logo || item.ParentLogoImageTag);
        const logoUrl = hasLogoTag ? getItemImageUrl(item, { type: 'Logo', preset: 'logo' }) : '';
        const isActive = index === currentIndex;
        const rating = item.OfficialRating ? item.OfficialRating.replace('TV-', '') : null;
        const hasLogoError = failedLogos.has(item.Id);
        const isBackdropLoaded = isImageLoaded(backdropUrl);
        const isLogoLoaded = Boolean(logoUrl && isImageLoaded(logoUrl));

        return (
          <div
            key={item.Id}
            className={`absolute inset-0 w-full h-full transition-opacity duration-1000 ease-in-out ${
              isActive ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
            }`}
          >
            <img
              src={backdropUrl}
              alt={item.Name}
              loading={isActive || isBackdropLoaded ? 'eager' : 'lazy'}
              decoding={isBackdropLoaded ? 'sync' : 'async'}
              onLoad={() => markImageLoaded(backdropUrl)}
              className="w-full h-full object-cover object-top"
            />

            <div className="absolute inset-y-0 left-0 w-[50%] bg-gradient-to-r from-black via-black/65 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-black via-black/75 to-transparent" />

            {isActive && (
              <div className="absolute bottom-28 left-16 z-20 max-w-3xl flex flex-col items-start gap-4 animate-in slide-in-from-left-4 duration-700">
                {hasLogoTag && !hasLogoError ? (
                  <img
                    src={logoUrl}
                    alt={item.Name}
                    loading="eager"
                    decoding={isLogoLoaded ? 'sync' : 'async'}
                    onLoad={() => markImageLoaded(logoUrl)}
                    className="max-w-[450px] max-h-[140px] object-contain object-left mb-2 drop-shadow-2xl"
                    onError={() => handleLogoError(item.Id)}
                  />
                ) : (
                  <h1 className="text-6xl md:text-7xl font-extrabold text-white tracking-tighter drop-shadow-2xl uppercase text-left leading-tight max-w-[700px] mb-2">
                    {item.Name}
                  </h1>
                )}

                <div className="flex items-center gap-3 text-sm font-semibold text-white/90 drop-shadow-md tracking-wide uppercase">
                  <span>{item.Type === 'Series' ? 'Série' : 'Filme'}</span>

                  {item.Genres && item.Genres.length > 0 && (
                    <>
                      <span className="text-white/50">•</span>
                      <span>{item.Genres.slice(0, 2).join(' • ')}</span>
                    </>
                  )}

                  {rating && (
                    <>
                      <span className="text-white/50">•</span>
                      <span className="bg-red-700/90 text-white px-2 py-0.5 rounded-md text-xs font-bold shadow-sm border border-red-500/30">
                        {rating}
                      </span>
                    </>
                  )}
                </div>

                <p className="text-white/80 text-lg line-clamp-3 font-medium drop-shadow-lg leading-relaxed max-w-2xl">
                  {item.Overview || 'Sem sinopse disponível.'}
                </p>

                <div data-gamepad-row="hero-actions" className="flex gap-4 mt-6">
                  <button
                    type="button"
                    data-gamepad-autofocus="true"
                    onClick={() => handlePlay(item)}
                    className="px-12 py-3.5 bg-white text-black rounded-full font-bold text-lg hover:bg-neutral-200 transition-all duration-200 focus:scale-105 focus-visible:scale-105 focus:ring-2 focus:ring-white focus-visible:ring-2 focus-visible:ring-white active:scale-95 shadow-xl cursor-pointer outline-none"
                  >
                    Reproduzir
                  </button>
                  <button
                    type="button"
                    onClick={() => onDetailsClick(item)}
                    className="px-10 py-3.5 lype-glass-pill text-white rounded-full font-bold text-lg transition-all duration-200 focus:scale-105 focus-visible:scale-105 focus:ring-2 focus:ring-white focus-visible:ring-2 focus-visible:ring-white cursor-pointer outline-none"
                  >
                    Detalhes
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      <div className="absolute bottom-10 left-1/2 -translate-x-1/2 flex items-center gap-1 z-30">
        {items.map((_, index) => (
          <button
            key={index}
            type="button"
            tabIndex={-1}
            data-gamepad-ignore="true"
            onClick={() => setCurrentIndex(index)}
            aria-label={`Mudar para destaque ${index + 1}`}
            className="p-2 cursor-pointer focus:outline-none group"
          >
            <div
              className={`rounded-full transition-all duration-300 ${
                index === currentIndex
                  ? 'h-[6px] w-[24px] bg-white shadow-[0_0_8px_rgba(255,255,255,0.9)]'
                  : 'h-[6px] w-[6px] bg-white/40 group-hover:bg-white/80'
              }`}
            />
          </button>
        ))}
      </div>

      {playbackError && (
        <div
          onClick={() => setPlaybackError(null)}
          className="fixed inset-0 z-[210] bg-black/80 backdrop-blur-md flex items-center justify-center p-6"
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="hero-playback-error-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg lype-glass-modal rounded-3xl p-6 sm:p-7 text-white shadow-2xl space-y-4"
          >
            <h2 id="hero-playback-error-title" className="text-xl font-extrabold text-red-400">
              Erro ao iniciar reprodução
            </h2>
            <p className="text-sm text-white/85 leading-relaxed break-words select-text">
              {playbackError}
            </p>
            <div className="flex justify-end pt-2">
              <button
                type="button"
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
    </div>
  );
}
