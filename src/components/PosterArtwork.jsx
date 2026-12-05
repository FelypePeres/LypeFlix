// src/components/PosterArtwork.jsx
import { useState, useEffect } from 'react';
import { hasPrimaryArtwork, hasBackdropArtwork } from '../api/itemPreparation';

/**
 * Renderiza a arte do card (pôster ou landscape) com suporte ao estado visual de preparação.
 * - Aplica desfoque exclusivamente sobre a arte (<img>), preservando nítidos o spinner, o texto
 *   e o contorno de foco do botão pai.
 * - Usa o placeholder grafite do app (bg-neutral-900) quando ainda não houver capa disponível.
 */
export default function PosterArtwork({
  item,
  src,
  fallbackSrc = '',
  alt,
  loading = 'lazy',
  decoding = 'async',
  onLoad,
  isPreparing = false,
  isLandscape = false,
  hasArtwork: hasArtworkProp,
  roundedClass = 'rounded-[10px]',
  fitClass = 'object-cover',
  positionClass = 'object-center',
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const [activeSrc, setActiveSrc] = useState(src);

  useEffect(() => {
    setActiveSrc(src);
    setImgFailed(false);
  }, [src]);

  const detectedArtwork =
    hasArtworkProp !== undefined
      ? Boolean(hasArtworkProp)
      : isLandscape
      ? hasBackdropArtwork(item) || hasPrimaryArtwork(item)
      : hasPrimaryArtwork(item);

  const showImage = Boolean(detectedArtwork && activeSrc && !imgFailed);

  return (
    <div className={`relative w-full h-full overflow-hidden ${roundedClass} bg-neutral-900`}>
      {showImage ? (
        <img
          src={activeSrc}
          alt={alt || item?.Name || ''}
          loading={loading}
          decoding={decoding}
          onLoad={onLoad}
          onError={() => {
            if (fallbackSrc && activeSrc !== fallbackSrc) {
              setActiveSrc(fallbackSrc);
            } else {
              setImgFailed(true);
            }
          }}
          className={`w-full h-full ${fitClass} ${positionClass} ${roundedClass} transition-[filter,transform] duration-300 ${
            isPreparing ? 'blur-[6px] scale-105' : ''
          }`}
        />
      ) : (
        <div
          data-poster-placeholder="true"
          className={`w-full h-full bg-neutral-900 ${roundedClass} flex items-center justify-center p-3 text-center`}
        >
          {!isPreparing && item?.Name && (
            <span className="text-xs font-semibold text-white/45 line-clamp-3 leading-snug select-none">
              {item.Name}
            </span>
          )}
        </div>
      )}

      {isPreparing && (
        <div
          data-preparing-overlay="true"
          className={`absolute inset-0 z-10 ${roundedClass} bg-black/60 flex flex-col items-center justify-center gap-2.5 px-3 text-center pointer-events-none`}
        >
          <span
            aria-hidden="true"
            className="w-7 h-7 rounded-full border-2 border-white/25 border-t-white animate-spin shrink-0"
          />
          <span className="text-xs font-semibold text-white tracking-wide drop-shadow-sm leading-tight">
            Preparando título…
          </span>
        </div>
      )}
    </div>
  );
}
