// src/components/CatalogView.jsx
import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import {
  fetchWithAuth,
  fetchItemsByIds,
  getServerUrl,
  toggleItemPlayed,
  getItemImageUrl,
  isImageLoaded,
  markImageLoaded,
  IMAGE_FIELDS,
  PREPARATION_FIELDS,
} from '../api/jellyfin';
import { mergeItemUpdate, subscribeLibraryChanged } from '../api/itemPreparation';
import useItemPreparation from '../hooks/useItemPreparation';
import useMyList from '../hooks/useMyList';
import { clearGamepadFocus } from '../hooks/useGamepadNavigation';
import CatalogPagination from './CatalogPagination';
import PosterArtwork from './PosterArtwork';
import { CardActionsOverlay } from './MyListCardButton';

const ITEMS_PER_PAGE = 100;
const CATALOG_SESSION_TTL_MS = 5 * 60 * 1000; // 5 minutos de validade do cache de sessão

function createDefaultSession() {
  return {
    items: null,
    currentPage: 1,
    selectedGenre: '',
    selectedYear: '',
    sortBy: 'DateCreated',
    scrollY: 0,
    lastClickedItemId: null,
    lastFetchedAt: 0,
    needsRefresh: false,
  };
}

const catalogSessionState = {
  Movie: createDefaultSession(),
  Series: createDefaultSession(),
};

export function resetCatalogScroll(itemType) {
  if (itemType && catalogSessionState[itemType]) {
    catalogSessionState[itemType].scrollY = 0;
    catalogSessionState[itemType].lastClickedItemId = null;
  } else if (!itemType) {
    catalogSessionState.Movie.scrollY = 0;
    catalogSessionState.Movie.lastClickedItemId = null;
    catalogSessionState.Series.scrollY = 0;
    catalogSessionState.Series.lastClickedItemId = null;
  }
}

export function invalidateCatalogCache(itemType) {
  if (itemType && catalogSessionState[itemType]) {
    catalogSessionState[itemType].needsRefresh = true;
  } else if (!itemType) {
    catalogSessionState.Movie.needsRefresh = true;
    catalogSessionState.Series.needsRefresh = true;
  }
}

let lastUserId = null;
let lastServerUrl = null;

function getSession(itemType, currentUserId, currentServerUrl) {
  if (
    (lastUserId && currentUserId && lastUserId !== currentUserId) ||
    (lastServerUrl && currentServerUrl && lastServerUrl !== currentServerUrl)
  ) {
    catalogSessionState.Movie = createDefaultSession();
    catalogSessionState.Series = createDefaultSession();
  }
  if (currentUserId) {
    lastUserId = currentUserId;
  }
  if (currentServerUrl) {
    lastServerUrl = currentServerUrl;
  }

  if (!catalogSessionState[itemType]) {
    catalogSessionState[itemType] = createDefaultSession();
  }
  return catalogSessionState[itemType];
}

export function getCachedCatalogItems(itemType, userId, serverUrl) {
  const session = getSession(itemType, userId, serverUrl);
  const now = Date.now();
  const isCacheValid =
    Array.isArray(session.items) &&
    session.items.length > 0 &&
    !session.needsRefresh &&
    now - session.lastFetchedAt < CATALOG_SESSION_TTL_MS;

  return isCacheValid ? session.items : null;
}

export function setCachedCatalogItems(itemType, userId, serverUrl, items) {
  if (!Array.isArray(items)) return;
  const session = getSession(itemType, userId, serverUrl);
  session.items = items;
  session.lastFetchedAt = Date.now();
  session.needsRefresh = false;
}

export function patchCachedCatalogItems(updatedItems = []) {
  if (!Array.isArray(updatedItems) || updatedItems.length === 0) return;
  const byId = new Map(updatedItems.filter((i) => i?.Id).map((i) => [i.Id, i]));
  if (byId.size === 0) return;

  for (const type of ['Movie', 'Series']) {
    const session = catalogSessionState[type];
    if (!session || !Array.isArray(session.items) || session.items.length === 0) continue;
    let changed = false;
    const next = session.items.map((item) => {
      const fresh = byId.get(item.Id);
      if (!fresh) return item;
      changed = true;
      return mergeItemUpdate(item, fresh);
    });
    if (changed) {
      session.items = next;
    }
  }
}

export default function CatalogView({ itemType, onItemClick, onUserDataChanged }) {
  const { isSaved, toggle: toggleMyList } = useMyList();
  const userId = localStorage.getItem('jellyfin_user_id');
  const SERVER_URL = getServerUrl();
  const session = getSession(itemType, userId, SERVER_URL);

  const [items, setItems] = useState(session.items || []);
  const [loading, setLoading] = useState(!session.items);

  const [selectedGenre, setSelectedGenre] = useState(session.selectedGenre);
  const [selectedYear, setSelectedYear] = useState(session.selectedYear);
  const [sortBy, setSortBy] = useState(session.sortBy);
  const [currentPage, setCurrentPage] = useState(session.currentPage);

  const isNavigatingToDetailsRef = useRef(false);
  const hadInitialDataRef = useRef(Boolean(session.items && session.items.length > 0));

  const handlePreparationItemsUpdated = useCallback(
    (updatedItems) => {
      if (!Array.isArray(updatedItems) || updatedItems.length === 0) return;
      patchCachedCatalogItems(updatedItems);
      const byId = new Map(updatedItems.filter((i) => i?.Id).map((i) => [i.Id, i]));
      if (byId.size === 0) return;

      setItems((prev) => {
        let changed = false;
        const next = prev.map((item) => {
          const fresh = byId.get(item.Id);
          if (!fresh) return item;
          changed = true;
          return mergeItemUpdate(item, fresh);
        });
        if (changed) {
          getSession(itemType, userId, SERVER_URL).items = next;
          return next;
        }
        return prev;
      });
    },
    [itemType, userId, SERVER_URL]
  );

  const { isItemPreparing } = useItemPreparation(items, handlePreparationItemsUpdated);

  // Quando o Jellyfin sinalizar novos itens via WebSocket, consulta apenas os IDs adicionados
  useEffect(() => {
    if (!userId) return;
    let active = true;
    return subscribeLibraryChanged(({ itemsAdded }) => {
      if (!Array.isArray(itemsAdded) || itemsAdded.length === 0) return;
      fetchItemsByIds(userId, itemsAdded)
        .then((fetched) => {
          if (!active || !Array.isArray(fetched) || fetched.length === 0) return;
          const matching = fetched.filter((i) => i && i.Type === itemType);
          if (matching.length === 0) return;

          setItems((prev) => {
            const existingById = new Map(prev.map((i) => [i.Id, i]));
            const additions = [];
            let changed = false;

            for (const item of matching) {
              if (existingById.has(item.Id)) {
                existingById.set(item.Id, mergeItemUpdate(existingById.get(item.Id), item));
                changed = true;
              } else {
                additions.push(item);
                changed = true;
              }
            }

            if (!changed) return prev;
            const updatedExisting = prev.map((i) => existingById.get(i.Id) || i);
            const next = [...additions, ...updatedExisting];
            getSession(itemType, userId, SERVER_URL).items = next;
            return next;
          });
        })
        .catch(() => {});
    });
  }, [itemType, userId, SERVER_URL]);

  useEffect(() => {
    const currentSession = getSession(itemType, userId, SERVER_URL);
    const now = Date.now();
    const isCacheValid =
      Array.isArray(currentSession.items) &&
      currentSession.items.length > 0 &&
      !currentSession.needsRefresh &&
      now - currentSession.lastFetchedAt < CATALOG_SESSION_TTL_MS;

    if (isCacheValid) {
      setItems(currentSession.items);
      setLoading(false);
      return;
    }

    // Se já existem itens em cache para esta sessão, não exibe loading skeletons
    if (!currentSession.items) {
      setLoading(true);
    }

    let isSubscribed = true;

    fetchWithAuth(
      `/Users/${userId}/Items?Recursive=true&IncludeItemTypes=${itemType}&Fields=PrimaryImageAspectRatio,ProductionYear,Genres,CommunityRating,SortName,UserData,RunTimeTicks,${PREPARATION_FIELDS},${IMAGE_FIELDS}`
    )
      .then((data) => {
        if (!isSubscribed) return;
        if (data && data.Items) {
          currentSession.items = data.Items;
          currentSession.lastFetchedAt = Date.now();
          currentSession.needsRefresh = false;
          setItems(data.Items);
        }
        setLoading(false);
      })
      .catch((err) => {
        if (!isSubscribed) return;
        console.error('Erro ao carregar catálogo:', err);
        setLoading(false);
      });

    return () => {
      isSubscribed = false;
    };
  }, [itemType, userId, SERVER_URL]);

  const availableGenres = useMemo(() => {
    const genreSet = new Set();
    items.forEach((item) => {
      if (item.Genres && Array.isArray(item.Genres)) {
        item.Genres.forEach((g) => genreSet.add(g));
      }
    });
    return Array.from(genreSet).sort((a, b) => a.localeCompare(b));
  }, [items]);

  const availableYears = useMemo(() => {
    const yearSet = new Set();
    items.forEach((item) => {
      if (item.ProductionYear) {
        yearSet.add(item.ProductionYear);
      }
    });
    return Array.from(yearSet).sort((a, b) => b - a);
  }, [items]);

  const filteredItems = useMemo(() => {
    return items
      .filter((item) => {
        const matchesGenre = !selectedGenre || (item.Genres && item.Genres.includes(selectedGenre));
        const matchesYear = !selectedYear || String(item.ProductionYear) === String(selectedYear);
        return matchesGenre && matchesYear;
      })
      .sort((a, b) => {
        if (sortBy === 'Name') {
          return (a.SortName || a.Name || '').localeCompare(b.SortName || b.Name || '');
        }
        if (sortBy === 'ProductionYear') {
          return (b.ProductionYear || 0) - (a.ProductionYear || 0);
        }
        if (sortBy === 'CommunityRating') {
          return (b.CommunityRating || 0) - (a.CommunityRating || 0);
        }
        return new Date(b.DateCreated || 0) - new Date(a.DateCreated || 0);
      });
  }, [items, selectedGenre, selectedYear, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / ITEMS_PER_PAGE));

  // Se a página anteriormente selecionada deixar de existir após uma atualização, ajusta para a última página válida
  useEffect(() => {
    if (!loading && filteredItems.length > 0 && currentPage > totalPages) {
      setCurrentPage(totalPages);
      const currentSession = getSession(itemType, userId);
      currentSession.currentPage = totalPages;
    }
  }, [currentPage, totalPages, filteredItems.length, loading, itemType, userId]);

  const paginatedItems = useMemo(() => {
    const safePage = Math.min(currentPage, totalPages);
    const startIndex = (safePage - 1) * ITEMS_PER_PAGE;
    return filteredItems.slice(startIndex, startIndex + ITEMS_PER_PAGE);
  }, [filteredItems, currentPage, totalPages]);

  // Restaura a posição vertical do scroll ao retornar à tela de catálogo
  useLayoutEffect(() => {
    const currentSession = getSession(itemType, userId);
    const savedY = currentSession?.scrollY;
    if (!loading && typeof savedY === 'number' && savedY > 0) {
      window.scrollTo({ top: savedY, behavior: 'instant' });
      const rafId1 = requestAnimationFrame(() => {
        window.scrollTo({ top: savedY, behavior: 'instant' });
        requestAnimationFrame(() => {
          window.scrollTo({ top: savedY, behavior: 'instant' });
        });
      });
      return () => cancelAnimationFrame(rafId1);
    }
  }, [loading, itemType, userId]);

  // Acompanha e preserva a posição vertical de scroll durante a navegação
  useEffect(() => {
    const handleScroll = () => {
      if (isNavigatingToDetailsRef.current) return;
      const currentSession = getSession(itemType, userId);
      currentSession.scrollY = window.scrollY;
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
    };
  }, [itemType, userId]);

  // Mantém a tela neutra ao alternar tipo de item
  useEffect(() => {
    clearGamepadFocus();
  }, [itemType]);

  const handlePageChange = (newPage) => {
    if (newPage < 1 || newPage > totalPages || newPage === currentPage) return;
    setCurrentPage(newPage);
    const currentSession = getSession(itemType, userId);
    currentSession.currentPage = newPage;
    currentSession.scrollY = 0;
    currentSession.lastClickedItemId = null;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    clearGamepadFocus();
  };

  const handleGenreChange = (newGenre) => {
    setSelectedGenre(newGenre);
    setCurrentPage(1);
    const currentSession = getSession(itemType, userId);
    currentSession.selectedGenre = newGenre;
    currentSession.currentPage = 1;
    currentSession.scrollY = 0;
    currentSession.lastClickedItemId = null;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleYearChange = (newYear) => {
    setSelectedYear(newYear);
    setCurrentPage(1);
    const currentSession = getSession(itemType, userId);
    currentSession.selectedYear = newYear;
    currentSession.currentPage = 1;
    currentSession.scrollY = 0;
    currentSession.lastClickedItemId = null;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSortChange = (newSort) => {
    setSortBy(newSort);
    setCurrentPage(1);
    const currentSession = getSession(itemType, userId);
    currentSession.sortBy = newSort;
    currentSession.currentPage = 1;
    currentSession.scrollY = 0;
    currentSession.lastClickedItemId = null;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleClearFilters = () => {
    setSelectedGenre('');
    setSelectedYear('');
    setSortBy('DateCreated');
    setCurrentPage(1);
    const currentSession = getSession(itemType, userId);
    currentSession.selectedGenre = '';
    currentSession.selectedYear = '';
    currentSession.sortBy = 'DateCreated';
    currentSession.currentPage = 1;
    currentSession.scrollY = 0;
    currentSession.lastClickedItemId = null;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleItemCardClick = (item) => {
    isNavigatingToDetailsRef.current = true;
    const currentSession = getSession(itemType, userId);
    currentSession.scrollY = window.scrollY;
    currentSession.lastClickedItemId = item.Id;
    onItemClick(item);
  };

  const hasActiveFilters = selectedGenre !== '' || selectedYear !== '' || sortBy !== 'DateCreated';

  const handleTogglePlayed = async (e, item) => {
    e.preventDefault();
    e.stopPropagation();
    const currentlyPlayed = Boolean(item.UserData?.Played);
    const nextPlayed = !currentlyPlayed;
    const currentPositionTicks = item.UserData?.PlaybackPositionTicks || 0;
    const currentPercentage = item.UserData?.PlayedPercentage || 0;

    setItems((prev) => {
      const next = prev.map((i) =>
        i.Id === item.Id
          ? {
              ...i,
              UserData: {
                ...i.UserData,
                Played: nextPlayed,
                PlaybackPositionTicks: nextPlayed ? 0 : (i.UserData?.PlaybackPositionTicks ?? currentPositionTicks),
                PlayedPercentage: nextPlayed ? 0 : (i.UserData?.PlayedPercentage ?? currentPercentage),
              },
            }
          : i
      );
      getSession(itemType, userId).items = next;
      return next;
    });

    try {
      const updatedUserData = await toggleItemPlayed(item.Id, currentlyPlayed, userId, currentPositionTicks);
      if (updatedUserData) {
        setItems((prev) => {
          const next = prev.map((i) =>
            i.Id === item.Id
              ? { ...i, UserData: { ...i.UserData, ...updatedUserData } }
              : i
          );
          getSession(itemType, userId).items = next;
          return next;
        });
      }
      if (onUserDataChanged) onUserDataChanged(item.Id, updatedUserData || { Played: nextPlayed, PlaybackPositionTicks: nextPlayed ? 0 : currentPositionTicks });
    } catch (err) {
      console.error('Erro ao alternar assistido no catálogo:', err);
      setItems((prev) => {
        const next = prev.map((i) =>
          i.Id === item.Id
            ? {
                ...i,
                UserData: {
                  ...i.UserData,
                  Played: currentlyPlayed,
                  PlaybackPositionTicks: currentPositionTicks,
                  PlayedPercentage: currentPercentage,
                },
              }
            : i
        );
        getSession(itemType, userId).items = next;
        return next;
      });
    }
  };

  return (
    <div className={`min-h-screen pt-32 px-16 pb-24 select-none ${hadInitialDataRef.current ? '' : 'animate-in fade-in duration-500'}`}>
      <div className="flex flex-wrap items-center justify-between gap-4 mb-10 pb-6 border-b border-white/[0.08]">
        <div className="flex items-baseline gap-4">
          <h2 className="text-4xl font-extrabold text-white tracking-tight">
            {itemType === 'Movie' ? 'Filmes' : 'Séries'}
          </h2>
          {!loading && (
            <span className="text-white/40 font-semibold text-sm uppercase tracking-wider">
              {filteredItems.length} {filteredItems.length === 1 ? 'título' : 'títulos'}
            </span>
          )}
        </div>

        <div data-gamepad-row="catalog-filters" className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <select
              value={selectedGenre}
              onChange={(e) => handleGenreChange(e.target.value)}
              className="appearance-none lype-glass-pill text-white/90 px-5 py-2.5 pr-10 rounded-full font-semibold text-sm focus:ring-2 focus:ring-white transition-all duration-200 cursor-pointer outline-none focus:outline-none"
            >
              <option value="" className="bg-neutral-900 text-white">Todos os Gêneros</option>
              {availableGenres.map((genre) => (
                <option key={genre} value={genre} className="bg-neutral-900 text-white">
                  {genre}
                </option>
              ))}
            </select>
            <div className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-white/60">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </div>

          <div className="relative">
            <select
              value={selectedYear}
              onChange={(e) => handleYearChange(e.target.value)}
              className="appearance-none lype-glass-pill text-white/90 px-5 py-2.5 pr-10 rounded-full font-semibold text-sm focus:ring-2 focus:ring-white transition-all duration-200 cursor-pointer outline-none focus:outline-none"
            >
              <option value="" className="bg-neutral-900 text-white">Todos os Anos</option>
              {availableYears.map((year) => (
                <option key={year} value={year} className="bg-neutral-900 text-white">
                  {year}
                </option>
              ))}
            </select>
            <div className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-white/60">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </div>

          <div className="relative">
            <select
              value={sortBy}
              onChange={(e) => handleSortChange(e.target.value)}
              className="appearance-none lype-glass-pill text-white/90 px-5 py-2.5 pr-10 rounded-full font-semibold text-sm focus:ring-2 focus:ring-white transition-all duration-200 cursor-pointer outline-none focus:outline-none"
            >
              <option value="DateCreated" className="bg-neutral-900 text-white">Ordenar: Recentes</option>
              <option value="Name" className="bg-neutral-900 text-white">Ordenar: Nome (A-Z)</option>
              <option value="ProductionYear" className="bg-neutral-900 text-white">Ordenar: Ano de Lançamento</option>
              <option value="CommunityRating" className="bg-neutral-900 text-white">Ordenar: Melhor Avaliação</option>
            </select>
            <div className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-white/60">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleClearFilters}
              className="px-4 py-2.5 rounded-full text-xs font-bold uppercase tracking-wider lype-glass-pill text-white/75 hover:!text-black hover:!bg-white focus:ring-2 focus:ring-white transition-all duration-200 cursor-pointer outline-none"
            >
              Limpar
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-4">
          {Array.from({ length: 16 }).map((_, idx) => (
            <div key={idx} className="aspect-[2/3] rounded-xl bg-white/[0.04] border border-white/[0.06] animate-pulse" />
          ))}
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <p className="text-white/50 text-2xl font-bold mb-4">
            Nenhum título encontrado com esses filtros.
          </p>
          <button
            type="button"
            data-gamepad-autofocus="true"
            onClick={handleClearFilters}
            className="px-6 py-2.5 bg-white text-black rounded-full font-bold text-sm hover:bg-neutral-200 focus:scale-105 focus:ring-2 focus:ring-white transition-all duration-200 cursor-pointer"
          >
            Redefinir Filtros
          </button>
        </div>
      ) : (
        <>
          <CatalogPagination
            currentPage={currentPage}
            totalPages={totalPages}
            totalItems={filteredItems.length}
            itemsPerPage={ITEMS_PER_PAGE}
            onPageChange={handlePageChange}
            position="top"
          />

          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-4 p-3 -m-3">
            {paginatedItems.map((item, idx) => {
              const imgUrl = getItemImageUrl(item, { type: 'Primary', preset: 'poster' });
              const alreadyLoaded = isImageLoaded(imgUrl);
              const isAutofocus = session.lastClickedItemId
                ? item.Id === session.lastClickedItemId
                : idx === 0;

              // Calcula cards próximos à viewport baseado no scrollY salvo da sessão
              const savedScrollY = session.scrollY || 0;
              const estimatedRow = Math.floor(savedScrollY / 280);
              const startVisibleIdx = Math.max(0, (estimatedRow - 1) * 8);
              const endVisibleIdx = (estimatedRow + 4) * 8;
              const isNearViewport =
                savedScrollY > 0
                  ? idx >= startVisibleIdx && idx <= endVisibleIdx
                  : idx < 24;

              const shouldLoadEager = alreadyLoaded || isNearViewport;
              const preparing = isItemPreparing(item);

              return (
                <div
                  key={item.Id}
                  className="relative aspect-[2/3] group"
                >
                  <button
                    type="button"
                    data-gamepad-autofocus={isAutofocus ? 'true' : undefined}
                    onClick={() => handleItemCardClick(item)}
                    className="gamepad-card box-border relative w-full h-full rounded-xl overflow-hidden bg-neutral-900 outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:border-white border-2 border-transparent group-hover:border-white shadow-lg cursor-pointer block p-0"
                  >
                    <PosterArtwork
                      item={item}
                      src={imgUrl}
                      alt={item.Name}
                      loading={shouldLoadEager ? 'eager' : 'lazy'}
                      decoding={alreadyLoaded ? 'sync' : 'async'}
                      onLoad={() => markImageLoaded(imgUrl)}
                      isPreparing={preparing}
                    />
                  </button>

                  <CardActionsOverlay
                    item={item}
                    showPlayed={itemType === 'Movie'}
                    isWatched={Boolean(item.UserData?.Played)}
                    onTogglePlayed={handleTogglePlayed}
                    showMyList={true}
                    isSaved={isSaved(item)}
                    onToggleMyList={toggleMyList}
                  />
                </div>
              );
            })}
          </div>

          <CatalogPagination
            currentPage={currentPage}
            totalPages={totalPages}
            totalItems={filteredItems.length}
            itemsPerPage={ITEMS_PER_PAGE}
            onPageChange={handlePageChange}
            position="bottom"
          />
        </>
      )}
    </div>
  );
}
