// src/components/MediaRow.jsx
import { useState, useEffect, useRef } from 'react';
import {
  getItemImageUrl,
  isImageLoaded,
  markImageLoaded,
} from '../api/jellyfin';
import useItemPreparation from '../hooks/useItemPreparation';
import useMyList from '../hooks/useMyList';
import PosterArtwork from './PosterArtwork';
import { CardActionsOverlay } from './MyListCardButton';

export default function MediaRow({
  title,
  items,
  isLandscape = false,
  deferImages = false,
  onItemClick,
  onTogglePlayed,
}) {
  const [startIndex, setStartIndex] = useState(0);
  const [isNearViewport, setIsNearViewport] = useState(!deferImages);
  const prevItemsKeyRef = useRef('');
  const rowRef = useRef(null);
  const { isItemPreparing } = useItemPreparation(items);
  const { isSaved, toggle: toggleMyList } = useMyList();

  useEffect(() => {
    const currentKey = Array.isArray(items) ? items.map((i) => i.Id).join(',') : '';
    if (prevItemsKeyRef.current !== currentKey) {
      prevItemsKeyRef.current = currentKey;
      setStartIndex(0);
    }
  }, [items]);

  useEffect(() => {
    if (!deferImages || isNearViewport) return;
    const el = rowRef.current;
    if (!el) return;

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
  }, [deferImages, isNearViewport]);

  if (!items || items.length === 0) return null;

  const itemsPerPage = isLandscape ? 5 : 8;
  const totalItems = items.length;
  const canScroll = totalItems > itemsPerPage;
  const totalPages = Math.max(1, Math.ceil(totalItems / itemsPerPage));

  const displayItems = canScroll ? [...items, ...items.slice(0, itemsPerPage)] : items;

  const handleNext = () => {
    setStartIndex((prev) => {
      const currentPage = Math.floor(prev / itemsPerPage);
      const nextPage = (currentPage + 1) % totalPages;
      return nextPage * itemsPerPage;
    });
  };

  const handlePrev = () => {
    setStartIndex((prev) => {
      const currentPage = Math.floor(prev / itemsPerPage);
      const prevPage = (currentPage - 1 + totalPages) % totalPages;
      return prevPage * itemsPerPage;
    });
  };

  const handleCardFocus = (idx) => {
    if (!canScroll || idx >= totalItems) return;
    setStartIndex((prev) => {
      if (idx >= prev && idx < prev + itemsPerPage) {
        return prev;
      }
      return Math.floor(idx / itemsPerPage) * itemsPerPage;
    });
  };

  return (
    <div ref={rowRef} className="mb-8 select-none">
      <h2 className="text-xl font-bold text-white mb-4 tracking-wide">
        {title}
      </h2>

      <div className="relative group/row">
        {canScroll && (
          <button
            type="button"
            tabIndex={-1}
            data-gamepad-ignore="true"
            onClick={handlePrev}
            className="absolute -left-12 top-1/2 -translate-y-1/2 z-40 w-10 h-10 flex items-center justify-center rounded-full lype-glass-pill text-white/90 opacity-0 group-hover/row:opacity-100 transition-all duration-300 hover:!bg-white hover:!text-black outline-none focus:outline-none cursor-pointer"
          >
            <svg className="w-5 h-5 pr-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
        )}

        {/* Viewport do carrossel com scrollLeft travado em 0 e margem compensatória calibrada (px-3 < gap-5) */}
        <div
          data-gamepad-carousel-viewport="true"
          onScroll={(e) => {
            if (e.currentTarget.scrollLeft !== 0) {
              e.currentTarget.scrollLeft = 0;
            }
          }}
          className="overflow-hidden px-3 py-4 -mx-3 -my-4"
        >
          <div
            data-gamepad-row="carousel"
            data-gamepad-wrap={canScroll ? 'true' : undefined}
            className="flex w-full gap-5 will-change-transform transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
            style={{
              transform: `translate3d(calc(-${startIndex} * ((100% + 1.25rem) / ${itemsPerPage})), 0, 0)`,
            }}
          >
            {displayItems.map((item, idx) => {
              const isClone = idx >= totalItems;
              const isVisibleInWindow =
                !canScroll || (idx >= startIndex && idx < startIndex + itemsPerPage);
              const isNearOrVisible =
                isVisibleInWindow ||
                (idx >= startIndex - itemsPerPage && idx < startIndex + itemsPerPage * 2);

              const preset = isLandscape ? 'landscapeCard' : 'poster';
              const imgUrl = getItemImageUrl(item, {
                type: isLandscape ? 'Backdrop' : 'Primary',
                preset,
              });
              const fallbackUrl = getItemImageUrl(item, {
                type: isLandscape ? 'Primary' : 'Backdrop',
                preset,
              });
              const alreadyLoaded = isImageLoaded(imgUrl);

              let progress = 0;
              if (item.UserData && item.UserData.PlayedPercentage) {
                progress = item.UserData.PlayedPercentage;
              } else if (item.UserData && item.UserData.PlaybackPositionTicks && item.RunTimeTicks) {
                progress = (item.UserData.PlaybackPositionTicks / item.RunTimeTicks) * 100;
              }

              const widthClass = isLandscape
                ? 'w-[calc((100%-5rem)/5)] aspect-video'
                : 'w-[calc((100%-8.75rem)/8)] aspect-[2/3]';

              const isEpisode = item.Type === 'Episode';
              const canTogglePlayed = item.Type === 'Movie' || (isLandscape && isEpisode) || (!isLandscape && item.Type !== 'Series');
              const canToggleMyList = item.Type === 'Movie' || item.Type === 'Series' || (isEpisode && Boolean(item.SeriesId));
              const isWatched = Boolean(item.UserData?.Played);
              const isSavedInMyList = canToggleMyList && isSaved(item);
              const seasonEpText = isEpisode
                ? [
                    item.ParentIndexNumber ? `T${item.ParentIndexNumber}` : null,
                    item.IndexNumber ? `E${item.IndexNumber}` : null,
                  ]
                    .filter(Boolean)
                    .join(' • ')
                : '';

              return (
                <div
                  key={`${item.Id}-${idx}`}
                  className={`relative flex-none ${widthClass} group`}
                >
                  <button
                    type="button"
                    tabIndex={isClone ? -1 : 0}
                    data-gamepad-ignore={isClone ? 'true' : undefined}
                    data-gamepad-visible-in-row={isVisibleInWindow ? 'true' : 'false'}
                    onFocus={() => handleCardFocus(idx)}
                    onClick={() => onItemClick(item)}
                    className="gamepad-card box-border relative w-full h-full rounded-xl overflow-hidden bg-neutral-900 outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:border-white border-2 border-transparent group-hover:border-white shadow-lg cursor-pointer block p-0"
                  >
                    <PosterArtwork
                      item={item}
                      src={imgUrl}
                      fallbackSrc={fallbackUrl}
                      alt={item.Name}
                      loading={alreadyLoaded || (isNearViewport && isNearOrVisible) ? 'eager' : 'lazy'}
                      decoding={alreadyLoaded ? 'sync' : 'async'}
                      onLoad={() => markImageLoaded(imgUrl)}
                      isPreparing={isItemPreparing(item)}
                      isLandscape={isLandscape}
                    />

                    {isLandscape && (
                      <div className="absolute inset-x-0 bottom-0 pt-10 pb-2.5 px-3 bg-gradient-to-t from-black/95 via-black/60 to-transparent flex flex-col justify-end text-left rounded-b-[10px]">
                        <div className="mb-2">
                          {isEpisode ? (
                            <>
                              <p className="text-white font-bold text-sm leading-tight truncate drop-shadow-md">
                                {item.SeriesName || item.Name}
                              </p>
                              <p className="text-white/75 font-semibold text-[11px] uppercase tracking-wider mt-0.5 truncate drop-shadow">
                                {seasonEpText}
                                {seasonEpText && item.Name ? ` — ${item.Name}` : item.Name}
                              </p>
                            </>
                          ) : (
                            <p className="text-white font-bold text-sm leading-tight truncate drop-shadow-md">
                              {item.Name}
                            </p>
                          )}
                        </div>

                        {progress > 0 && (
                          <div className="w-full h-1 bg-white/30 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-white rounded-full"
                              style={{ width: `${Math.min(100, Math.max(2, progress))}%` }}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </button>

                  <CardActionsOverlay
                    item={item}
                    showPlayed={canTogglePlayed}
                    isWatched={isWatched}
                    onTogglePlayed={(_, targetItem) => {
                      if (onTogglePlayed) {
                        onTogglePlayed(targetItem);
                      }
                    }}
                    showMyList={canToggleMyList}
                    isSaved={isSavedInMyList}
                    onToggleMyList={toggleMyList}
                    tabIndex={isClone ? -1 : 0}
                  />
                </div>
              );
            })}
          </div>
        </div>

        {canScroll && (
          <button
            type="button"
            tabIndex={-1}
            data-gamepad-ignore="true"
            onClick={handleNext}
            className="absolute -right-12 top-1/2 -translate-y-1/2 z-40 w-10 h-10 flex items-center justify-center rounded-full lype-glass-pill text-white/90 opacity-0 group-hover/row:opacity-100 transition-all duration-300 hover:!bg-white hover:!text-black outline-none focus:outline-none cursor-pointer"
          >
            <svg className="w-5 h-5 pl-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
