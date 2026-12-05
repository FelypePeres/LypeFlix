// src/api/itemPreparation.test.js
import assert from 'node:assert/strict';

// Mock mínimo de localStorage e sessionStorage para ambiente Node
function createStorageMock() {
  const store = new Map();
  return {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
  };
}

globalThis.localStorage = createStorageMock();
globalThis.sessionStorage = createStorageMock();

localStorage.setItem('jellyfin_server_url', 'http://localhost:8096');
localStorage.setItem('jellyfin_user_id', 'user-1');
localStorage.setItem('jellyfin_token', 'token-abc');

const {
  MOVIE_PREP_WINDOW_MS,
  MAX_CONSECUTIVE_POLL_ERRORS,
  hasPlayableMedia,
  evaluateItemPreparation,
  observeItems,
  getItemPreparationState,
  getPendingPreparationIds,
  pollPendingItems,
  reportSeriesEpisodesState,
  handleJellyfinSocketMessage,
  startPreparationMonitor,
  stopPreparationMonitor,
  clearItemQueryError,
  resetPreparationTracker,
  subscribeItemUpdates,
} = await import('./itemPreparation.js');

console.log('--- Iniciando Testes Unitários: itemPreparation.js ---');

// 1. Vários filmes adicionados juntos com capas chegando em momentos diferentes
{
  resetPreparationTracker();
  sessionStorage.clear();
  const now = Date.now();
  const recentDate = new Date(now - 30_000).toISOString();

  const movieA = { Id: 'm-a', Name: 'Filme A', Type: 'Movie', DateCreated: recentDate, ImageTags: {} };
  const movieB = { Id: 'm-b', Name: 'Filme B', Type: 'Movie', DateCreated: recentDate, ImageTags: {} };
  const movieC = { Id: 'm-c', Name: 'Filme C', Type: 'Movie', DateCreated: recentDate, ImageTags: {} };

  observeItems([movieA, movieB, movieC], now);
  assert.equal(getItemPreparationState(movieA, now).isPreparing, true);
  assert.equal(getItemPreparationState(movieB, now).isPreparing, true);
  assert.equal(getItemPreparationState(movieC, now).isPreparing, true);
  assert.deepEqual(getPendingPreparationIds().sort(), ['m-a', 'm-b', 'm-c']);

  // Mock fetch: primeiro lote retorna capa só para Filme A
  let requestedIds = [];
  const receivedUpdates = [];
  const unsub = subscribeItemUpdates((items) => receivedUpdates.push(...items));

  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    requestedIds = (parsed.searchParams.get('Ids') || '').split(',').filter(Boolean);
    const items = requestedIds.map((id) => {
      if (id === 'm-a') {
        return { ...movieA, ImageTags: { Primary: 'poster-a' } };
      }
      return id === 'm-b' ? movieB : movieC;
    });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ Items: items }),
    };
  };

  await pollPendingItems();
  assert.deepEqual(requestedIds.sort(), ['m-a', 'm-b', 'm-c']);
  assert.equal(getItemPreparationState(movieA).isPreparing, false);
  assert.equal(getItemPreparationState(movieB).isPreparing, true);
  assert.equal(getItemPreparationState(movieC).isPreparing, true);
  assert.deepEqual(getPendingPreparationIds().sort(), ['m-b', 'm-c']);
  assert.ok(receivedUpdates.some((i) => i.Id === 'm-a' && i.ImageTags?.Primary === 'poster-a'));

  // Segundo lote: capa chega para Filme B, Filme C ainda pendente
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    requestedIds = (parsed.searchParams.get('Ids') || '').split(',').filter(Boolean);
    const items = requestedIds.map((id) =>
      id === 'm-b' ? { ...movieB, ImageTags: { Primary: 'poster-b' } } : movieC
    );
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ Items: items }),
    };
  };

  await pollPendingItems();
  assert.deepEqual(requestedIds, ['m-b', 'm-c']);
  assert.equal(getItemPreparationState(movieB).isPreparing, false);
  assert.equal(getItemPreparationState(movieC).isPreparing, true);
  assert.deepEqual(getPendingPreparationIds(), ['m-c']);

  // Após expirar a janela do Filme C, ele sai da preparação e reobservar NÃO reinicia a janela
  const afterWindow = now + MOVIE_PREP_WINDOW_MS + 1000;
  const expiredState = getItemPreparationState(movieC, afterWindow);
  assert.equal(expiredState.isPreparing, false);
  assert.equal(expiredState.isTimedOut, true);

  observeItems([movieC], afterWindow);
  assert.equal(getItemPreparationState(movieC, afterWindow).isPreparing, false);
  assert.deepEqual(getPendingPreparationIds(), []);

  unsub();
  console.log('✓ 1. Lote de filmes acompanhados separadamente (capas em tempos diferentes + timeout sem reinício)');
}

// 2. Filme antigo sem capa ou metadados NÃO entra em preparação
{
  resetPreparationTracker();
  sessionStorage.clear();
  const now = Date.now();
  const oldDate = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();

  const oldMovie = {
    Id: 'm-old',
    Name: 'Filme Antigo Sem Capa',
    Type: 'Movie',
    DateCreated: oldDate,
    ImageTags: {},
    Overview: '',
  };

  observeItems([oldMovie], now);
  const state = getItemPreparationState(oldMovie, now);
  assert.equal(state.isPreparing, false);
  assert.equal(state.reason, 'not_recent');
  assert.deepEqual(getPendingPreparationIds(), []);
  console.log('✓ 2. Filme antigo sem capa/sinopse permanece fora de preparação');
}

// 3. Série nova aberta antes de chegar o primeiro episódio
{
  resetPreparationTracker();
  sessionStorage.clear();
  const now = Date.now();
  const recentDate = new Date(now - 20_000).toISOString();

  const newSeries = {
    Id: 's-1',
    Name: 'Série Nova',
    Type: 'Series',
    DateCreated: recentDate,
    ImageTags: { Primary: 'series-poster' },
    RecursiveItemCount: 0,
    ChildCount: 0,
  };

  observeItems([newSeries], now);
  let state = getItemPreparationState(newSeries, now);
  assert.equal(state.isPreparing, true);
  assert.equal(state.reason, 'awaiting_episodes');
  assert.equal(state.hasArtwork, true);

  // Confirmação explícita de 0 episódios mantém em preparação
  reportSeriesEpisodesState(newSeries, 0, now);
  assert.equal(getItemPreparationState(newSeries, now).isPreparing, true);

  // Chegada do primeiro episódio encerra espera inicial quando não há RefreshProgress ativo
  reportSeriesEpisodesState(newSeries, 1, now + 5000);
  state = getItemPreparationState(newSeries, now + 5000);
  assert.equal(state.isPreparing, false);
  assert.equal(state.reason, 'settled');
  assert.deepEqual(getPendingPreparationIds(), []);
  console.log('✓ 3. Série nova sem episódios exibe espera e encerra ao chegar o primeiro episódio');
}

// 4. Filme reproduzível pode ser aberto e reproduzido mesmo com arte pendente
{
  resetPreparationTracker();
  sessionStorage.clear();
  const now = Date.now();
  const recentDate = new Date(now - 15_000).toISOString();

  const playableMovieNoArt = {
    Id: 'm-play',
    Name: 'Filme Reproduzível Sem Capa',
    Type: 'Movie',
    DateCreated: recentDate,
    ImageTags: {},
    MediaSources: [{ Id: 'ms-1', Path: '/zurg/movies/filme.mkv' }],
    RunTimeTicks: 7200 * 10000000,
  };

  observeItems([playableMovieNoArt], now);
  const state = getItemPreparationState(playableMovieNoArt, now);
  assert.equal(state.isPreparing, true);
  assert.equal(state.reason, 'awaiting_artwork');
  assert.equal(hasPlayableMedia(playableMovieNoArt), true);
  assert.equal(state.playable, true);

  // Filme com MediaSources vazio ou LocationType Virtual não é reproduzível ainda
  const unplayableMovie = {
    ...playableMovieNoArt,
    Id: 'm-virtual',
    MediaSources: [],
    RunTimeTicks: 0,
  };
  assert.equal(hasPlayableMedia(unplayableMovie), false);
  console.log('✓ 4. Filme reproduzível libera reprodução mesmo com capa pendente');
}

// 5. WebSocket RefreshProgress (sinal por item) e LibraryChanged (gatilho, não conclusão)
{
  resetPreparationTracker();
  sessionStorage.clear();
  const now = Date.now();
  const oldDate = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();

  const existingMovie = {
    Id: 'm-refresh',
    Name: 'Filme em Refresh Manual',
    Type: 'Movie',
    DateCreated: oldDate,
    ImageTags: { Primary: 'existing-poster' },
  };

  // RefreshProgress < 100 ativa preparação mesmo já tendo capa
  handleJellyfinSocketMessage(
    { MessageType: 'RefreshProgress', Data: { ItemId: 'm-refresh', Progress: 45 } },
    now
  );
  let state = getItemPreparationState(existingMovie, now);
  assert.equal(state.isPreparing, true);
  assert.equal(state.reason, 'refresh_progress');

  // RefreshProgress 100 encerra o sinal ativo
  handleJellyfinSocketMessage(
    { MessageType: 'RefreshProgress', Data: { ItemId: 'm-refresh', Progress: 100 } },
    now + 2000
  );
  state = getItemPreparationState(existingMovie, now + 2000);
  assert.equal(state.isPreparing, false);

  // LibraryChanged.ItemsAdded registra novo item sem marcar como concluído
  handleJellyfinSocketMessage(
    { MessageType: 'LibraryChanged', Data: { ItemsAdded: ['m-ws-added'], ItemsUpdated: [], ItemsRemoved: [] } },
    now
  );
  const wsAddedMovie = {
    Id: 'm-ws-added',
    Name: 'Adicionado via Evento',
    Type: 'Movie',
    ImageTags: {},
  };
  observeItems([wsAddedMovie], now);
  assert.equal(getItemPreparationState(wsAddedMovie, now).isPreparing, true);
  console.log('✓ 5. Sinais WebSocket RefreshProgress e LibraryChanged tratados corretamente');
}

// 6. Diferenciação entre falha de consulta e preparação
{
  resetPreparationTracker();
  sessionStorage.clear();
  const now = Date.now();
  const recentDate = new Date(now - 10_000).toISOString();
  const movieErr = { Id: 'm-err', Name: 'Filme Erro', Type: 'Movie', DateCreated: recentDate, ImageTags: {} };

  observeItems([movieErr], now);
  assert.equal(getItemPreparationState(movieErr, now).isPreparing, true);

  globalThis.fetch = async () => {
    throw new Error('Falha de rede simulada');
  };

  for (let i = 0; i < MAX_CONSECUTIVE_POLL_ERRORS; i++) {
    await pollPendingItems();
  }

  const errState = getItemPreparationState(movieErr, now);
  assert.equal(errState.isPreparing, false);
  assert.equal(errState.isError, true);
  assert.equal(errState.reason, 'query_error');
  assert.deepEqual(getPendingPreparationIds(), []);

  clearItemQueryError('m-err');
  assert.equal(getItemPreparationState(movieErr, now).isError, false);
  console.log('✓ 6. Falha de consulta diferenciada de preparação e encerramento da sondagem');
}

// 7. Reavaliação pura: janela de arte em série com episódios
{
  const now = Date.now();
  const recentDate = new Date(now - 10_000).toISOString();
  const seriesWithEpsNoPoster = {
    Id: 's-no-art',
    Name: 'Série Com Episódios Sem Capa',
    Type: 'Series',
    DateCreated: recentDate,
    RecursiveItemCount: 3,
    ImageTags: {},
  };

  const within = evaluateItemPreparation(
    seriesWithEpsNoPoster,
    { firstTrackedAt: now - 20_000, deadlineAt: now + 160_000, artworkDeadlineAt: now + 70_000 },
    now
  );
  assert.equal(within.isPreparing, true);
  assert.equal(within.reason, 'awaiting_artwork');

  const afterArt = evaluateItemPreparation(
    seriesWithEpsNoPoster,
    { firstTrackedAt: now - 100_000, deadlineAt: now + 80_000, artworkDeadlineAt: now - 10_000 },
    now
  );
  assert.equal(afterArt.isPreparing, false);
  assert.equal(afterArt.isTimedOut, true);
  console.log('✓ 7. Série com episódios mas sem capa respeita janela curta de arte');
}

// 8. WebSocket KeepAlive: ack do servidor não gera eco imediato (previne loop infinito de ping-pong)
{
  resetPreparationTracker();
  sessionStorage.clear();

  const origWebSocket = globalThis.WebSocket;
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;

  const createdSockets = [];
  const intervals = [];
  let nextIntervalId = 1;

  class MockWebSocket {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.OPEN;
      this.sent = [];
      this.closed = false;
      createdSockets.push(this);
    }
    send(data) {
      this.sent.push(data);
    }
    close() {
      this.closed = true;
      this.readyState = 3;
    }
  }

  globalThis.WebSocket = MockWebSocket;
  globalThis.setInterval = (fn, delay) => {
    const id = nextIntervalId++;
    intervals.push({ id, fn, delay, cleared: false });
    return id;
  };
  globalThis.clearInterval = (id) => {
    const entry = intervals.find((i) => i.id === id);
    if (entry) entry.cleared = true;
  };

  try {
    startPreparationMonitor({
      userId: 'user-1',
      serverUrl: 'http://localhost:8096',
      token: 'token-abc',
    });

    assert.equal(createdSockets.length, 1);
    const ws = createdSockets[0];

    // Servidor envia ForceKeepAlive (60s) -> agenda apenas 1 timer de 30s sem disparar rajada
    ws.onmessage({ data: JSON.stringify({ MessageType: 'ForceKeepAlive', Data: 60 }) });
    assert.equal(intervals.length, 1);
    assert.equal(intervals[0].delay, 30_000);
    assert.equal(ws.sent.length, 0);

    // Timer periódico dispara 1 KeepAlive
    intervals[0].fn();
    assert.equal(ws.sent.length, 1);
    assert.deepEqual(JSON.parse(ws.sent[0]), { MessageType: 'KeepAlive' });

    // Servidor responde com KeepAlive (ack) -> cliente NÃO deve reenviar KeepAlive
    ws.onmessage({ data: JSON.stringify({ MessageId: 'srv-ack-1', MessageType: 'KeepAlive' }) });
    ws.onmessage({ data: JSON.stringify({ MessageId: 'srv-ack-2', MessageType: 'KeepAlive' }) });
    assert.equal(ws.sent.length, 1);

    stopPreparationMonitor();
    assert.equal(intervals[0].cleared, true);
    assert.equal(ws.closed, true);
  } finally {
    stopPreparationMonitor();
    globalThis.WebSocket = origWebSocket;
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
  }

  console.log('✓ 8. WebSocket KeepAlive do servidor é ignorado sem eco (zero loop de ping-pong)');
}

resetPreparationTracker();
console.log('\nTODOS OS TESTES DE PREPARAÇÃO FORAM EXECUTADOS COM SUCESSO!');
