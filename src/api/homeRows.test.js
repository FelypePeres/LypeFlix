// lypeflix/src/api/homeRows.test.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Mock do localStorage para ambiente Node.js
if (typeof globalThis.localStorage === 'undefined') {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, val) => storage.set(key, String(val)),
    removeItem: (key) => storage.delete(key),
    clear: () => storage.clear(),
  };
}

import { setServerUrl, clearServerUrl } from './jellyfin.js';
import {
  selectNextGenreBatch,
  selectNextGenreMovies,
  fetchEligibleMovieIdsForGenre,
  fetchHomeMoviesByIds,
  loadRotatingGenreRows,
  selectNextCriticallyAcclaimedMovies,
  loadCriticallyAcclaimedMovies,
  selectMovieNightMovies,
  selectRediscoverMovies,
  recordHomeExposure,
  loadBottomHomeRows,
} from './homeRows.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function createSeededRandom(seed = 123456789) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makeMovie(id, name, genres = ['Ação']) {
  return {
    Id: id,
    Name: name,
    Type: 'Movie',
    IsFolder: false,
    Genres: genres,
    ImageTags: { Primary: `tag-${id}` },
    BackdropImageTags: [`btag-${id}`],
    RunTimeTicks: 72000000000,
    ProductionYear: 2024,
    UserData: { Played: false },
  };
}

console.log('--- Iniciando Testes Unitários de Rotação por Gênero (homeRows.js) ---');
setServerUrl('http://192.168.1.100:8096');

// 1. Paginação além da 1ª página e ciclo completo de 120 filmes sem repetição
{
  localStorage.clear();
  setServerUrl('http://192.168.1.100:8096');

  const actionCatalog = Array.from({ length: 120 }, (_, i) =>
    makeMovie(`act-${i + 1}`, `Filme de Ação ${i + 1}`, ['Ação'])
  );

  const idEndpoints = [];
  const detailEndpoints = [];

  const mockFetch = async (endpoint) => {
    if (endpoint.startsWith('/Genres')) {
      return { Items: [{ Name: 'Ação' }] };
    }
    if (endpoint.includes('Genres=A%C3%A7%C3%A3o') && endpoint.includes('StartIndex=')) {
      idEndpoints.push(endpoint);
      const url = new URL(`http://local${endpoint}`);
      const startIndex = Number(url.searchParams.get('StartIndex'));
      const limit = Number(url.searchParams.get('Limit'));
      const slice = actionCatalog.slice(startIndex, startIndex + limit).map((m) => ({
        Id: m.Id,
        Type: m.Type,
        IsFolder: m.IsFolder,
      }));
      // Na última página inclui um item inválido/pasta para garantir filtragem de elegibilidade
      if (startIndex === 100) {
        slice.push({ Id: 'folder-1', Type: 'Folder', IsFolder: true });
        slice.push({ Id: 'series-1', Type: 'Series', IsFolder: false });
      }
      return { Items: slice, TotalRecordCount: 120 };
    }
    if (endpoint.includes('Ids=')) {
      detailEndpoints.push(endpoint);
      const url = new URL(`http://local${endpoint}`);
      const ids = (url.searchParams.get('Ids') || '').split(',').filter(Boolean);
      return {
        Items: ids
          .map((id) => actionCatalog.find((m) => m.Id === id))
          .filter(Boolean),
      };
    }
    throw new Error(`Endpoint inesperado: ${endpoint}`);
  };

  // Testa fetchEligibleMovieIdsForGenre diretamente com pageSize=50 (3 páginas: 0, 50, 100)
  const allIds = await fetchEligibleMovieIdsForGenre('user-1', 'Ação', 1000, {
    fetchFn: mockFetch,
    pageSize: 50,
  });
  assert.equal(idEndpoints.length, 3, 'Deve consultar as 3 páginas para 120 filmes com pageSize=50');
  assert.equal(allIds.length, 120, 'Deve coletar todos os 120 IDs elegíveis');
  assert.ok(allIds.includes('act-120'), 'Deve alcançar filmes da última página');

  idEndpoints.length = 0;

  // 10 aberturas de 12 filmes (10 * 12 = 120): deve percorrer todo o catálogo sem repetir
  const seenAcrossCycle = new Set();
  const seededRandom = createSeededRandom(42);
  let sawBeyondPage1 = false;

  for (let opening = 0; opening < 10; opening++) {
    const rows = await loadRotatingGenreRows('user-1', 'http://192.168.1.100:8096', 1000 + opening, {
      maxRows: 1,
      maxItems: 12,
      pageSize: 50,
      fetchFn: mockFetch,
      randomFn: seededRandom,
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].genre, 'Ação');
    assert.equal(rows[0].items.length, 12);

    for (const movie of rows[0].items) {
      assert.equal(seenAcrossCycle.has(movie.Id), false, `Filme ${movie.Id} repetiu antes de fechar o ciclo de 120`);
      seenAcrossCycle.add(movie.Id);
      const num = Number(movie.Id.replace('act-', ''));
      if (num > 50) sawBeyondPage1 = true;
    }
  }

  assert.equal(seenAcrossCycle.size, 120, 'Deve percorrer todos os 120 filmes antes de iniciar novo ciclo');
  assert.ok(sawBeyondPage1, 'Deve exibir filmes além da primeira página');
  assert.ok(detailEndpoints.length > 0, 'Deve buscar detalhes em lote para os IDs selecionados');
  console.log('✓ 1. Paginação além da 1ª página e ciclo completo de 120 filmes validados');
}

// 2. Virada de ciclo no meio da fileira (20 filmes, fileira de 12)
{
  const eligible20 = Array.from({ length: 20 }, (_, i) => `m-${i + 1}`);
  const rng = createSeededRandom(99);

  // Abertura 1: 12 filmes do ciclo 1
  const run1 = selectNextGenreMovies(eligible20, null, { maxItems: 12, randomFn: rng });
  assert.equal(run1.selectedIds.length, 12);
  assert.equal(run1.nextState.queue.length, 8);
  assert.equal(run1.nextState.seen.length, 12);

  // Abertura 2: 8 restantes do ciclo 1 + 4 do ciclo 2, sem repetir dentro da fileira
  const run2 = selectNextGenreMovies(eligible20, run1.nextState, { maxItems: 12, randomFn: rng });
  assert.equal(run2.selectedIds.length, 12);
  assert.equal(new Set(run2.selectedIds).size, 12, 'Não pode repetir filme dentro da mesma fileira');

  const remainingFromCycle1 = run2.selectedIds.slice(0, 8);
  assert.deepEqual(
    new Set(remainingFromCycle1),
    new Set(run1.nextState.queue),
    'Os primeiros 8 devem esgotar os restantes do ciclo 1'
  );

  // Os 4 novos do ciclo 2 não podem estar nos 8 que acabaram de sair na mesma fileira
  const fromNewCycle = run2.selectedIds.slice(8);
  assert.equal(fromNewCycle.length, 4);
  for (const id of fromNewCycle) {
    assert.equal(remainingFromCycle1.includes(id), false, 'Filme do novo ciclo não pode repetir item já exibido nesta fileira');
  }

  assert.equal(run2.nextState.seen.length, 4);
  assert.equal(run2.nextState.queue.length, 16);
  assert.equal(new Set([...run2.nextState.seen, ...run2.nextState.queue]).size, 20);
  console.log('✓ 2. Virada de ciclo no meio da fileira (8 + 4 sem repetição) validada');
}

// 3. Priorização entre fileiras na mesma Home e adiamento na fila
{
  localStorage.clear();
  setServerUrl('http://192.168.1.100:8096');

  // Filme compartilhado "shared-1" está em Ação e Thriller
  const sharedMovie = makeMovie('shared-1', 'Filme Multigênero', ['Ação', 'Thriller']);
  const actionOnly = Array.from({ length: 12 }, (_, i) =>
    makeMovie(`act-only-${i + 1}`, `Ação ${i + 1}`, ['Ação'])
  );
  const thrillerOnly = Array.from({ length: 12 }, (_, i) =>
    makeMovie(`thr-only-${i + 1}`, `Thriller ${i + 1}`, ['Thriller'])
  );

  // Semeia estado inicial de Thriller com "shared-1" na frente da fila
  const rotKey = 'lypeflix_home_genre_movies_rot_v1_http%3A%2F%2F192.168.1.100%3A8096_user-cross';
  localStorage.setItem(
    rotKey,
    JSON.stringify({
      ação: {
        queue: ['shared-1', ...actionOnly.map((m) => m.Id)],
        seen: [],
      },
      thriller: {
        queue: ['shared-1', ...thrillerOnly.map((m) => m.Id)],
        seen: [],
      },
    })
  );

  const allMovies = [sharedMovie, ...actionOnly, ...thrillerOnly];

  // Abertura 1: Ação e Thriller juntos na Home
  const rows1 = await loadRotatingGenreRows('user-cross', 'http://192.168.1.100:8096', 2000, {
    maxRows: 2,
    maxItems: 4,
    cachedMovies: allMovies,
    fetchFn: async () => ({ Items: [{ Name: 'Ação' }, { Name: 'Thriller' }] }),
    randomFn: createSeededRandom(7),
  });

  assert.equal(rows1.length, 2);
  const [firstRow1, secondRow1] = rows1;
  const secondKey = secondRow1.genre.toLowerCase();

  assert.ok(
    firstRow1.items.some((m) => m.Id === 'shared-1'),
    'A primeira fileira deve exibir o filme compartilhado primeiro'
  );
  assert.equal(
    secondRow1.items.some((m) => m.Id === 'shared-1'),
    false,
    'A segunda fileira deve adiar o filme compartilhado pois já apareceu na mesma Home'
  );

  // Confirma que shared-1 permaneceu no início da fila do segundo gênero
  const savedAfter1 = JSON.parse(localStorage.getItem(rotKey));
  assert.equal(
    savedAfter1[secondKey].queue[0],
    'shared-1',
    'Filme adiado deve permanecer na fila do gênero que o adiou'
  );

  // Simula uma próxima abertura onde apenas o segundo gênero aparece (sem conflito)
  const secondOnlyIds = secondKey === 'thriller'
    ? ['shared-1', ...thrillerOnly.map((m) => m.Id)]
    : ['shared-1', ...actionOnly.map((m) => m.Id)];
  const secondOnlyNext = selectNextGenreMovies(
    secondOnlyIds,
    savedAfter1[secondKey],
    { maxItems: 4, usedIds: new Set() }
  );
  assert.equal(
    secondOnlyNext.selectedIds[0],
    'shared-1',
    'Na abertura seguinte sem conflito, o filme adiado sai primeiro da fila'
  );

  // Valida fallback quando não há candidatos não-usados suficientes
  const smallFallback = selectNextGenreMovies(['f1', 'f2', 'f3'], null, {
    maxItems: 3,
    usedIds: new Set(['f1', 'f2']),
    randomFn: () => 0,
  });
  assert.equal(smallFallback.selectedIds.length, 3, 'Deve completar com fallback quando necessário');
  assert.equal(new Set(smallFallback.selectedIds).size, 3);
  console.log('✓ 3. Priorização entre fileiras, adiamento na fila e fallback validados');
}

// 4. Avanço apenas dos gêneros exibidos na Home
{
  localStorage.clear();
  setServerUrl('http://192.168.1.100:8096');

  const genres = ['Ação', 'Comédia', 'Drama', 'Ficção', 'Suspense', 'Terror'];
  const movies = [];
  for (const g of genres) {
    for (let i = 1; i <= 10; i++) {
      movies.push(makeMovie(`${g}-m${i}`, `${g} ${i}`, [g]));
    }
  }

  const movieRotKey = 'lypeflix_home_genre_movies_rot_v1_http%3A%2F%2F192.168.1.100%3A8096_user-6g';
  const initialMovieState = {};
  for (const g of genres) {
    initialMovieState[g.toLowerCase()] = {
      queue: Array.from({ length: 10 }, (_, i) => `${g}-m${i + 1}`),
      seen: [],
    };
  }
  localStorage.setItem(movieRotKey, JSON.stringify(initialMovieState));

  const rows = await loadRotatingGenreRows('user-6g', 'http://192.168.1.100:8096', 3000, {
    maxRows: 4,
    maxItems: 5,
    cachedMovies: movies,
    fetchFn: async () => ({ Items: genres.map((Name) => ({ Name })) }),
    randomFn: createSeededRandom(11),
  });

  assert.equal(rows.length, 4);
  const displayedKeys = new Set(rows.map((r) => r.genre.toLowerCase()));
  const persisted = JSON.parse(localStorage.getItem(movieRotKey));

  for (const g of genres) {
    const key = g.toLowerCase();
    if (displayedKeys.has(key)) {
      assert.equal(persisted[key].seen.length, 5, `Gênero exibido ${g} deve avançar 5 itens`);
      assert.equal(persisted[key].queue.length, 5);
    } else {
      assert.equal(persisted[key].seen.length, 0, `Gênero NÃO exibido ${g} não pode avançar`);
      assert.equal(persisted[key].queue.length, 10);
    }
  }
  console.log('✓ 4. Avanço exclusivo das filas dos gêneros exibidos validado');
}

// 5. Mudança na biblioteca (novos filmes entram, removidos saem, progresso preservado)
{
  const initialIds = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
  const step1 = selectNextGenreMovies(initialIds, null, {
    maxItems: 2,
    randomFn: () => 0,
  });
  assert.equal(step1.selectedIds.length, 2);
  assert.equal(step1.nextState.seen.length, 2);
  assert.equal(step1.nextState.queue.length, 4);

  // Remove um filme que estava na fila e um que estava em seen; adiciona 'a7' e 'a8'
  const removedFromQueue = step1.nextState.queue[0];
  const removedFromSeen = step1.nextState.seen[0];
  const updatedIds = initialIds
    .filter((id) => id !== removedFromQueue && id !== removedFromSeen)
    .concat(['a7', 'a8']);

  const step2 = selectNextGenreMovies(updatedIds, step1.nextState, {
    maxItems: 2,
    randomFn: createSeededRandom(3),
  });

  // O sobrevivente de seen do step1 não deve ter sido repetido no step2
  const survivingSeen = step1.nextState.seen.find((id) => id !== removedFromSeen);
  assert.equal(
    step2.selectedIds.includes(survivingSeen),
    false,
    'Progresso do ciclo deve ser preservado para filmes já vistos'
  );
  assert.equal(
    step2.nextState.queue.includes(removedFromQueue) || step2.nextState.seen.includes(removedFromQueue),
    false,
    'Filme removido da biblioteca deve ser descartado da fila'
  );
  assert.equal(
    step2.nextState.queue.includes('a7') || step2.nextState.seen.includes('a7'),
    true,
    'Filme novo deve entrar no ciclo'
  );
  assert.equal(
    step2.nextState.queue.includes('a8') || step2.nextState.seen.includes('a8'),
    true,
    'Filme novo deve entrar no ciclo'
  );
  console.log('✓ 5. Adaptação a adições e remoções na biblioteca validada');
}

// 6. Reaproveitamento do catálogo em cache sem requisições redundantes ao Jellyfin
{
  localStorage.clear();
  setServerUrl('http://192.168.1.100:8096');

  const cachedMovies = [
    ...Array.from({ length: 15 }, (_, i) => makeMovie(`c-act-${i + 1}`, `Cache Ação ${i + 1}`, ['Ação'])),
    ...Array.from({ length: 15 }, (_, i) => makeMovie(`c-com-${i + 1}`, `Cache Comédia ${i + 1}`, ['Comédia'])),
  ];

  const itemEndpointsCalled = [];
  const mockFetch = async (endpoint) => {
    if (endpoint.startsWith('/Genres')) {
      return { Items: [{ Name: 'Ação' }, { Name: 'Comédia' }] };
    }
    itemEndpointsCalled.push(endpoint);
    return { Items: [] };
  };

  const rows = await loadRotatingGenreRows('user-cache', 'http://192.168.1.100:8096', 4000, {
    maxRows: 2,
    maxItems: 12,
    cachedMovies,
    fetchFn: mockFetch,
    randomFn: createSeededRandom(55),
  });

  assert.equal(rows.length, 2);
  assert.equal(rows[0].items.length, 12);
  assert.equal(rows[1].items.length, 12);
  assert.equal(
    itemEndpointsCalled.length,
    0,
    'Com catálogo completo em cache, não deve consultar /Users/.../Items para listagem nem detalhes'
  );
  console.log('✓ 6. Reaproveitamento de catálogo em cache sem consultas extras validado');
}

// 7. Isolamento por servidor e perfil
{
  localStorage.clear();
  const sharedCatalog = Array.from({ length: 20 }, (_, i) =>
    makeMovie(`iso-${i + 1}`, `Filme ${i + 1}`, ['Drama'])
  );

  // Perfil 1 no Servidor A avança 10 filmes
  await loadRotatingGenreRows('perfil-1', 'http://srv-a:8096', 5000, {
    maxRows: 1,
    maxItems: 10,
    cachedMovies: sharedCatalog,
    fetchFn: async () => ({ Items: [{ Name: 'Drama' }] }),
    randomFn: createSeededRandom(1),
  });

  // Perfil 2 no Servidor A e Perfil 1 no Servidor B começam do zero (20 disponíveis na fila inicial)
  await loadRotatingGenreRows('perfil-2', 'http://srv-a:8096', 5000, {
    maxRows: 1,
    maxItems: 5,
    cachedMovies: sharedCatalog,
    fetchFn: async () => ({ Items: [{ Name: 'Drama' }] }),
    randomFn: createSeededRandom(2),
  });

  await loadRotatingGenreRows('perfil-1', 'http://srv-b:8096', 5000, {
    maxRows: 1,
    maxItems: 7,
    cachedMovies: sharedCatalog,
    fetchFn: async () => ({ Items: [{ Name: 'Drama' }] }),
    randomFn: createSeededRandom(3),
  });

  const st1A = JSON.parse(
    localStorage.getItem('lypeflix_home_genre_movies_rot_v1_http%3A%2F%2Fsrv-a%3A8096_perfil-1')
  );
  const st2A = JSON.parse(
    localStorage.getItem('lypeflix_home_genre_movies_rot_v1_http%3A%2F%2Fsrv-a%3A8096_perfil-2')
  );
  const st1B = JSON.parse(
    localStorage.getItem('lypeflix_home_genre_movies_rot_v1_http%3A%2F%2Fsrv-b%3A8096_perfil-1')
  );

  assert.equal(st1A.drama.seen.length, 10);
  assert.equal(st2A.drama.seen.length, 5);
  assert.equal(st1B.drama.seen.length, 7);
  console.log('✓ 7. Isolamento por servidor e perfil validado');
}

// 8. Estabilidade durante a sessão e retorno dos detalhes sem trocar pôsteres/avançar fila
{
  const dashboardPath = path.resolve(__dirname, '../components/Dashboard.jsx');
  const dashboardSrc = fs.readFileSync(dashboardPath, 'utf8');

  assert.ok(
    dashboardSrc.includes('if (homeSessionState.isInitialized && !force)'),
    'Dashboard deve preservar homeSessionState durante a sessão sem recarregar nem avançar filas'
  );
  assert.ok(
    dashboardSrc.includes('setGenreRows(homeSessionState.genreRows)'),
    'Dashboard deve restaurar exatamente os mesmos pôsteres e ordem de genreRows na sessão'
  );
  assert.ok(
    dashboardSrc.includes('setCriticallyAcclaimedMovies(homeSessionState.criticallyAcclaimedMovies)'),
    'Dashboard deve restaurar exatamente os mesmos filmes aclamados na sessão'
  );
  assert.ok(
    dashboardSrc.includes('loadCriticallyAcclaimedMovies(userId, ts, { serverUrl })'),
    'Dashboard deve passar serverUrl para isolar ciclo de aclamados por servidor e perfil'
  );
  assert.ok(
    dashboardSrc.includes('getCachedCatalogItems(\'Movie\', userId, serverUrl)'),
    'Dashboard deve passar o catálogo em cache para loadRotatingGenreRows'
  );

  // Verifica que fetchHomeMoviesByIds preserva consulta apenas dos IDs necessários
  const queriedBatches = [];
  const map = await fetchHomeMoviesByIds('user-1', ['x1', 'x2', 'x1'], 6000, {
    fetchFn: async (ep) => {
      queriedBatches.push(ep);
      return { Items: [makeMovie('x1', 'X1'), makeMovie('x2', 'X2')] };
    },
  });
  assert.equal(queriedBatches.length, 1);
  assert.equal(map.size, 2);
  console.log('✓ 8. Estabilidade de sessão e guarda contra avanço em re-renders validados');
}

// 9. Aclamados pela crítica: paginação além de 200 itens, critérios de nota e ciclo completo sem repetição
{
  localStorage.clear();
  setServerUrl('http://192.168.1.100:8096');

  const omdbScores = new Map();
  const catalog240 = Array.from({ length: 240 }, (_, i) => {
    const id = `ac-${i + 1}`;
    const movie = makeMovie(id, `Filme ${i + 1}`, ['Drama']);
    // 40 filmes elegíveis distribuídos por todas as páginas (inclusive além de 200):
    // - 20 com CriticRating >= 75 no Jellyfin
    // - 20 com rt_score >= 75 no cache OMDb (e sem CriticRating no Jellyfin)
    // - demais sem nota ou apenas com CommunityRating (nota de público), que devem ser ignorados
    if (i % 12 === 0) {
      movie.CriticRating = 80 + (i % 15);
    } else if (i % 12 === 6) {
      const imdbId = `tt${String(1000000 + i)}`;
      movie.ProviderIds = { Imdb: imdbId };
      omdbScores.set(imdbId, 76 + (i % 20));
    } else {
      movie.CommunityRating = 9.5; // Nota do público não torna elegível
    }
    return movie;
  });

  const scanPages = [];
  const detailCalls = [];
  const mockFetch = async (endpoint) => {
    if (endpoint.includes('StartIndex=')) {
      scanPages.push(endpoint);
      const url = new URL(`http://local${endpoint}`);
      const startIndex = Number(url.searchParams.get('StartIndex'));
      const limit = Number(url.searchParams.get('Limit'));
      return {
        Items: catalog240.slice(startIndex, startIndex + limit),
        TotalRecordCount: catalog240.length,
      };
    }
    if (endpoint.includes('Ids=')) {
      detailCalls.push(endpoint);
      const url = new URL(`http://local${endpoint}`);
      const ids = (url.searchParams.get('Ids') || '').split(',').filter(Boolean);
      return {
        Items: ids.map((id) => catalog240.find((m) => m.Id === id)).filter(Boolean),
      };
    }
    throw new Error(`Endpoint inesperado: ${endpoint}`);
  };

  const rng = createSeededRandom(77);
  const seenCycle1 = new Set();
  let sawBeyond200 = false;

  // 2 aberturas x 16 = 32 filmes
  for (let open = 0; open < 2; open++) {
    const res = await loadCriticallyAcclaimedMovies('user-acc', 7000 + open, {
      serverUrl: 'http://192.168.1.100:8096',
      maxItems: 16,
      pageSize: 50,
      fetchFn: mockFetch,
      omdbScores,
      randomFn: rng,
    });
    assert.equal(res.eligibleCount, 40, 'Deve identificar exatamente os 40 filmes elegíveis em todas as páginas');
    assert.equal(res.items.length, 16);
    for (const m of res.items) {
      assert.equal(seenCycle1.has(m.Id), false, `Filme ${m.Id} repetiu antes de completar o ciclo de 40`);
      seenCycle1.add(m.Id);
      if (Number(m.Id.replace('ac-', '')) > 200) sawBeyond200 = true;
    }
  }
  assert.equal(scanPages.length, 10, 'Deve varrer as 5 páginas de 50 itens em cada uma das 2 aberturas');
  assert.equal(detailCalls.length, 2, 'Deve hidratar apenas os 16 selecionados em lote por abertura');

  // 3ª abertura: 8 restantes do ciclo 1 + 8 do ciclo 2 sem repetir dentro da fileira
  const res3 = await loadCriticallyAcclaimedMovies('user-acc', 7003, {
    serverUrl: 'http://192.168.1.100:8096',
    maxItems: 16,
    pageSize: 50,
    fetchFn: mockFetch,
    omdbScores,
    randomFn: rng,
  });
  assert.equal(res3.items.length, 16);
  assert.equal(new Set(res3.items.map((m) => m.Id)).size, 16, 'Não pode repetir filme dentro da mesma fileira');

  for (const m of res3.items.slice(0, 8)) {
    assert.equal(seenCycle1.has(m.Id), false, 'Os 8 primeiros devem completar os 40 elegíveis do ciclo 1');
    seenCycle1.add(m.Id);
    if (Number(m.Id.replace('ac-', '')) > 200) sawBeyond200 = true;
  }
  assert.equal(seenCycle1.size, 40, 'Todos os 40 elegíveis devem ser percorridos antes de repetir');
  assert.ok(sawBeyond200, 'Deve incluir filmes elegíveis além do índice 200');
  console.log('✓ 9. Aclamados pela crítica: paginação completa (40 elegíveis) e virada de ciclo validadas');
}

// 10. Aclamados pela crítica com menos candidatos do que vagas (< 16)
{
  const fewMovies = Array.from({ length: 10 }, (_, i) => ({
    ...makeMovie(`few-${i + 1}`, `Aclamado ${i + 1}`, ['Drama']),
    CriticRating: 85,
  }));
  const rng = createSeededRandom(31);

  const open1 = selectNextCriticallyAcclaimedMovies(fewMovies, new Map(), null, {
    maxItems: 16,
    randomFn: rng,
  });
  assert.equal(open1.eligibleCount, 10);
  assert.equal(open1.items.length, 10);
  assert.equal(new Set(open1.items.map((m) => m.Id)).size, 10);

  const open2 = selectNextCriticallyAcclaimedMovies(fewMovies, new Map(), open1.nextState, {
    maxItems: 16,
    randomFn: rng,
  });
  assert.equal(open2.items.length, 10);
  assert.deepEqual(
    new Set(open2.items.map((m) => m.Id)),
    new Set(open1.items.map((m) => m.Id)),
    'Com menos candidatos que vagas, o conjunto permanece o mesmo até entrarem novos candidatos'
  );
  assert.notDeepEqual(
    open2.items.map((m) => m.Id),
    open1.items.map((m) => m.Id),
    'Com menos candidatos que vagas, a ordem pode variar entre aberturas'
  );

  // Adicionando 2 novos filmes elegíveis: o conjunto passa a incluir os novos
  const withNew = [
    ...fewMovies,
    { ...makeMovie('few-11', 'Aclamado 11', ['Drama']), CriticRating: 90 },
    { ...makeMovie('few-12', 'Aclamado 12', ['Drama']), CriticRating: 92 },
  ];
  const open3 = selectNextCriticallyAcclaimedMovies(withNew, new Map(), open2.nextState, {
    maxItems: 16,
    randomFn: rng,
  });
  assert.equal(open3.eligibleCount, 12);
  assert.equal(open3.items.length, 12);
  assert.ok(open3.items.some((m) => m.Id === 'few-11'));
  assert.ok(open3.items.some((m) => m.Id === 'few-12'));
  console.log('✓ 10. Aclamados pela crítica com menos candidatos do que vagas validado');
}

// 11. Noite de cinema: apenas não vistos, exclusão de fileiras acima, diversidade de gêneros/épocas e rotação
{
  const pool = [
    { ...makeMovie('mn-1', 'Ação 90', ['Ação']), ProductionYear: 1995 },
    { ...makeMovie('mn-2', 'Ação 90 B', ['Ação']), ProductionYear: 1998 },
    { ...makeMovie('mn-3', 'Drama 2000', ['Drama']), ProductionYear: 2004 },
    { ...makeMovie('mn-4', 'Ficção 80', ['Ficção']), ProductionYear: 1984 },
    { ...makeMovie('mn-5', 'Terror 2010', ['Terror']), ProductionYear: 2015 },
    { ...makeMovie('mn-6', 'Comédia 2020', ['Comédia']), ProductionYear: 2022 },
    { ...makeMovie('mn-7', 'Animação 70', ['Animação']), ProductionYear: 1978 },
    { ...makeMovie('mn-played', 'Já Visto', ['Suspense']), ProductionYear: 2019, UserData: { Played: true } },
    { ...makeMovie('mn-resume', 'Continuar a Ver', ['Aventura']), ProductionYear: 2021 },
  ];

  const res1 = selectMovieNightMovies(pool, null, {
    maxItems: 6,
    excludedIds: new Set(['mn-resume']),
    randomFn: createSeededRandom(12),
  });

  assert.equal(res1.items.length, 6);
  assert.equal(res1.items.some((m) => m.Id === 'mn-played'), false, 'Não pode selecionar filme já visto');
  assert.equal(res1.items.some((m) => m.Id === 'mn-resume'), false, 'Não pode selecionar filme de Continuar a Ver');

  const genresPicked = new Set(res1.items.map((m) => m.Genres[0]));
  const decadesPicked = new Set(res1.items.map((m) => Math.floor(m.ProductionYear / 10) * 10));
  assert.ok(genresPicked.size >= 5, 'Deve variar gêneros quando houver opções');
  assert.ok(decadesPicked.size >= 5, 'Deve variar épocas/décadas quando houver opções');

  // Próxima abertura: deve priorizar mn-7 (único ainda não visto fora da seleção anterior) antes de repetir
  const res2 = selectMovieNightMovies(pool, res1.nextState, {
    maxItems: 6,
    excludedIds: new Set(['mn-resume']),
    randomFn: createSeededRandom(12),
  });
  assert.equal(res2.items.length, 6);
  assert.ok(res2.items.some((m) => m.Id === 'mn-7'), 'Deve percorrer o restante do ciclo antes de repetir');
  assert.equal(new Set(res2.items.map((m) => m.Id)).size, 6, 'Sem duplicatas na mesma fileira');
  console.log('✓ 11. Noite de cinema: diversidade de gêneros/épocas, exclusão e rotação validadas');
}

// 12. Redescubra sua biblioteca: inclui filmes sem nota e além da 1ª página, prioriza nunca vistos na Home
{
  const movies = [
    // Filmes sem nenhuma nota (sem CriticRating, sem CommunityRating, sem ProviderIds)
    { ...makeMovie('rd-never-1', 'Sem Nota Nunca 1', ['Drama']), ProductionYear: 2001 },
    { ...makeMovie('rd-never-2', 'Sem Nota Nunca 2', ['Terror']), ProductionYear: 2012 },
    // Filme que só apareceu no histórico parcial de rotação
    { ...makeMovie('rd-partial', 'Histórico Parcial', ['Ação']), ProductionYear: 2018 },
    // Filme que apareceu há mais tempo na Home (seq=2)
    { ...makeMovie('rd-older', 'Mais Antigo na Home', ['Comédia']), ProductionYear: 2010 },
    // Filme que apareceu recentemente na Home (seq=5)
    { ...makeMovie('rd-recent', 'Recente na Home', ['Suspense']), ProductionYear: 2023 },
    // Filme já assistido (deve ser ignorado)
    { ...makeMovie('rd-watched', 'Assistido', ['Drama']), UserData: { Played: true } },
    // Filme já exibido acima na Home atual (deve ser excluído)
    { ...makeMovie('rd-above', 'Já na Home', ['Ação']) },
  ];

  const res = selectRediscoverMovies(movies, {
    exposureState: { seq: 5, lastShown: { 'rd-older': 2, 'rd-recent': 5 } },
    partialSeenIds: new Set(['rd-partial']),
    savedRotationState: null,
    excludedIds: new Set(['rd-above']),
    maxItems: 16,
    randomFn: createSeededRandom(5),
  });

  const ids = res.items.map((m) => m.Id);
  assert.equal(ids.length, 5);
  assert.equal(ids.includes('rd-watched'), false);
  assert.equal(ids.includes('rd-above'), false);

  // Ordem esperada de prioridade:
  // 1º: nunca apareceram (rd-never-1, rd-never-2)
  // 2º: histórico parcial (rd-partial)
  // 3º: exposição mais antiga (rd-older)
  // 4º: exposição mais recente (rd-recent)
  assert.ok(ids.slice(0, 2).includes('rd-never-1'));
  assert.ok(ids.slice(0, 2).includes('rd-never-2'));
  assert.equal(ids[2], 'rd-partial');
  assert.equal(ids[3], 'rd-older');
  assert.equal(ids[4], 'rd-recent');
  console.log('✓ 12. Redescubra sua biblioteca: filmes sem nota e prioridade de exposição validados');
}

// 13. loadBottomHomeRows: paginação além da 1ª página, sem sobreposição com fileiras acima e hidratação em lote
{
  localStorage.clear();
  setServerUrl('http://192.168.1.100:8096');

  // 150 filmes não vistos sem nota (além de página de 50) + 5 excluídos acima
  const catalog = Array.from({ length: 155 }, (_, i) => ({
    ...makeMovie(`bot-${i + 1}`, `Biblioteca ${i + 1}`, [i % 2 === 0 ? 'Drama' : 'Aventura']),
    ProductionYear: 1980 + (i % 45),
    RunTimeTicks: 54000000000 + (i % 5) * 6000000000,
  }));

  const excludedAbove = ['bot-1', 'bot-2', 'bot-3', 'bot-4', 'bot-5'];
  const endpointsCalled = [];

  const mockFetch = async (endpoint) => {
    endpointsCalled.push(endpoint);
    if (endpoint.includes('StartIndex=')) {
      const url = new URL(`http://local${endpoint}`);
      const startIndex = Number(url.searchParams.get('StartIndex'));
      const limit = Number(url.searchParams.get('Limit'));
      return {
        Items: catalog.slice(startIndex, startIndex + limit),
        TotalRecordCount: catalog.length,
      };
    }
    if (endpoint.includes('Ids=')) {
      const url = new URL(`http://local${endpoint}`);
      const ids = (url.searchParams.get('Ids') || '').split(',').filter(Boolean);
      return {
        Items: ids.map((id) => catalog.find((m) => m.Id === id)).filter(Boolean),
      };
    }
    throw new Error(`Endpoint inesperado: ${endpoint}`);
  };

  const { movieNightItems, rediscoverItems } = await loadBottomHomeRows(
    'user-bot',
    'http://192.168.1.100:8096',
    9000,
    {
      excludedIds: excludedAbove,
      pageSize: 50,
      fetchFn: mockFetch,
      randomFn: createSeededRandom(44),
    }
  );

  assert.equal(movieNightItems.length, 6);
  assert.equal(rediscoverItems.length, 16);

  const aboveSet = new Set(excludedAbove);
  const nightSet = new Set(movieNightItems.map((m) => m.Id));
  const rediscoverSet = new Set(rediscoverItems.map((m) => m.Id));

  for (const id of nightSet) {
    assert.equal(aboveSet.has(id), false, 'Noite de cinema não pode repetir filmes de cima');
  }
  for (const id of rediscoverSet) {
    assert.equal(aboveSet.has(id), false, 'Redescubra não pode repetir filmes de cima');
    assert.equal(nightSet.has(id), false, 'Redescubra não pode repetir filmes de Noite de cinema');
  }

  // Confirma paginação completa (4 páginas de 50 para 155 itens) + apenas 1 chamada em lote Ids=
  const scanCalls = endpointsCalled.filter((e) => e.includes('StartIndex='));
  const detailCalls = endpointsCalled.filter((e) => e.includes('Ids='));
  assert.equal(scanCalls.length, 4);
  assert.equal(detailCalls.length, 1, 'Deve hidratar as duas fileiras em uma única chamada em lote');

  // Confirma que exposição foi registrada
  const exposureSaved = JSON.parse(
    localStorage.getItem('lypeflix_home_exposure_v1_http%3A%2F%2F192.168.1.100%3A8096_user-bot')
  );
  assert.equal(exposureSaved.seq, 1);
  assert.equal(Object.keys(exposureSaved.lastShown).length, 5 + 6 + 16);

  // Quando não há candidatos disponíveis (todos assistidos ou excluídos), retorna arrays vazios
  const emptyRes = await loadBottomHomeRows('user-bot', 'http://192.168.1.100:8096', 9001, {
    catalogMovies: catalog.slice(0, 5),
    excludedIds: excludedAbove,
    fetchFn: mockFetch,
  });
  assert.deepEqual(emptyRes, { movieNightItems: [], rediscoverItems: [] });
  console.log('✓ 13. loadBottomHomeRows: paginação, exclusão mútua, lote único e omissão vazia validados');
}

// 14. Posição na Home, responsividade de MovieNightRow, lazy-load e retorno de detalhes
{
  const dashboardSrc = fs.readFileSync(path.resolve(__dirname, '../components/Dashboard.jsx'), 'utf8');
  const movieNightSrc = fs.readFileSync(path.resolve(__dirname, '../components/MovieNightRow.jsx'), 'utf8');
  const mediaRowSrc = fs.readFileSync(path.resolve(__dirname, '../components/MediaRow.jsx'), 'utf8');

  const genreIdx = dashboardSrc.indexOf('genreRows.map');
  const nightIdx = dashboardSrc.indexOf('<MovieNightRow');
  const rediscoverIdx = dashboardSrc.indexOf('title="Redescubra sua biblioteca"');
  assert.ok(genreIdx !== -1 && nightIdx > genreIdx && rediscoverIdx > nightIdx,
    'Ordem na Home deve ser: fileiras de gênero -> Noite de cinema -> Redescubra sua biblioteca');

  assert.ok(
    dashboardSrc.includes('setMovieNightMovies(homeSessionState.movieNightMovies)') &&
      dashboardSrc.includes('setRediscoverMovies(homeSessionState.rediscoverMovies)'),
    'Dashboard deve restaurar Noite de cinema e Redescubra sua biblioteca da sessão ao voltar dos detalhes'
  );
  assert.ok(
    dashboardSrc.includes('homeScrollPosRef'),
    'Dashboard deve preservar posição de rolagem ao voltar dos detalhes'
  );
  assert.ok(
    dashboardSrc.includes('homeSessionState.movieNightIndex') &&
      dashboardSrc.includes('activeIndex={movieNightIndex}'),
    'Dashboard deve preservar o índice selecionado em Noite de cinema ao voltar dos detalhes'
  );
  assert.ok(
    movieNightSrc.includes('relative w-full lg:h-[440px]') &&
      movieNightSrc.includes('lg:w-[70%]') &&
      movieNightSrc.includes('w-[34%] bg-gradient-to-r from-[#050507]') &&
      movieNightSrc.includes('rounded-[20px]') &&
      movieNightSrc.includes("preset: 'backdrop'") &&
      movieNightSrc.includes('hasBackdropArtwork') &&
      movieNightSrc.includes('data-panoramic-placeholder="true"') &&
      movieNightSrc.includes('Ver detalhes') &&
      movieNightSrc.includes('Ir para filme') &&
      movieNightSrc.includes('AUTO_ADVANCE_INTERVAL_MS = 7000') &&
      movieNightSrc.includes('visibilitychange') &&
      movieNightSrc.includes("prefersReducedMotion ? 'transition-all duration-150' : 'transition-all duration-300'") &&
      movieNightSrc.includes('transition-opacity duration-300 ease-out') &&
      movieNightSrc.includes('transition-opacity duration-150 ease-out') &&
      movieNightSrc.includes('visibleBackdrop') &&
      movieNightSrc.includes('incomingBackdrop') &&
      movieNightSrc.includes('onMouseEnter') &&
      movieNightSrc.includes('onFocusCapture') &&
      movieNightSrc.includes('onIndexChangeRef') &&
      movieNightSrc.includes('e.detail > 0') &&
      movieNightSrc.includes('getBoundingClientRect') &&
      movieNightSrc.includes('threshold: [0, 0.15, 0.5]') &&
      !movieNightSrc.includes('Filme anterior') &&
      !movieNightSrc.includes('{safeIndex + 1} / {totalItems}'),
    'MovieNightRow deve ter rotação automática pausável, bolinhas indicadoras sem setas/contador, ~40/60 de degradê/backdrop e preservação de índice'
  );
  assert.ok(
    mediaRowSrc.includes('deferImages') && mediaRowSrc.includes('IntersectionObserver'),
    'MediaRow deve suportar deferImages com IntersectionObserver para Redescubra sua biblioteca'
  );

  // Garante recordHomeExposure remove IDs antigos fora do catálogo válido
  const cleaned = recordHomeExposure('user-clean', 'http://srv-c:8096', ['keep-1'], ['keep-1', 'keep-2']);
  assert.equal(cleaned.lastShown['keep-1'], 1);
  console.log('✓ 14. Posição na Home, responsividade, lazy-load e estabilidade no retorno validados');
}

// 15. Exclusão de "Cinema TV" e "Documentário" da rotação da Home (inclusive de ciclo já salvo)
{
  localStorage.clear();
  setServerUrl('http://192.168.1.100:8096');

  // Testa selectNextGenreBatch com ciclo previamente salvo contendo os dois gêneros excluídos
  const batchRes = selectNextGenreBatch(
    ['Ação', 'Cinema TV', 'Comédia', 'Documentário', 'Drama', 'Terror'],
    { remaining: ['Cinema TV', 'Documentário', 'Ação', 'Drama'], lastFirstGenre: 'Terror' },
    4
  );
  assert.equal(batchRes.selected.length, 4);
  assert.equal(batchRes.selected.includes('Cinema TV'), false);
  assert.equal(batchRes.selected.includes('Documentário'), false);
  assert.equal(batchRes.nextState.remaining.includes('Cinema TV'), false);
  assert.equal(batchRes.nextState.remaining.includes('Documentário'), false);

  // Testa loadRotatingGenreRows com /Genres retornando Cinema TV e Documentário + estado em cache
  const rotKey = 'lypeflix_home_genre_rot_v1_http%3A%2F%2F192.168.1.100%3A8096_user-excl';
  localStorage.setItem(
    rotKey,
    JSON.stringify({
      remaining: ['Cinema TV', 'Documentário', 'Ação', 'Comédia'],
      lastFirstGenre: 'Drama',
      lastSelected: ['Drama', 'Terror', 'Ficção', 'Suspense'],
    })
  );

  const genresReturned = ['Ação', 'Cinema TV', 'Comédia', 'Documentário', 'Drama', 'Ficção', 'Terror'];
  const cachedMovies = genresReturned.flatMap((g) => [
    makeMovie(`${g}-1`, `${g} 1`, [g]),
    makeMovie(`${g}-2`, `${g} 2`, [g]),
  ]);

  for (let open = 0; open < 3; open++) {
    const rows = await loadRotatingGenreRows('user-excl', 'http://192.168.1.100:8096', 9500 + open, {
      maxRows: 4,
      cachedMovies,
      fetchFn: async () => ({ Items: genresReturned.map((Name) => ({ Name })) }),
    });
    assert.equal(rows.length, 4, 'Deve preencher as 4 fileiras com os outros gêneros elegíveis');
    const names = rows.map((r) => r.genre);
    assert.equal(names.includes('Cinema TV'), false, 'Cinema TV não deve aparecer na Home');
    assert.equal(names.includes('Documentário'), false, 'Documentário não deve aparecer na Home');
    assert.equal(new Set(names).size, 4, 'Não pode repetir gênero na mesma Home');
  }
  console.log('✓ 15. Exclusão de "Cinema TV" e "Documentário" da rotação da Home validada');
}

clearServerUrl();
console.log('--- Todos os 15 testes de homeRows.js passaram com sucesso! ---');
