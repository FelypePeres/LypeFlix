import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import {
  getServerUrl,
  fetchWithAuth,
  toggleItemPlayed,
  getItemImageUrl,
  isImageLoaded,
  markImageLoaded,
  IMAGE_FIELDS,
  PREPARATION_FIELDS,
} from '../api/jellyfin';
import { mergeItemUpdate } from '../api/itemPreparation';
import useItemPreparation from '../hooks/useItemPreparation';
import useMyList from '../hooks/useMyList';
import PosterArtwork from './PosterArtwork';
import { CardActionsOverlay } from './MyListCardButton';

const SCOPE_OPTIONS = [
    { id: 'all', label: 'Todos' },
    { id: 'Movie', label: 'Filmes' },
    { id: 'Series', label: 'Séries' },
];

function createDefaultSearchSession() {
    return {
        userId: null,
        serverUrl: null,
        query: '',
        scopeFilter: 'all',
        results: [],
        hasSearched: false,
        scrollTop: 0,
        lastClickedItemId: null,
        catalogCache: [],
        isReturningFromDetails: false,
    };
}

let searchSessionState = createDefaultSearchSession();

function getSearchSession(currentUserId, currentServerUrl) {
    if (
        (searchSessionState.userId && currentUserId && searchSessionState.userId !== currentUserId) ||
        (searchSessionState.serverUrl && currentServerUrl && searchSessionState.serverUrl !== currentServerUrl)
    ) {
        searchSessionState = createDefaultSearchSession();
    }
    if (currentUserId) {
        searchSessionState.userId = currentUserId;
    }
    if (currentServerUrl) {
        searchSessionState.serverUrl = currentServerUrl;
    }
    return searchSessionState;
}

export function resetSearchSession() {
    searchSessionState = createDefaultSearchSession();
}

export function patchSearchSessionItem(itemId, updater) {
    if (!itemId || typeof updater !== 'function') return;
    const applyPatch = (list) => {
        if (!Array.isArray(list) || list.length === 0) return list;
        let changed = false;
        const next = list.map((item) => {
            if (item?.Id !== itemId) return item;
            changed = true;
            return updater(item);
        });
        return changed ? next : list;
    };
    searchSessionState.results = applyPatch(searchSessionState.results);
    searchSessionState.catalogCache = applyPatch(searchSessionState.catalogCache);
}

function normalizeText(value) {
    return String(value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

export default function SearchScreen({ userId, onBack, onItemClick, onSelectMedia, onUserDataChanged }) {
    const { isSaved, toggle: toggleMyList } = useMyList();
    const resolvedUserId = userId || localStorage.getItem('jellyfin_user_id');
    const serverUrl = getServerUrl();
    const session = getSearchSession(resolvedUserId, serverUrl);
    const shouldRestoreSession = Boolean(session.isReturningFromDetails);

    const [query, setQuery] = useState(() => (shouldRestoreSession ? session.query : ''));
    const [results, setResults] = useState(() => (shouldRestoreSession ? session.results : []));
    const [loading, setLoading] = useState(false);
    const [hasSearched, setHasSearched] = useState(() => (shouldRestoreSession ? session.hasSearched : false));
    const [scopeFilter, setScopeFilter] = useState(() => (shouldRestoreSession ? session.scopeFilter : 'all'));
    const [lastClickedItemId, setLastClickedItemId] = useState(() =>
        shouldRestoreSession ? session.lastClickedItemId : null
    );

    const inputRef = useRef(null);
    const containerRef = useRef(null);
    const catalogCacheRef = useRef(shouldRestoreSession ? session.catalogCache : []);
    const restoredOnMountRef = useRef(shouldRestoreSession);
    const lastResolvedQueryRef = useRef(
        shouldRestoreSession && session.hasSearched ? session.query.trim() : null
    );

    const handleSelectItem = onItemClick || onSelectMedia;
    const handleCloseSearch = useCallback(() => {
        resetSearchSession();
        if (onBack) onBack();
    }, [onBack]);

    const trimmedQuery = query.trim();

    useEffect(() => {
        if (restoredOnMountRef.current) return;
        window.scrollTo({ top: 0, behavior: 'instant' });
        if (containerRef.current) {
            containerRef.current.scrollTop = 0;
        }
        if (inputRef.current) {
            inputRef.current.focus();
        }
    }, []);

    // Restaura posição de rolagem e foco no card que abriu os detalhes ao retornar de DetailsScreen
    useLayoutEffect(() => {
        if (!restoredOnMountRef.current) return;
        const currentSession = getSearchSession(resolvedUserId, serverUrl);
        const savedScrollTop = currentSession.scrollTop || 0;
        const targetCardId = currentSession.lastClickedItemId;

        const applyScroll = () => {
            if (containerRef.current && savedScrollTop > 0) {
                containerRef.current.scrollTop = savedScrollTop;
            }
        };

        applyScroll();
        let rafId2 = null;
        const rafId1 = requestAnimationFrame(() => {
            applyScroll();
            rafId2 = requestAnimationFrame(() => {
                applyScroll();
                if (targetCardId && containerRef.current) {
                    const cards = containerRef.current.querySelectorAll('[data-search-card="true"]');
                    const targetCard = Array.from(cards).find(
                        (el) => el.getAttribute('data-search-card-id') === targetCardId
                    );
                    if (targetCard) {
                        targetCard.focus({ preventScroll: true });
                    }
                }
            });
        });

        return () => {
            cancelAnimationFrame(rafId1);
            if (rafId2 !== null) cancelAnimationFrame(rafId2);
        };
    }, [resolvedUserId, serverUrl]);

    // Indexa silenciosamente os títulos da biblioteca em memória para busca instantânea e tolerante a acentos,
    // mantendo a tela 100% vazia até que o usuário digite algo.
    useEffect(() => {
        if (!resolvedUserId || catalogCacheRef.current.length > 0) return;
        let active = true;

        fetchWithAuth(
            `/Users/${resolvedUserId}/Items?Recursive=true&IncludeItemTypes=Movie,Series&Fields=PrimaryImageAspectRatio,Overview,ProductionYear,OfficialRating,OriginalTitle,SortName,UserData,RunTimeTicks,${PREPARATION_FIELDS},${IMAGE_FIELDS}`
        )
            .then((data) => {
                if (active && data && Array.isArray(data.Items)) {
                    catalogCacheRef.current = data.Items.filter(
                        (item) => item.Type === 'Movie' || item.Type === 'Series'
                    );
                }
            })
            .catch((err) => {
                console.error('Erro ao indexar catálogo para busca:', err);
            });

        return () => {
            active = false;
        };
    }, [resolvedUserId]);

    useEffect(() => {
        if (lastResolvedQueryRef.current !== null && trimmedQuery === lastResolvedQueryRef.current) {
            return;
        }

        if (!trimmedQuery) {
            lastResolvedQueryRef.current = null;
            setResults([]);
            setLoading(false);
            setHasSearched(false);
            return;
        }

        if (!resolvedUserId) {
            lastResolvedQueryRef.current = trimmedQuery;
            setResults([]);
            setLoading(false);
            setHasSearched(true);
            return;
        }

        let cancelled = false;
        setLoading(true);

        const timer = setTimeout(async () => {
            const normalizedQuery = normalizeText(trimmedQuery);

            const matchLocalCatalog = () => {
                if (!catalogCacheRef.current.length || !normalizedQuery) return [];
                return catalogCacheRef.current.filter((item) => {
                    const name = normalizeText(item.Name);
                    const original = normalizeText(item.OriginalTitle);
                    const sortName = normalizeText(item.SortName);
                    return (
                        name.includes(normalizedQuery) ||
                        original.includes(normalizedQuery) ||
                        sortName.includes(normalizedQuery)
                    );
                });
            };

            try {
                const encoded = encodeURIComponent(trimmedQuery);
                const data = await fetchWithAuth(
                    `/Users/${resolvedUserId}/Items?SearchTerm=${encoded}&Recursive=true&IncludeItemTypes=Movie,Series&Limit=60&Fields=PrimaryImageAspectRatio,Overview,ProductionYear,OfficialRating,OriginalTitle,SortName,UserData,RunTimeTicks,${PREPARATION_FIELDS},${IMAGE_FIELDS}`
                );

                if (!cancelled) {
                    const apiItems = Array.isArray(data?.Items)
                        ? data.Items.filter((item) => item.Type === 'Movie' || item.Type === 'Series')
                        : [];
                    const localItems = matchLocalCatalog();

                    const mergedMap = new Map();
                    apiItems.forEach((item) => mergedMap.set(item.Id, item));
                    localItems.forEach((item) => {
                        if (!mergedMap.has(item.Id)) {
                            mergedMap.set(item.Id, item);
                        }
                    });

                    lastResolvedQueryRef.current = trimmedQuery;
                    setResults(Array.from(mergedMap.values()));
                    setHasSearched(true);
                }
            } catch (err) {
                console.error('Erro na busca:', err);
                if (!cancelled) {
                    const fallbackItems = matchLocalCatalog();
                    lastResolvedQueryRef.current = trimmedQuery;
                    setResults(fallbackItems);
                    setHasSearched(true);
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        }, 200);

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [trimmedQuery, resolvedUserId]);

    const filteredResults = useMemo(() => {
        if (!trimmedQuery) return [];
        if (scopeFilter === 'all') return results;
        return results.filter((item) => item.Type === scopeFilter);
    }, [results, scopeFilter, trimmedQuery]);

    const handlePreparationItemsUpdated = useCallback((updatedItems) => {
        if (!Array.isArray(updatedItems) || updatedItems.length === 0) return;
        const byId = new Map(updatedItems.filter((i) => i?.Id).map((i) => [i.Id, i]));
        if (byId.size === 0) return;

        const patchList = (list) => {
            let changed = false;
            const next = list.map((item) => {
                const fresh = byId.get(item.Id);
                if (!fresh) return item;
                changed = true;
                return mergeItemUpdate(item, fresh);
            });
            return changed ? next : list;
        };

        setResults((prev) => patchList(prev));
        catalogCacheRef.current = patchList(catalogCacheRef.current);
    }, []);

    const { isItemPreparing } = useItemPreparation(filteredResults, handlePreparationItemsUpdated);

    const focusElementWithGamepad = useCallback((el) => {
        if (!el) return;
        document.querySelectorAll('.gamepad-focus').forEach((node) => node.classList.remove('gamepad-focus'));
        if (el.tagName !== 'INPUT') {
            el.classList.add('gamepad-focus');
        }
        el.focus({ preventScroll: true });
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, []);

    const handleClearSearch = () => {
        lastResolvedQueryRef.current = null;
        setQuery('');
        setResults([]);
        setHasSearched(false);
        setLastClickedItemId(null);
        resetSearchSession();
        if (inputRef.current) {
            inputRef.current.focus();
        }
    };

    const handleCardClick = (item) => {
        const currentSession = getSearchSession(resolvedUserId, serverUrl);
        currentSession.query = query;
        currentSession.scopeFilter = scopeFilter;
        currentSession.results = results;
        currentSession.hasSearched = hasSearched;
        currentSession.scrollTop = containerRef.current ? containerRef.current.scrollTop : 0;
        currentSession.lastClickedItemId = item?.Id || null;
        currentSession.catalogCache = catalogCacheRef.current;
        currentSession.isReturningFromDetails = true;
        setLastClickedItemId(item?.Id || null);
        if (handleSelectItem) {
            handleSelectItem(item);
        }
    };

    const handleTogglePlayed = async (e, item) => {
        e.preventDefault();
        e.stopPropagation();
        const currentlyPlayed = Boolean(item.UserData?.Played);
        const nextPlayed = !currentlyPlayed;
        const currentPositionTicks = item.UserData?.PlaybackPositionTicks || 0;
        const currentPercentage = item.UserData?.PlayedPercentage || 0;

        const updateItemUserData = (list) =>
            list.map((i) =>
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

        setResults((prev) => updateItemUserData(prev));
        catalogCacheRef.current = updateItemUserData(catalogCacheRef.current);

        try {
            const updatedUserData = await toggleItemPlayed(item.Id, currentlyPlayed, resolvedUserId, currentPositionTicks);
            if (updatedUserData) {
                const applyServerUserData = (list) =>
                    list.map((i) =>
                        i.Id === item.Id
                            ? { ...i, UserData: { ...i.UserData, ...updatedUserData } }
                            : i
                    );
                setResults((prev) => applyServerUserData(prev));
                catalogCacheRef.current = applyServerUserData(catalogCacheRef.current);
            }
            if (onUserDataChanged) onUserDataChanged(item.Id, updatedUserData || { Played: nextPlayed, PlaybackPositionTicks: nextPlayed ? 0 : currentPositionTicks });
        } catch (err) {
            console.error('Erro ao alternar assistido na busca:', err);
            const rollbackUserData = (list) =>
                list.map((i) =>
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
            setResults((prev) => rollbackUserData(prev));
            catalogCacheRef.current = rollbackUserData(catalogCacheRef.current);
        }
    };

    useEffect(() => {
        const handleWindowKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                handleCloseSearch();
                return;
            }

            const root = containerRef.current;
            if (!root) return;
            const active = document.activeElement;

            if (active === inputRef.current) {
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    const targetFilter =
                        root.querySelector('[data-search-filter-active="true"]') ||
                        root.querySelector('[data-search-filter="true"]');
                    if (targetFilter) {
                        inputRef.current.blur();
                        focusElementWithGamepad(targetFilter);
                    }
                }
                return;
            }

            const topbarRow = active?.closest?.('[data-gamepad-row="search-topbar"]');
            const filtersRow = active?.closest?.('[data-gamepad-row="search-filters"]');
            const isCard = active?.hasAttribute?.('data-search-card');

            if (topbarRow) {
                if (e.key === 'ArrowRight' && active !== inputRef.current) {
                    e.preventDefault();
                    focusElementWithGamepad(inputRef.current);
                } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    const targetFilter =
                        root.querySelector('[data-search-filter-active="true"]') ||
                        root.querySelector('[data-search-filter="true"]');
                    if (targetFilter) focusElementWithGamepad(targetFilter);
                }
                return;
            }

            if (filtersRow) {
                const pills = Array.from(filtersRow.querySelectorAll('[data-search-filter="true"]'));
                const idx = pills.indexOf(active);

                if (e.key === 'ArrowRight' && idx >= 0 && idx < pills.length - 1) {
                    e.preventDefault();
                    focusElementWithGamepad(pills[idx + 1]);
                } else if (e.key === 'ArrowLeft' && idx > 0) {
                    e.preventDefault();
                    focusElementWithGamepad(pills[idx - 1]);
                } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    if (inputRef.current) focusElementWithGamepad(inputRef.current);
                } else if (e.key === 'ArrowDown') {
                    const firstCard = root.querySelector('[data-search-card="true"]');
                    if (firstCard) {
                        e.preventDefault();
                        focusElementWithGamepad(firstCard);
                    }
                }
                return;
            }

            if (isCard) {
                const cards = Array.from(root.querySelectorAll('[data-search-card="true"]'));
                const idx = cards.indexOf(active);
                if (idx === -1) return;

                const activeRect = active.getBoundingClientRect();
                const activeCenterY = activeRect.top + activeRect.height / 2;
                const firstRowCards = cards.filter((c) => {
                    const r = c.getBoundingClientRect();
                    const firstR = cards[0].getBoundingClientRect();
                    return Math.abs(r.top + r.height / 2 - (firstR.top + firstR.height / 2)) < firstR.height * 0.45;
                });
                const cols = Math.max(1, firstRowCards.length);

                if (e.key === 'ArrowRight' && idx < cards.length - 1) {
                    e.preventDefault();
                    focusElementWithGamepad(cards[idx + 1]);
                } else if (e.key === 'ArrowLeft' && idx > 0) {
                    e.preventDefault();
                    focusElementWithGamepad(cards[idx - 1]);
                } else if (e.key === 'ArrowDown') {
                    const nextIdx = Math.min(cards.length - 1, idx + cols);
                    if (nextIdx !== idx) {
                        e.preventDefault();
                        focusElementWithGamepad(cards[nextIdx]);
                    }
                } else if (e.key === 'ArrowUp') {
                    const isFirstRow =
                        firstRowCards.includes(active) ||
                        Math.abs(
                            activeCenterY -
                                (cards[0].getBoundingClientRect().top + cards[0].getBoundingClientRect().height / 2)
                        ) <
                            activeRect.height * 0.45;
                    if (isFirstRow) {
                        e.preventDefault();
                        const targetFilter =
                            root.querySelector('[data-search-filter-active="true"]') ||
                            root.querySelector('[data-search-filter="true"]');
                        if (targetFilter) focusElementWithGamepad(targetFilter);
                    } else {
                        const prevIdx = Math.max(0, idx - cols);
                        e.preventDefault();
                        focusElementWithGamepad(cards[prevIdx]);
                    }
                }
            }
        };

        window.addEventListener('keydown', handleWindowKeyDown);
        return () => window.removeEventListener('keydown', handleWindowKeyDown);
    }, [handleCloseSearch, focusElementWithGamepad]);

    return (
        <div
            ref={containerRef}
            data-gamepad-scope="search-screen"
            className={`fixed inset-0 z-[100] overflow-y-auto overflow-x-hidden bg-black bg-[radial-gradient(ellipse_at_top,rgba(255,255,255,0.03),transparent_60%)] text-white px-12 pt-10 pb-20 select-none ${
                restoredOnMountRef.current ? '' : 'animate-fade-in'
            }`}
        >
            {/* Cabeçalho de Pesquisa Superior */}
            <div
                data-gamepad-row="search-topbar"
                className="flex items-center gap-4 max-w-4xl mx-auto"
            >
                <button
                    type="button"
                    data-gamepad-back="true"
                    onClick={handleCloseSearch}
                    title="Voltar (ESC)"
                    className="w-12 h-12 rounded-full lype-glass-pill flex items-center justify-center transition-all hover:scale-105 active:scale-95 shrink-0 cursor-pointer outline-none"
                >
                    <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                    </svg>
                </button>

                <div className="relative flex-1">
                    <svg
                        className="w-5 h-5 text-white/45 absolute left-5 top-1/2 -translate-y-1/2 pointer-events-none z-10"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        viewBox="0 0 24 24"
                    >
                        <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                    </svg>

                    <input
                        ref={inputRef}
                        type="text"
                        data-search-input="true"
                        value={query}
                        onChange={(e) => {
                            setQuery(e.target.value);
                            setLastClickedItemId(null);
                        }}
                        placeholder="Pesquisar filmes e séries..."
                        className="w-full lype-glass-bar focus:border-white/45 rounded-full pl-14 pr-12 py-3.5 text-lg text-white placeholder-white/35 outline-none transition-all select-text"
                    />

                    {query && (
                        <button
                            type="button"
                            onClick={handleClearSearch}
                            title="Limpar busca"
                            className="absolute right-4 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-white/15 hover:bg-white/30 flex items-center justify-center text-white/70 hover:text-white transition cursor-pointer outline-none"
                        >
                            ✕
                        </button>
                    )}
                </div>
            </div>

            {/* Pílulas de Escopo da Busca (Apenas Categoria: Todos, Filmes, Séries) */}
            <div
                data-gamepad-row="search-filters"
                className="flex items-center justify-center gap-3 mt-6 mb-10"
            >
                {SCOPE_OPTIONS.map((option) => {
                    const isActive = scopeFilter === option.id;
                    return (
                        <button
                            key={option.id}
                            type="button"
                            data-search-filter="true"
                            data-search-filter-active={isActive ? 'true' : undefined}
                            onClick={() => {
                                setScopeFilter(option.id);
                                setLastClickedItemId(null);
                            }}
                            className={`px-6 py-2 rounded-full text-sm font-semibold transition-all duration-200 cursor-pointer border outline-none ${
                                isActive
                                    ? 'bg-white text-black border-white shadow-md scale-105'
                                    : 'lype-glass-pill text-white/75 hover:text-white'
                            }`}
                        >
                            {option.label}
                        </button>
                    );
                })}
            </div>

            {/* Área de Resultados: só aparece quando há termo digitado */}
            {trimmedQuery.length > 0 && (
                <div className="w-full">
                    {loading ? (
                        <div className="flex justify-center py-20">
                            <div className="w-9 h-9 border-3 border-white/20 border-t-white rounded-full animate-spin" />
                        </div>
                    ) : filteredResults.length > 0 ? (
                        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-6">
                            {filteredResults.map((item, idx) => {
                                const imgUrl = getItemImageUrl(item, { type: 'Primary', preset: 'poster' });
                                const alreadyLoaded = isImageLoaded(imgUrl);
                                const isAutofocus = lastClickedItemId
                                    ? item.Id === lastClickedItemId
                                    : idx === 0;
                                const savedScrollTop = restoredOnMountRef.current ? session.scrollTop || 0 : 0;
                                const estimatedRow = Math.floor(savedScrollTop / 280);
                                const startVisibleIdx = Math.max(0, (estimatedRow - 1) * 7);
                                const endVisibleIdx = (estimatedRow + 4) * 7;
                                const isNearViewport =
                                    savedScrollTop > 0
                                        ? idx >= startVisibleIdx && idx <= endVisibleIdx
                                        : idx < 14;

                                return (
                                    <div
                                        key={item.Id}
                                        className="relative aspect-[2/3] group"
                                    >
                                        <button
                                            type="button"
                                            data-search-card="true"
                                            data-search-card-id={item.Id}
                                            data-gamepad-autofocus={isAutofocus ? 'true' : undefined}
                                            onClick={() => handleCardClick(item)}
                                            className="gamepad-card box-border relative w-full h-full rounded-xl overflow-hidden bg-neutral-900 outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:border-white border-2 border-transparent group-hover:border-white shadow-lg cursor-pointer block p-0"
                                        >
                                            <PosterArtwork
                                                item={item}
                                                src={imgUrl}
                                                alt={item.Name}
                                                loading={alreadyLoaded || isNearViewport ? 'eager' : 'lazy'}
                                                decoding={alreadyLoaded ? 'sync' : 'async'}
                                                onLoad={() => markImageLoaded(imgUrl)}
                                                isPreparing={isItemPreparing(item)}
                                            />
                                        </button>

                                        <CardActionsOverlay
                                            item={item}
                                            showPlayed={item.Type === 'Movie'}
                                            isWatched={Boolean(item.UserData?.Played)}
                                            onTogglePlayed={handleTogglePlayed}
                                            showMyList={item.Type === 'Movie' || item.Type === 'Series'}
                                            isSaved={isSaved(item)}
                                            onToggleMyList={toggleMyList}
                                        />
                                    </div>
                                );
                            })}
                        </div>
                    ) : (
                        hasSearched && (
                            <div className="text-center py-20">
                                <p className="text-white/50 text-lg font-medium">
                                    Nenhum resultado encontrado para "{trimmedQuery}"
                                </p>
                            </div>
                        )
                    )}
                </div>
            )}
        </div>
    );
}
