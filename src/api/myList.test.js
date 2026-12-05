// src/api/myList.test.js
import test from 'node:test';
import assert from 'node:assert/strict';

// Mock do localStorage para o ambiente Node
if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

import {
  getMyListEntries,
  isInMyList,
  addToMyList,
  removeFromMyList,
  toggleMyList,
  subscribeMyList,
  updateMyListItemUserData,
  refreshMyListItems,
  resolveMyListTarget,
} from './myList.js';

const SERVER_A = 'http://192.168.1.10:8096';
const SERVER_B = 'http://192.168.1.20:8096';
const USER_1 = 'user-1';
const USER_2 = 'user-2';

function setupEnv(serverUrl = SERVER_A, userId = USER_1) {
  localStorage.clear();
  localStorage.setItem('jellyfin_server_url', serverUrl);
  localStorage.setItem('jellyfin_user_id', userId);
}

test('1. Adiciona filme e série, ordena mais recentes primeiro e notifica ouvintes', () => {
  setupEnv();

  let notifications = 0;
  const unsubscribe = subscribeMyList(() => {
    notifications += 1;
  });

  const movie = {
    Id: 'movie-1',
    Name: 'Interestelar',
    Type: 'Movie',
    ProductionYear: 2014,
    UserData: { Played: false },
  };
  const series = {
    Id: 'series-1',
    Name: 'Severance',
    Type: 'Series',
    ProductionYear: 2022,
  };

  addToMyList(movie, USER_1, SERVER_A, () => 1000);
  addToMyList(series, USER_1, SERVER_A, () => 2000);

  const entries = getMyListEntries(USER_1, SERVER_A);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].id, 'series-1');
  assert.equal(entries[1].id, 'movie-1');
  assert.equal(isInMyList(movie, USER_1, SERVER_A), true);
  assert.equal(isInMyList(series, USER_1, SERVER_A), true);
  assert.equal(notifications, 2);

  const removed = toggleMyList(movie, USER_1, SERVER_A);
  assert.equal(removed.saved, false);
  assert.equal(isInMyList(movie, USER_1, SERVER_A), false);
  assert.equal(isInMyList(series, USER_1, SERVER_A), true);
  assert.equal(notifications, 3);

  unsubscribe();
});

test('2. Evita duplicatas ao adicionar o mesmo título repetidamente', () => {
  setupEnv();
  const movie = { Id: 'movie-dup', Name: 'Duna', Type: 'Movie' };

  addToMyList(movie, USER_1, SERVER_A, () => 1000);
  addToMyList(movie, USER_1, SERVER_A, () => 5000);

  const entries = getMyListEntries(USER_1, SERVER_A);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].addedAt, 1000);
});

test('3. Resolve episódio para a série inteira', () => {
  setupEnv();
  const episode = {
    Id: 'ep-101',
    Name: 'Piloto',
    Type: 'Episode',
    SeriesId: 'series-99',
    SeriesName: 'Dark',
    SeriesPrimaryImageTag: 'tag-dark',
  };

  const target = resolveMyListTarget(episode);
  assert.equal(target.id, 'series-99');
  assert.equal(target.type, 'Series');

  addToMyList(episode, USER_1, SERVER_A, () => 3000);
  assert.equal(isInMyList({ Id: 'series-99', Type: 'Series' }, USER_1, SERVER_A), true);
  assert.equal(isInMyList(episode, USER_1, SERVER_A), true);

  const entries = getMyListEntries(USER_1, SERVER_A);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].item.Name, 'Dark');
  assert.equal(entries[0].item.Type, 'Series');
});

test('4. Persiste entre sessões e isola por servidor e conta do Jellyfin', () => {
  setupEnv(SERVER_A, USER_1);
  const movieA1 = { Id: 'm-a1', Name: 'Filme A1', Type: 'Movie' };
  const movieB1 = { Id: 'm-b1', Name: 'Filme B1', Type: 'Movie' };
  const movieA2 = { Id: 'm-a2', Name: 'Filme A2', Type: 'Movie' };

  addToMyList(movieA1, USER_1, SERVER_A, () => 100);
  addToMyList(movieB1, USER_1, SERVER_B, () => 200);
  addToMyList(movieA2, USER_2, SERVER_A, () => 300);

  assert.deepEqual(
    getMyListEntries(USER_1, SERVER_A).map((e) => e.id),
    ['m-a1']
  );
  assert.deepEqual(
    getMyListEntries(USER_1, SERVER_B).map((e) => e.id),
    ['m-b1']
  );
  assert.deepEqual(
    getMyListEntries(USER_2, SERVER_A).map((e) => e.id),
    ['m-a2']
  );

  // Simula reabertura: limpa cache em memória lendo outro escopo e volta para USER_1/SERVER_A
  getMyListEntries(USER_2, SERVER_B);
  const restored = getMyListEntries(USER_1, SERVER_A);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].id, 'm-a1');
});

test('5. Mantém títulos salvos mesmo após marcados como assistidos', () => {
  setupEnv();
  const watchedMovie = {
    Id: 'm-watched',
    Name: 'Oppenheimer',
    Type: 'Movie',
    UserData: { Played: false },
  };

  addToMyList(watchedMovie, USER_1, SERVER_A, () => 100);
  updateMyListItemUserData('m-watched', { Played: true }, USER_1, SERVER_A);

  const entries = getMyListEntries(USER_1, SERVER_A);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].item.UserData.Played, true);
  assert.equal(isInMyList(watchedMovie, USER_1, SERVER_A), true);

  refreshMyListItems(
    [{ Id: 'm-watched', Name: 'Oppenheimer (4K)', Type: 'Movie', UserData: { Played: true } }],
    USER_1,
    SERVER_A
  );
  const refreshed = getMyListEntries(USER_1, SERVER_A);
  assert.equal(refreshed.length, 1);
  assert.equal(refreshed[0].item.Name, 'Oppenheimer (4K)');
  assert.equal(refreshed[0].item.UserData.Played, true);

  removeFromMyList('m-watched', USER_1, SERVER_A);
  assert.equal(getMyListEntries(USER_1, SERVER_A).length, 0);
});
