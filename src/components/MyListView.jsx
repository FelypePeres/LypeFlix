// src/components/MyListView.jsx
import { useState, useEffect, useMemo } from 'react';
import {
  fetchItemsByIds,
  getItemImageUrl,
  isImageLoaded,
  markImageLoaded,
} from '../api/jellyfin';
import { refreshMyListItems } from '../api/myList';
import useMyList from '../hooks/useMyList';
import useItemPreparation from '../hooks/useItemPreparation';
import PosterArtwork from './PosterArtwork';
import { CardActionsOverlay } from './MyListCardButton';

const FILTER_OPTIONS = [
  { id: 'all', label: 'Todos' },
  { id: 'Movie', label: 'Filmes' },
  { id: 'Series', label: 'Séries' },
];

export default function MyListView({ onItemClick, onTogglePlayed }) {
  const [filter, setFilter] = useState('all');
  const { entries, isSaved, toggle: toggleMyList } = useMyList();

  const allItems = useMemo(() => entries.map((entry) => entry.item), [entries]);
  const { isItemPreparing } = useItemPreparation(allItems);

  const idsKey = useMemo(() => entries.map((entry) => entry.id).join(','), [entries]);

  useEffect(() => {
    if (!idsKey) return;
    let cancelled = false;
    const userId = localStorage.getItem('jellyfin_user_id');
    const ids = idsKey.split(',').filter(Boolean);

    fetchItemsByIds(userId, ids)
      .then((freshItems) => {
        if (!cancelled && Array.isArray(freshItems) && freshItems.length > 0) {
          refreshMyListItems(freshItems, userId);
        }
      })
      .catch(() => {
        // Mantém os dados em cache local se a atualização em segundo plano falhar
      });

    return () => {
      cancelled = true;
    };
  }, [idsKey]);

  const filteredItems = useMemo(() => {
    if (filter === 'all') return allItems;
    return allItems.filter((item) => item?.Type === filter);
  }, [allItems, filter]);

  const emptyMessage = useMemo(() => {
    if (allItems.length === 0) {
      return 'Sua lista está vazia. Salve filmes e séries para assistir depois.';
    }
    if (filter === 'Movie') {
      return 'Nenhum filme salvo na sua lista.';
    }
    if (filter === 'Series') {
      return 'Nenhuma série salva na sua lista.';
    }
    return 'Sua lista está vazia.';
  }, [allItems.length, filter]);

  return (
    <div className="min-h-screen pt-32 px-16 pb-24 select-none animate-in fade-in duration-500">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-10 pb-6 border-b border-white/[0.08]">
        <div className="flex items-baseline gap-4">
          <h2 className="text-4xl font-extrabold text-white tracking-tight">
            Minha lista
          </h2>
          <span className="text-white/40 font-semibold text-sm uppercase tracking-wider">
            {filteredItems.length} {filteredItems.length === 1 ? 'título' : 'títulos'}
          </span>
        </div>

        <div data-gamepad-row="mylist-filters" className="flex flex-wrap items-center gap-2">
          {FILTER_OPTIONS.map((option) => {
            const isActive = filter === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => setFilter(option.id)}
                className={`px-5 py-2 rounded-full text-sm font-bold transition-all duration-200 focus:scale-105 focus-visible:scale-105 focus-visible:ring-2 focus-visible:ring-white cursor-pointer outline-none ${
                  isActive
                    ? 'bg-white text-black shadow-md'
                    : 'lype-glass-pill text-white/80 hover:text-white'
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {filteredItems.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <p className="text-white/55 text-xl font-semibold">
            {emptyMessage}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-4 p-3 -m-3">
          {filteredItems.map((item, idx) => {
            const imgUrl = getItemImageUrl(item, { type: 'Primary', preset: 'poster' });
            const alreadyLoaded = isImageLoaded(imgUrl);
            const preparing = isItemPreparing(item);
            const canTogglePlayed = item.Type === 'Movie';
            const isWatched = Boolean(item.UserData?.Played);

            return (
              <div
                key={item.Id}
                className="relative aspect-[2/3] group"
              >
                <button
                  type="button"
                  data-gamepad-autofocus={idx === 0 ? 'true' : undefined}
                  onClick={() => onItemClick(item)}
                  className="gamepad-card box-border relative w-full h-full rounded-xl overflow-hidden bg-neutral-900 outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:border-white border-2 border-transparent group-hover:border-white shadow-lg cursor-pointer block p-0"
                >
                  <PosterArtwork
                    item={item}
                    src={imgUrl}
                    alt={item.Name}
                    loading={alreadyLoaded || idx < 24 ? 'eager' : 'lazy'}
                    decoding={alreadyLoaded ? 'sync' : 'async'}
                    onLoad={() => markImageLoaded(imgUrl)}
                    isPreparing={preparing}
                  />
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
                  showMyList={true}
                  isSaved={isSaved(item)}
                  onToggleMyList={toggleMyList}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
