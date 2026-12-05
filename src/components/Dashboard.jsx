// src/components/Dashboard.jsx
import { useEffect, useLayoutEffect, useState, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { fetchWithAuth, flushPendingPlaybackSync, toggleItemPlayed, getServerUrl, logoutAndClearSession, IMAGE_FIELDS, PREPARATION_FIELDS } from '../api/jellyfin';
import {
  startPreparationMonitor,
  stopPreparationMonitor,
  resetPreparationTracker,
  subscribeItemUpdates,
  mergeItemUpdate,
} from '../api/itemPreparation';
import { loadCriticallyAcclaimedMovies, loadRotatingGenreRows, loadBottomHomeRows } from '../api/homeRows';
import { updateMyListItemUserData } from '../api/myList';
import MediaRow from './MediaRow';
import MovieNightRow from './MovieNightRow';
import HeroBanner from './HeroBanner';
import DetailsScreen from './DetailsScreen';
import SearchScreen, { resetSearchSession, patchSearchSessionItem } from './SearchScreen';
import CatalogView, { resetCatalogScroll, invalidateCatalogCache, patchCachedCatalogItems, getCachedCatalogItems } from './CatalogView';
import MyListView from './MyListView';
import ControlPanel from './ControlPanel';
import IntegrationsScreen from './IntegrationsScreen';
import RouletteScreen, { resetRouletteSession } from './RouletteScreen';
import useGamepadNavigation, { clearGamepadFocus } from '../hooks/useGamepadNavigation';

// Embaralha um array de forma aleatória (algoritmo Fisher-Yates)
function shuffleArray(array) {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Helper para aplicar atualização imutável de itens dentro das fileiras rotativas de gênero
function updateGenreRowsList(rows, listUpdater) {
  let hasChanged = false;
  const nextRows = rows.map((row) => {
    const nextItems = listUpdater(row.items);
    if (nextItems !== row.items) {
      hasChanged = true;
      return { ...row, items: nextItems };
    }
    return row;
  });
  return hasChanged ? nextRows : rows;
}

const MAIN_TABS = ['home', 'movies', 'series'];

// Estado de sessão em memória para as fileiras da Página Inicial
const homeSessionState = {
  isInitialized: false,
  userId: null,
  serverUrl: null,
  heroItems: [],
  criticallyAcclaimedMovies: [],
  genreRows: [],
  movieNightMovies: [],
  movieNightIndex: 0,
  rediscoverMovies: [],
};

export function resetHomeRecommendationsSession() {
  resetRouletteSession();
  resetPreparationTracker();
  resetSearchSession();
  homeSessionState.isInitialized = false;
  homeSessionState.userId = null;
  homeSessionState.serverUrl = null;
  homeSessionState.heroItems = [];
  homeSessionState.criticallyAcclaimedMovies = [];
  homeSessionState.genreRows = [];
  homeSessionState.movieNightMovies = [];
  homeSessionState.movieNightIndex = 0;
  homeSessionState.rediscoverMovies = [];
}

export default function Dashboard() {
  const userId = localStorage.getItem('jellyfin_user_id');
  const serverUrl = getServerUrl();

  if (
    (homeSessionState.userId && userId && homeSessionState.userId !== userId) ||
    (homeSessionState.serverUrl && serverUrl && homeSessionState.serverUrl !== serverUrl)
  ) {
    resetHomeRecommendationsSession();
  }

  const [resumeItems, setResumeItems] = useState([]);
  const [heroItems, setHeroItems] = useState(() => homeSessionState.heroItems || []);
  const [criticallyAcclaimedMovies, setCriticallyAcclaimedMovies] = useState(
    () => homeSessionState.criticallyAcclaimedMovies || []
  );
  const [genreRows, setGenreRows] = useState(() => homeSessionState.genreRows || []);
  const [movieNightMovies, setMovieNightMovies] = useState(
    () => homeSessionState.movieNightMovies || []
  );
  const [movieNightIndex, setMovieNightIndex] = useState(
    () => homeSessionState.movieNightIndex || 0
  );
  const [rediscoverMovies, setRediscoverMovies] = useState(
    () => homeSessionState.rediscoverMovies || []
  );
  
  const [selectedItem, setSelectedItem] = useState(null);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('home');

  const homeScrollPosRef = useRef(0);
  const previousTabRef = useRef('home');
  const isReturningFromDetailsRef = useRef(false);
  const hasPlaybackOrDataChangedRef = useRef(false);
  const sidebarTriggerRef = useRef(null);
  const wasSidebarOpenRef = useRef(false);

  const handleToggleFullscreen = async () => {
    try {
      await invoke('toggle_fullscreen');
    } catch (err) {
      console.error("Erro ao alternar tela cheia:", err);
    }
  };

  // Escutador global para a tecla F11 em modo de captura
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'F11' || e.code === 'F11') {
        e.preventDefault();
        e.stopPropagation();
        handleToggleFullscreen();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, []);

  const loadResumeItems = useCallback(() => {
    return fetchWithAuth(`/Users/${userId}/Items/Resume?Limit=12&MediaTypes=Video&Fields=PrimaryImageAspectRatio,Overview,RunTimeTicks,ProductionYear,Genres,OfficialRating,UserData,SeriesId,ParentBackdropItemId,${IMAGE_FIELDS}&_t=${Date.now()}`)
      .then(data => {
        const items = data && Array.isArray(data.Items) ? data.Items : [];
        if (data && data.Items) setResumeItems(items);
        return items;
      })
      .catch(err => {
        console.error("Erro ao buscar Resume:", err);
        return [];
      });
  }, [userId]);

  const loadAllCatalogRows = useCallback((force = false, resumePromise = null) => {
    if (homeSessionState.isInitialized && !force) {
      setHeroItems(homeSessionState.heroItems);
      setCriticallyAcclaimedMovies(homeSessionState.criticallyAcclaimedMovies);
      setGenreRows(homeSessionState.genreRows);
      setMovieNightMovies(homeSessionState.movieNightMovies);
      setMovieNightIndex(homeSessionState.movieNightIndex || 0);
      setRediscoverMovies(homeSessionState.rediscoverMovies);
      return;
    }

    const ts = Date.now();

    // Busca filmes aleatórios para o HeroBanner a cada inicialização de sessão
    const heroPromise = fetchWithAuth(`/Users/${userId}/Items?Recursive=true&IncludeItemTypes=Movie&Filters=IsNotFolder&SortBy=Random&Limit=20&Fields=PrimaryImageAspectRatio,Overview,BackdropImageTags,RunTimeTicks,ProductionYear,Genres,OfficialRating,UserData,${PREPARATION_FIELDS},${IMAGE_FIELDS}&_t=${ts}`)
      .then(data => {
        if (data && Array.isArray(data.Items)) {
          const withBackdrop = data.Items.filter(item => item.BackdropImageTags && item.BackdropImageTags.length > 0);
          const pool = withBackdrop.length >= 5 ? withBackdrop : data.Items;
          const selected = shuffleArray(pool).slice(0, 5);
          homeSessionState.heroItems = selected;
          setHeroItems(selected);
          return selected;
        }
        return [];
      })
      .catch(err => {
        console.error("Erro ao buscar destaques do HeroBanner:", err);
        return [];
      });

    // Filmes aclamados pela crítica (cache OMDb Tomatometer + CriticRating do Jellyfin)
    const acclaimedPromise = loadCriticallyAcclaimedMovies(userId, ts, { serverUrl })
      .then(({ items, fallbackMovies }) => {
        homeSessionState.criticallyAcclaimedMovies = items;
        setCriticallyAcclaimedMovies(items);
        return { items, fallbackMovies };
      })
      .catch(err => {
        console.error("Erro ao carregar Filmes aclamados pela crítica:", err);
        return { items: [], fallbackMovies: [] };
      });

    // Quatro fileiras rotativas de filmes por gênero real da biblioteca
    const cachedMovies = getCachedCatalogItems('Movie', userId, serverUrl);
    const genreRowsPromise = acclaimedPromise
      .then(({ items: acclaimedItems, fallbackMovies }) => {
        const initialUsedIds = acclaimedItems.map((i) => i.Id).filter(Boolean);
        return loadRotatingGenreRows(userId, serverUrl, ts, {
          cachedMovies,
          fallbackMovies,
          initialUsedIds,
        });
      })
      .then((rows) => {
        homeSessionState.genreRows = rows;
        setGenreRows(rows);
        return rows;
      })
      .catch(err => {
        console.error("Erro ao carregar fileiras rotativas por gênero:", err);
        return [];
      });

    // Fileiras inferiores: "Noite de cinema" e "Redescubra sua biblioteca"
    Promise.all([
      resumePromise || Promise.resolve([]),
      heroPromise,
      acclaimedPromise,
      genreRowsPromise,
    ])
      .then(([currentResume, currentHero, acclaimedResult, currentGenreRows]) => {
        const excludedIds = new Set();
        for (const item of currentResume || []) {
          if (item?.Id) excludedIds.add(item.Id);
          if (item?.SeriesId) excludedIds.add(item.SeriesId);
        }
        for (const item of currentHero || []) {
          if (item?.Id) excludedIds.add(item.Id);
        }
        for (const item of acclaimedResult?.items || []) {
          if (item?.Id) excludedIds.add(item.Id);
        }
        for (const row of currentGenreRows || []) {
          for (const item of row?.items || []) {
            if (item?.Id) excludedIds.add(item.Id);
          }
        }

        const catalogMovies =
          Array.isArray(acclaimedResult?.fallbackMovies) && acclaimedResult.fallbackMovies.length > 0
            ? acclaimedResult.fallbackMovies
            : cachedMovies || [];

        return loadBottomHomeRows(userId, serverUrl, ts, {
          catalogMovies,
          excludedIds: Array.from(excludedIds),
        });
      })
      .then(({ movieNightItems, rediscoverItems }) => {
        homeSessionState.movieNightMovies = movieNightItems;
        homeSessionState.movieNightIndex = 0;
        homeSessionState.rediscoverMovies = rediscoverItems;
        setMovieNightMovies(movieNightItems);
        setMovieNightIndex(0);
        setRediscoverMovies(rediscoverItems);
      })
      .catch(err => console.error("Erro ao carregar fileiras inferiores da Home:", err));

    homeSessionState.isInitialized = true;
    homeSessionState.userId = userId;
    homeSessionState.serverUrl = serverUrl;
  }, [userId, serverUrl]);

  // Atualiza pontualmente um item alterado (imagens ou metadados) preservando a seleção e ordenação
  const updateHomeItem = useCallback(
    async (itemId, updatedData = null) => {
      if (!itemId || !userId) return;

      try {
        let freshItem = updatedData;
        if (!freshItem || !freshItem.ImageTags || !Array.isArray(freshItem.BackdropImageTags)) {
          const fetched = await fetchWithAuth(
            `/Users/${userId}/Items/${itemId}?Fields=PrimaryImageAspectRatio,Overview,BackdropImageTags,RunTimeTicks,ProductionYear,Genres,OfficialRating,UserData,${IMAGE_FIELDS}&_t=${Date.now()}`
          );
          if (fetched && fetched.Id) {
            freshItem = fetched;
          }
        }

        if (!freshItem || !freshItem.Id) return;

        const updateList = (list) => {
          let hasMatch = false;
          const nextList = list.map((item) => {
            if (item.Id === itemId) {
              hasMatch = true;
              return {
                ...item,
                ...freshItem,
                ImageTags: freshItem.ImageTags || item.ImageTags,
                BackdropImageTags: Array.isArray(freshItem.BackdropImageTags)
                  ? freshItem.BackdropImageTags
                  : item.BackdropImageTags,
                UserData: freshItem.UserData || item.UserData,
              };
            }
            return item;
          });
          return hasMatch ? nextList : list;
        };

        setHeroItems((prev) => {
          const next = updateList(prev);
          homeSessionState.heroItems = next;
          return next;
        });

        setCriticallyAcclaimedMovies((prev) => {
          const next = updateList(prev);
          homeSessionState.criticallyAcclaimedMovies = next;
          return next;
        });

        setGenreRows((prev) => {
          const next = updateGenreRowsList(prev, updateList);
          homeSessionState.genreRows = next;
          return next;
        });

        setMovieNightMovies((prev) => {
          const next = updateList(prev);
          homeSessionState.movieNightMovies = next;
          return next;
        });

        setRediscoverMovies((prev) => {
          const next = updateList(prev);
          homeSessionState.rediscoverMovies = next;
          return next;
        });

        setResumeItems((prev) => updateList(prev));
      } catch (err) {
        console.error('Erro ao atualizar item nas recomendações da Home:', err);
      }
    },
    [userId]
  );

  const handleImagesChanged = useCallback(
    (changedItemId, updatedData) => {
      hasPlaybackOrDataChangedRef.current = true;
      invalidateCatalogCache();
      loadResumeItems();
      const targetId = changedItemId || selectedItem?.Id;
      if (targetId) {
        updateHomeItem(targetId, updatedData);
        if (updatedData) {
          patchSearchSessionItem(targetId, (item) => ({
            ...item,
            ...updatedData,
            ImageTags: updatedData.ImageTags || item.ImageTags,
            BackdropImageTags: Array.isArray(updatedData.BackdropImageTags)
              ? updatedData.BackdropImageTags
              : item.BackdropImageTags,
            UserData: updatedData.UserData || item.UserData,
          }));
        }
      }
    },
    [loadResumeItems, selectedItem, updateHomeItem]
  );

  const handleUserDataChanged = useCallback(
    (changedItemId, updatedUserData) => {
      hasPlaybackOrDataChangedRef.current = true;
      invalidateCatalogCache();
      loadResumeItems();

      const targetId = changedItemId || selectedItem?.Id;
      if (targetId && updatedUserData) {
        updateMyListItemUserData(targetId, updatedUserData, userId, serverUrl);
        patchSearchSessionItem(targetId, (item) => ({
          ...item,
          UserData: {
            ...item.UserData,
            ...updatedUserData,
          },
        }));

        const updateUserDataList = (list) => {
          let hasMatch = false;
          const nextList = list.map((item) => {
            if (item.Id === targetId) {
              hasMatch = true;
              return {
                ...item,
                UserData: {
                  ...item.UserData,
                  ...updatedUserData,
                },
              };
            }
            return item;
          });
          return hasMatch ? nextList : list;
        };

        setHeroItems((prev) => {
          const next = updateUserDataList(prev);
          homeSessionState.heroItems = next;
          return next;
        });
        setCriticallyAcclaimedMovies((prev) => {
          const next = updateUserDataList(prev);
          homeSessionState.criticallyAcclaimedMovies = next;
          return next;
        });
        setGenreRows((prev) => {
          const next = updateGenreRowsList(prev, updateUserDataList);
          homeSessionState.genreRows = next;
          return next;
        });
        setMovieNightMovies((prev) => {
          const next = updateUserDataList(prev);
          homeSessionState.movieNightMovies = next;
          return next;
        });
        setRediscoverMovies((prev) => {
          const next = updateUserDataList(prev);
          homeSessionState.rediscoverMovies = next;
          return next;
        });
      }
    },
    [loadResumeItems, selectedItem]
  );

  useEffect(() => {
    flushPendingPlaybackSync().finally(() => {
      const resumePromise = loadResumeItems();
      loadAllCatalogRows(false, resumePromise);
    });
  }, [loadResumeItems, loadAllCatalogRows]);

  // Monitora eventos WebSocket do Jellyfin (RefreshProgress / LibraryChanged) e atualiza apenas itens afetados
  useEffect(() => {
    if (!userId || !serverUrl) return;
    const token = localStorage.getItem('jellyfin_token');
    startPreparationMonitor({ userId, serverUrl, token });

    const unsubscribe = subscribeItemUpdates((updatedItems) => {
      if (!Array.isArray(updatedItems) || updatedItems.length === 0) return;
      patchCachedCatalogItems(updatedItems);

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

      setHeroItems((prev) => {
        const next = patchList(prev);
        homeSessionState.heroItems = next;
        return next;
      });
      setCriticallyAcclaimedMovies((prev) => {
        const next = patchList(prev);
        homeSessionState.criticallyAcclaimedMovies = next;
        return next;
      });
      setGenreRows((prev) => {
        const next = updateGenreRowsList(prev, patchList);
        homeSessionState.genreRows = next;
        return next;
      });
      setMovieNightMovies((prev) => {
        const next = patchList(prev);
        homeSessionState.movieNightMovies = next;
        return next;
      });
      setRediscoverMovies((prev) => {
        const next = patchList(prev);
        homeSessionState.rediscoverMovies = next;
        return next;
      });
      setResumeItems((prev) => patchList(prev));
    });

    return () => {
      unsubscribe();
      stopPreparationMonitor();
    };
  }, [userId, serverUrl]);

  const handleToggleItemPlayed = async (item) => {
    if (!item?.Id) return;
    const currentlyPlayed = Boolean(item.UserData?.Played);
    const nextPlayed = !currentlyPlayed;
    const currentPositionTicks = item.UserData?.PlaybackPositionTicks || 0;
    const currentPercentage = item.UserData?.PlayedPercentage || 0;

    const updateList = (list) =>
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

    setHeroItems((prev) => {
      const next = updateList(prev);
      homeSessionState.heroItems = next;
      return next;
    });
    setCriticallyAcclaimedMovies((prev) => {
      const next = updateList(prev);
      homeSessionState.criticallyAcclaimedMovies = next;
      return next;
    });
    setGenreRows((prev) => {
      const next = updateGenreRowsList(prev, updateList);
      homeSessionState.genreRows = next;
      return next;
    });
    setMovieNightMovies((prev) => {
      const next = updateList(prev);
      homeSessionState.movieNightMovies = next;
      return next;
    });
    setRediscoverMovies((prev) => {
      const next = updateList(prev);
      homeSessionState.rediscoverMovies = next;
      return next;
    });

    if (nextPlayed) {
      setResumeItems((prev) => prev.filter((i) => i.Id !== item.Id));
    } else {
      setResumeItems((prev) => updateList(prev));
    }

    updateMyListItemUserData(
      item.Id,
      {
        Played: nextPlayed,
        PlaybackPositionTicks: nextPlayed ? 0 : (item.UserData?.PlaybackPositionTicks ?? currentPositionTicks),
        PlayedPercentage: nextPlayed ? 0 : (item.UserData?.PlayedPercentage ?? currentPercentage),
      },
      userId,
      serverUrl
    );

    try {
      const updatedUserData = await toggleItemPlayed(item.Id, currentlyPlayed, userId, currentPositionTicks);
      if (updatedUserData) {
        const applyServerData = (list) =>
          list.map((i) =>
            i.Id === item.Id
              ? { ...i, UserData: { ...i.UserData, ...updatedUserData } }
              : i
          );
        setHeroItems((prev) => {
          const next = applyServerData(prev);
          homeSessionState.heroItems = next;
          return next;
        });
        setCriticallyAcclaimedMovies((prev) => {
          const next = applyServerData(prev);
          homeSessionState.criticallyAcclaimedMovies = next;
          return next;
        });
        setGenreRows((prev) => {
          const next = updateGenreRowsList(prev, applyServerData);
          homeSessionState.genreRows = next;
          return next;
        });
        setMovieNightMovies((prev) => {
          const next = applyServerData(prev);
          homeSessionState.movieNightMovies = next;
          return next;
        });
        setRediscoverMovies((prev) => {
          const next = applyServerData(prev);
          homeSessionState.rediscoverMovies = next;
          return next;
        });
        setResumeItems((prev) => applyServerData(prev));
      }
      loadResumeItems();
      invalidateCatalogCache();
    } catch (err) {
      console.error('Erro ao alternar assistido no Dashboard:', err);
      const rollbackList = (list) =>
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
      setHeroItems((prev) => {
        const next = rollbackList(prev);
        homeSessionState.heroItems = next;
        return next;
      });
      setCriticallyAcclaimedMovies((prev) => {
        const next = rollbackList(prev);
        homeSessionState.criticallyAcclaimedMovies = next;
        return next;
      });
      setGenreRows((prev) => {
        const next = updateGenreRowsList(prev, rollbackList);
        homeSessionState.genreRows = next;
        return next;
      });
      setMovieNightMovies((prev) => {
        const next = rollbackList(prev);
        homeSessionState.movieNightMovies = next;
        return next;
      });
      setRediscoverMovies((prev) => {
        const next = rollbackList(prev);
        homeSessionState.rediscoverMovies = next;
        return next;
      });
      loadResumeItems();
    }
  };

  const handleOpenItem = useCallback((item) => {
    if (activeTab === 'home' && !isSearchOpen) {
      homeScrollPosRef.current = window.scrollY;
      isReturningFromDetailsRef.current = true;
    }
    hasPlaybackOrDataChangedRef.current = false;
    setSelectedItem(item);
  }, [activeTab, isSearchOpen]);

  const handleSelectNav = useCallback((tab) => {
    if (tab === activeTab) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      setIsSidebarOpen(false);
      return;
    }
    if (tab === 'roulette' && activeTab !== 'roulette') {
      previousTabRef.current = activeTab;
    }
    homeScrollPosRef.current = 0;
    isReturningFromDetailsRef.current = false;
    resetCatalogScroll('Movie');
    resetCatalogScroll('Series');
    setActiveTab(tab);
    setIsSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [activeTab]);

  // Acompanha a posição vertical do scroll na Página Inicial durante a navegação
  useEffect(() => {
    if (activeTab !== 'home' || selectedItem || isSearchOpen) return;

    const handleScroll = () => {
      homeScrollPosRef.current = window.scrollY;
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
    };
  }, [activeTab, selectedItem, isSearchOpen]);

  // Restaura a posição vertical do scroll na Página Inicial ao retornar dos detalhes
  useLayoutEffect(() => {
    if (!selectedItem && !isSearchOpen && activeTab === 'home' && isReturningFromDetailsRef.current) {
      const savedY = homeScrollPosRef.current;
      if (typeof savedY === 'number' && savedY > 0) {
        window.scrollTo({ top: savedY, behavior: 'instant' });
        const rafId1 = requestAnimationFrame(() => {
          window.scrollTo({ top: savedY, behavior: 'instant' });
          requestAnimationFrame(() => {
            window.scrollTo({ top: savedY, behavior: 'instant' });
          });
        });
        isReturningFromDetailsRef.current = false;
        return () => cancelAnimationFrame(rafId1);
      } else {
        isReturningFromDetailsRef.current = false;
      }
    }
  }, [selectedItem, isSearchOpen, activeTab]);

  // Callbacks globais do Controle Xbox (Gamepad API)
  const handleGamepadBack = useCallback(() => {
    if (selectedItem) {
      window.dispatchEvent(new CustomEvent('lypeflix-gamepad-back', { cancelable: true }));
      return;
    }
    if (isSearchOpen) {
      resetSearchSession();
      setIsSearchOpen(false);
      return;
    }
    if (isSidebarOpen) {
      setIsSidebarOpen(false);
      return;
    }
    if (activeTab === 'roulette') {
      handleSelectNav(previousTabRef.current || 'home');
      return;
    }
    if (activeTab !== 'home') {
      handleSelectNav('home');
    }
  }, [selectedItem, isSearchOpen, isSidebarOpen, activeTab, handleSelectNav]);

  const handleGamepadOpenSearch = useCallback(() => {
    setIsSidebarOpen(false);
    if (selectedItem) {
      setSelectedItem(null);
      setIsSearchOpen(true);
      return;
    }
    setIsSearchOpen((prev) => {
      if (prev) {
        resetSearchSession();
        return false;
      }
      return true;
    });
  }, [selectedItem]);

  const handleGamepadCycleTab = useCallback(
    (dir) => {
      if (selectedItem || isSearchOpen) return;
      const curIdx = MAIN_TABS.indexOf(activeTab);
      const baseIdx = curIdx === -1 ? 0 : curIdx;
      const nextIdx = (baseIdx + dir + MAIN_TABS.length) % MAIN_TABS.length;
      handleSelectNav(MAIN_TABS[nextIdx]);
    },
    [selectedItem, isSearchOpen, activeTab, handleSelectNav]
  );

  useGamepadNavigation({
    enabled: true,
    onBack: handleGamepadBack,
    onOpenSearch: handleGamepadOpenSearch,
    onCycleTab: handleGamepadCycleTab,
  });

  const carouselItems = heroItems.length > 0 ? heroItems : criticallyAcclaimedMovies.slice(0, 5);

  // Inicia cada tela/aba de forma neutra (sem seleção fantasma); o destaque só aparece quando houver navegação real
  useEffect(() => {
    clearGamepadFocus();
  }, [activeTab, isSidebarOpen, isSearchOpen, selectedItem]);

  // Fecha o menu lateral com Escape e restaura foco ao botão de abertura ao fechar
  useEffect(() => {
    if (isSidebarOpen) {
      wasSidebarOpenRef.current = true;
      const handleSidebarEscape = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setIsSidebarOpen(false);
        }
      };
      window.addEventListener('keydown', handleSidebarEscape, true);
      return () => window.removeEventListener('keydown', handleSidebarEscape, true);
    }

    if (wasSidebarOpenRef.current) {
      wasSidebarOpenRef.current = false;
      if (!selectedItem && !isSearchOpen) {
        sidebarTriggerRef.current?.focus({ preventScroll: true });
      }
    }
  }, [isSidebarOpen, selectedItem, isSearchOpen]);

  if (selectedItem) {
    return (
      <DetailsScreen 
        item={selectedItem} 
        onBack={() => {
          setSelectedItem(null); 
          if (hasPlaybackOrDataChangedRef.current) {
            hasPlaybackOrDataChangedRef.current = false;
            loadResumeItems();
          }
        }} 
        onHome={() => {
          isReturningFromDetailsRef.current = false;
          homeScrollPosRef.current = 0;
          resetCatalogScroll('Movie');
          resetCatalogScroll('Series');
          resetSearchSession();
          setSelectedItem(null);
          setIsSearchOpen(false);
          setActiveTab('home');
          window.scrollTo({ top: 0, behavior: 'smooth' });
          if (hasPlaybackOrDataChangedRef.current) {
            hasPlaybackOrDataChangedRef.current = false;
            loadResumeItems();
          }
        }}
        onImagesChanged={handleImagesChanged}
        onUserDataChanged={handleUserDataChanged}
      />
    );
  }

  if (isSearchOpen) {
    return (
      <SearchScreen
        userId={userId}
        onBack={() => {
          resetSearchSession();
          setIsSearchOpen(false);
        }}
        onItemClick={(item) => {
          handleOpenItem(item);
        }}
        onUserDataChanged={handleUserDataChanged}
      />
    );
  }

  return (
    <div
      data-gamepad-scope="dashboard"
      className="min-h-screen bg-black text-white overflow-y-auto overflow-x-hidden font-sans"
    >
      
      {/* MENU LATERAL FLUTUANTE (SIDEBAR DRAWER) */}
      {isSidebarOpen && (
        <div
          onClick={() => setIsSidebarOpen(false)}
          className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-sm animate-in fade-in duration-200"
        />
      )}

      <aside
        aria-label="Menu principal"
        data-gamepad-scope={isSidebarOpen ? 'sidebar' : undefined}
        data-gamepad-ignore={!isSidebarOpen ? 'true' : undefined}
        className={`fixed top-3 bottom-3 left-3 sm:top-4 sm:bottom-4 sm:left-4 z-[70] w-[min(17.5rem,calc(100vw-1.5rem))] sm:w-72 rounded-2xl lype-glass-drawer !bg-[linear-gradient(180deg,rgba(18,18,24,0.68)_0%,rgba(8,8,12,0.78)_100%)] !backdrop-blur-2xl !border !border-white/[0.12] !shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12),0_20px_56px_rgba(0,0,0,0.85)] transform transition-transform duration-250 ease-out flex flex-col overflow-hidden select-none ${
          isSidebarOpen ? 'translate-x-0' : '-translate-x-[calc(100%+1.5rem)] pointer-events-none'
        }`}
      >
        {/* Cabeçalho do Menu Lateral */}
        <div className="px-5 pt-5 pb-3 flex items-center justify-between shrink-0">
          <span className="text-xl font-extrabold tracking-tight text-white">
            LypeFlix
          </span>
          <button
            type="button"
            tabIndex={isSidebarOpen ? 0 : -1}
            onClick={() => setIsSidebarOpen(false)}
            title="Fechar menu"
            aria-label="Fechar menu"
            className="!p-0 w-9 h-9 rounded-full lype-glass-pill flex items-center justify-center text-white/80 hover:text-white focus-visible:!bg-white focus-visible:!text-black [&[data-gamepad-focused='true']]:!bg-white [&[data-gamepad-focused='true']]:!text-black transition-colors cursor-pointer outline-none shrink-0"
          >
            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Corpo rolável com navegação principal, secundária e ações de rodapé */}
        <div
          data-gamepad-scroll-container="true"
          className="flex-1 min-h-0 overflow-y-auto px-3 pb-4 pt-2 flex flex-col justify-between gap-6"
        >
          <div className="space-y-6">
            {/* Navegação principal */}
            <nav aria-label="Navegação" className="space-y-1">
              {[
                {
                  id: 'home',
                  label: 'Início',
                  icon: (
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.9} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
                  ),
                },
                {
                  id: 'movies',
                  label: 'Filmes',
                  icon: (
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.9} d="M7 4v16M17 4v16M3 8h4m10 0h4M3 12h18M3 16h4m10 0h4M4 20h16a1 1 0 001-1V5a1 1 0 00-1-1H4a1 1 0 00-1 1v14a1 1 0 001 1z" />
                  ),
                },
                {
                  id: 'series',
                  label: 'Séries',
                  icon: (
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.9} d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                  ),
                },
                {
                  id: 'my-list',
                  label: 'Minha lista',
                  icon: (
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.9} d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-4.5L5 21V5z" />
                  ),
                },
                {
                  id: 'roulette',
                  label: 'Roleta',
                  icon: (
                    <>
                      <circle cx="12" cy="12" r="9" strokeWidth={1.9} />
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.9} d="M12 3v4m0 10v4M3 12h4m10 0h4m-2.636-6.364l-2.828 2.828m-7.072 7.072l-2.828 2.828m0-12.728l2.828 2.828m7.072 7.072l2.828 2.828" />
                      <circle cx="12" cy="12" r="2.2" strokeWidth={1.9} />
                    </>
                  ),
                },
              ].map((nav) => (
                <button
                  key={nav.id}
                  type="button"
                  tabIndex={isSidebarOpen ? 0 : -1}
                  onClick={() => handleSelectNav(nav.id)}
                  className="w-full flex items-center gap-3.5 px-3.5 py-2.5 rounded-xl text-sm font-medium !bg-transparent !border-0 !shadow-none text-white/80 hover:!bg-white/[0.08] hover:text-white active:!bg-white/[0.14] focus-visible:!bg-white focus-visible:!text-black [&[data-gamepad-focused='true']]:!bg-white [&[data-gamepad-focused='true']]:!text-black transition-colors cursor-pointer outline-none"
                >
                  <svg className="w-[18px] h-[18px] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    {nav.icon}
                  </svg>
                  <span className="truncate">{nav.label}</span>
                </button>
              ))}
            </nav>

            {/* Navegação secundária (Administração) */}
            <nav aria-label="Administração" className="space-y-1">
              {[
                {
                  id: 'control-panel',
                  label: 'Painel de Controle',
                  icon: (
                    <>
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                    </>
                  ),
                },
                {
                  id: 'integrations',
                  label: 'Integrações',
                  icon: (
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M11 4a2 2 0 114 0v1a1 1 0 001 1h3a1 1 0 011 1v3a1 1 0 01-1 1h-1a2 2 0 100 4h1a1 1 0 011 1v3a1 1 0 01-1 1h-3a1 1 0 01-1-1v-1a2 2 0 10-4 0v1a1 1 0 01-1 1H7a1 1 0 01-1-1v-3a1 1 0 00-1-1H4a2 2 0 110-4h1a1 1 0 001-1V7a1 1 0 011-1h3a1 1 0 001-1V4z" />
                  ),
                },
              ].map((nav) => (
                <button
                  key={nav.id}
                  type="button"
                  tabIndex={isSidebarOpen ? 0 : -1}
                  onClick={() => handleSelectNav(nav.id)}
                  className="w-full flex items-center gap-3.5 px-3.5 py-2.5 rounded-xl text-sm font-medium !bg-transparent !border-0 !shadow-none text-white/65 hover:!bg-white/[0.08] hover:text-white active:!bg-white/[0.14] focus-visible:!bg-white focus-visible:!text-black [&[data-gamepad-focused='true']]:!bg-white [&[data-gamepad-focused='true']]:!text-black transition-colors cursor-pointer outline-none"
                >
                  <svg className="w-[18px] h-[18px] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    {nav.icon}
                  </svg>
                  <span className="truncate">{nav.label}</span>
                </button>
              ))}
            </nav>
          </div>

          {/* Ações inferiores (Tela cheia, Sair da sessão, Sair da aplicação) */}
          <div className="space-y-1 pt-2 shrink-0">
            <button
              type="button"
              tabIndex={isSidebarOpen ? 0 : -1}
              onClick={() => {
                setIsSidebarOpen(false);
                handleToggleFullscreen();
              }}
              className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-medium !bg-transparent !border-0 !shadow-none text-white/75 hover:!bg-white/[0.07] hover:text-white active:!bg-white/[0.12] focus-visible:!bg-white focus-visible:!text-black [&[data-gamepad-focused='true']]:!bg-white [&[data-gamepad-focused='true']]:!text-black transition-colors cursor-pointer outline-none group"
            >
              <span className="flex items-center gap-3.5 min-w-0">
                <svg className="w-[18px] h-[18px] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.9} d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
                </svg>
                <span className="truncate">Tela cheia</span>
              </span>
              <span className="text-xs text-white/40 group-hover:text-white/60 group-focus-visible:text-black/60 shrink-0">
                F11
              </span>
            </button>

            <button
              type="button"
              tabIndex={isSidebarOpen ? 0 : -1}
              onClick={async () => {
                await logoutAndClearSession();
                window.location.reload();
              }}
              className="w-full flex items-center gap-3.5 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-medium !bg-transparent !border-0 !shadow-none text-white/75 hover:!bg-white/[0.07] hover:text-white active:!bg-white/[0.12] focus-visible:!bg-white focus-visible:!text-black [&[data-gamepad-focused='true']]:!bg-white [&[data-gamepad-focused='true']]:!text-black transition-colors cursor-pointer outline-none"
            >
              <svg className="w-[18px] h-[18px] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.9} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
              </svg>
              <span className="truncate">Sair da sessão</span>
            </button>

            <button
              type="button"
              tabIndex={isSidebarOpen ? 0 : -1}
              onClick={async () => {
                try {
                  await invoke('exit_app');
                } catch {
                  try {
                    const { getCurrentWindow } = await import('@tauri-apps/api/window');
                    await getCurrentWindow().close();
                  } catch {
                    window.close();
                  }
                }
              }}
              className="w-full flex items-center gap-3.5 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-medium !bg-transparent !border-0 !shadow-none text-white/75 hover:!bg-white/[0.07] hover:text-white active:!bg-white/[0.12] focus-visible:!bg-white focus-visible:!text-black [&[data-gamepad-focused='true']]:!bg-white [&[data-gamepad-focused='true']]:!text-black transition-colors cursor-pointer outline-none"
            >
              <svg className="w-[18px] h-[18px] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.9} d="M13 3v7m4.95-4.95a7 7 0 11-9.9 0" />
              </svg>
              <span className="truncate">Sair da aplicação</span>
            </button>
          </div>
        </div>
      </aside>

      {/* CABEÇALHO COM MENU SUPERIOR CENTRALIZADO ESTILO APPLE TV (oculto na Roleta para layout dedicado) */}
      {activeTab !== 'roulette' && (
        <header
          data-gamepad-row="header"
          className="fixed top-0 w-full z-50 px-16 py-8 flex justify-between items-center pointer-events-none"
        >
        
        {/* Botão Clássico de 3 Barrinhas + Logo LypeFlix fixo (não clicável e exclusivo da tela Início) */}
        <div className="flex items-center gap-4 pointer-events-auto">
          <button
            ref={sidebarTriggerRef}
            type="button"
            onClick={() => setIsSidebarOpen(true)}
            title="Abrir Menu Lateral"
            className="!p-2.5 lype-glass-bar hover:!bg-white/15 rounded-xl flex items-center justify-center text-white transition-all duration-200 focus:scale-105 focus:ring-2 focus:ring-white cursor-pointer outline-none"
          >
            {/* Ícone Clássico de Três Barrinhas (Hambúrguer) */}
            <svg
              width="26"
              height="26"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              className="w-6 h-6 shrink-0 text-white"
            >
              <line x1="3" y1="6" x2="21" y2="6" strokeWidth="2.5" strokeLinecap="round" />
              <line x1="3" y1="12" x2="21" y2="12" strokeWidth="2.5" strokeLinecap="round" />
              <line x1="3" y1="18" x2="21" y2="18" strokeWidth="2.5" strokeLinecap="round" />
            </svg>
          </button>

          {activeTab === 'home' && (
            <span className="text-3xl font-extrabold tracking-tight text-white drop-shadow-lg select-none">
              LypeFlix
            </span>
          )}
        </div>

        {/* Pílula de Navegação Centralizada (oculta em Painel de Controle e Integrações) */}
        {!['control-panel', 'integrations'].includes(activeTab) ? (
          <nav className="pointer-events-auto flex items-center gap-1 lype-glass-bar p-1.5 rounded-full">
            <button
              type="button"
              onClick={() => handleSelectNav('home')}
              className={`px-6 py-2 rounded-full text-sm font-bold transition-all duration-200 focus:scale-105 focus:ring-2 focus:ring-white cursor-pointer outline-none ${
                activeTab === 'home'
                  ? 'bg-white text-black shadow-md'
                  : 'bg-transparent border-transparent shadow-none text-white/70 hover:text-white hover:bg-white/[0.06]'
              }`}
            >
              Início
            </button>
            <button
              type="button"
              onClick={() => handleSelectNav('movies')}
              className={`px-6 py-2 rounded-full text-sm font-bold transition-all duration-200 focus:scale-105 focus:ring-2 focus:ring-white cursor-pointer outline-none ${
                activeTab === 'movies'
                  ? 'bg-white text-black shadow-md'
                  : 'bg-transparent border-transparent shadow-none text-white/70 hover:text-white hover:bg-white/[0.06]'
              }`}
            >
              Filmes
            </button>
            <button
              type="button"
              onClick={() => handleSelectNav('series')}
              className={`px-6 py-2 rounded-full text-sm font-bold transition-all duration-200 focus:scale-105 focus:ring-2 focus:ring-white cursor-pointer outline-none ${
                activeTab === 'series'
                  ? 'bg-white text-black shadow-md'
                  : 'bg-transparent border-transparent shadow-none text-white/70 hover:text-white hover:bg-white/[0.06]'
              }`}
            >
              Séries
            </button>
          </nav>
        ) : (
          <div />
        )}
        
        {/* Ações à Direita: Pesquisa, Tela Cheia e Sair */}
        <div className="flex items-center gap-4 pointer-events-auto">
          {/* Botão de Pesquisa */}
          <button 
            type="button"
            onClick={() => setIsSearchOpen(true)}
            title="Pesquisar (Atalho: Y no controle)"
            className="!p-2.5 lype-glass-pill rounded-full text-white/90 hover:text-white transition-all duration-200 focus:outline-none focus:scale-110 focus:ring-2 focus:ring-white cursor-pointer"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
          </button>

          {/* Botão de Alternar Tela Cheia (F11) */}
          <button 
            type="button"
            onClick={handleToggleFullscreen}
            title="Tela Cheia (F11)"
            className="!p-2.5 lype-glass-pill rounded-full text-white/90 hover:text-white transition-all duration-200 focus:outline-none focus:scale-110 focus:ring-2 focus:ring-white cursor-pointer"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
            </svg>
          </button>

          <button 
            type="button"
            onClick={async () => { await logoutAndClearSession(); window.location.reload(); }}
            className="px-4 py-2 lype-glass-pill rounded-full text-xs font-bold text-white/65 hover:text-white transition-all duration-200 focus:outline-none focus:scale-105 focus:text-white focus:ring-2 focus:ring-white uppercase tracking-wider cursor-pointer"
          >
            Sair
          </button>
        </div>
        </header>
      )}

      {/* CONTEÚDO DINÂMICO DE ACORDO COM A ABA SELECIONADA */}
      {activeTab === 'home' && (
        <>
          <HeroBanner
            items={carouselItems}
            onDetailsClick={handleOpenItem}
            onPlaybackFinished={() => {
              loadResumeItems();
            }}
          />

          <main className="relative z-20 space-y-10 pb-24 -mt-12 px-16">
            {resumeItems.length > 0 && (
              <MediaRow
                title="Continuar a Ver"
                items={resumeItems}
                isLandscape
                onItemClick={handleOpenItem}
                onTogglePlayed={handleToggleItemPlayed}
              />
            )}
            
            {criticallyAcclaimedMovies.length > 0 && (
              <MediaRow
                title="Filmes aclamados pela crítica"
                items={criticallyAcclaimedMovies}
                onItemClick={handleOpenItem}
                onTogglePlayed={handleToggleItemPlayed}
              />
            )}

            {genreRows.map((row) =>
              row.items.length > 0 ? (
                <MediaRow
                  key={row.genre}
                  title={row.genre}
                  items={row.items}
                  onItemClick={handleOpenItem}
                  onTogglePlayed={handleToggleItemPlayed}
                />
              ) : null
            )}

            {movieNightMovies.length > 0 && (
              <MovieNightRow
                title="Noite de cinema"
                items={movieNightMovies}
                activeIndex={movieNightIndex}
                onIndexChange={(idx) => {
                  homeSessionState.movieNightIndex = idx;
                  setMovieNightIndex(idx);
                }}
                onItemClick={handleOpenItem}
              />
            )}

            {rediscoverMovies.length > 0 && (
              <MediaRow
                title="Redescubra sua biblioteca"
                items={rediscoverMovies}
                deferImages
                onItemClick={handleOpenItem}
                onTogglePlayed={handleToggleItemPlayed}
              />
            )}
          </main>
        </>
      )}

      {activeTab === 'movies' && (
        <CatalogView
          itemType="Movie"
          onItemClick={handleOpenItem}
          onUserDataChanged={handleUserDataChanged}
        />
      )}

      {activeTab === 'series' && (
        <CatalogView
          itemType="Series"
          onItemClick={handleOpenItem}
          onUserDataChanged={handleUserDataChanged}
        />
      )}

      {activeTab === 'my-list' && (
        <MyListView
          onItemClick={handleOpenItem}
          onTogglePlayed={handleToggleItemPlayed}
        />
      )}

      {activeTab === 'control-panel' && (
        <ControlPanel
          onBack={() => handleSelectNav('home')}
          onLibraryRefresh={() => {
            invalidateCatalogCache();
            const resumePromise = loadResumeItems();
            loadAllCatalogRows(true, resumePromise);
          }}
        />
      )}

      {activeTab === 'integrations' && (
        <IntegrationsScreen onBack={() => handleSelectNav('home')} />
      )}

      {activeTab === 'roulette' && (
        <RouletteScreen
          onBack={() => handleSelectNav(previousTabRef.current || 'home')}
          onItemClick={handleOpenItem}
        />
      )}
    </div>
  );
}
