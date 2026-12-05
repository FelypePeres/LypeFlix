// lypeflix/src/api/roulette.test.js
import assert from 'node:assert/strict';

// Mock do localStorage para ambiente Node.js
if (typeof globalThis.localStorage === 'undefined') {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) || null,
    setItem: (key, val) => storage.set(key, String(val)),
    removeItem: (key) => storage.delete(key),
    clear: () => storage.clear(),
  };
}

import { setServerUrl, clearServerUrl } from './jellyfin.js';
import {
  MAX_ROULETTE_RING_ITEMS,
  filterEligibleItems,
  extractAvailableGenres,
  pickUniformWinner,
  buildRouletteRing,
  prepareSpinRing,
  computeSpinTargetAngle,
  easeRoulette,
  computeCylinderCardPose,
  fetchEligibleCatalog,
} from './roulette.js';

console.log('--- Iniciando Testes Unitários da Roleta do LypeFlix ---');
setServerUrl('http://192.168.1.100:8096');

// 1. Paginação completa e filtragem estrita de tipo em fetchEligibleCatalog
{
  const pages = [
    Array.from({ length: 100 }, (_, i) => ({
      Id: `series-${i + 1}`,
      Type: 'Series',
      Name: `Série ${i + 1}`,
      Genres: i % 2 === 0 ? ['Drama'] : ['Sci-Fi'],
    })),
    [
      ...Array.from({ length: 45 }, (_, i) => ({
        Id: `series-${101 + i}`,
        Type: 'Series',
        Name: `Série ${101 + i}`,
        Genres: ['Ação'],
      })),
      // Itens de tipos indevidos ou duplicados devem ser descartados
      { Id: 'ep-1', Type: 'Episode', Name: 'Episódio 1' },
      { Id: 'season-1', Type: 'Season', Name: 'Temporada 1' },
      { Id: 'series-1', Type: 'Series', Name: 'Série 1 duplicada' },
    ],
  ];

  const calls = [];
  const mockFetch = async (endpoint) => {
    calls.push(endpoint);
    if (endpoint.includes('StartIndex=0')) {
      return { Items: pages[0], TotalRecordCount: 148 };
    }
    if (endpoint.includes('StartIndex=100')) {
      return { Items: pages[1], TotalRecordCount: 148 };
    }
    return { Items: [], TotalRecordCount: 148 };
  };

  const result = await fetchEligibleCatalog({
    userId: 'user-1',
    itemType: 'Series',
    fetchFn: mockFetch,
    pageSize: 100,
  });

  assert.equal(calls.length, 2, 'Deve consultar todas as páginas até atingir TotalRecordCount');
  assert.equal(result.length, 145, 'Deve retornar todas as 145 séries únicas, excluindo episódios, temporadas e duplicatas');
  assert.ok(result.every((item) => item.Type === 'Series'));
  assert.ok(result.some((item) => item.Id === 'series-145'), 'Títulos além da primeira página devem estar incluídos');
  console.log('✓ 1. fetchEligibleCatalog pagina além da 1ª página e exclui episódios/temporadas');
}

// 2. Extração de gêneros disponíveis por tipo e filtragem de elegíveis
{
  const mixedItems = [
    { Id: 'm1', Type: 'Movie', Name: 'Filme 1', Genres: ['Terror', 'Suspense'] },
    { Id: 'm2', Type: 'Movie', Name: 'Filme 2', Genres: ['Ação', 'Terror'] },
    { Id: 's1', Type: 'Series', Name: 'Série 1', Genres: ['Comédia', 'Drama'] },
    { Id: 'ep1', Type: 'Episode', Name: 'Ep 1', Genres: ['Animação'] },
  ];

  const movieGenres = extractAvailableGenres(mixedItems, 'Movie');
  assert.deepEqual(movieGenres, ['Ação', 'Suspense', 'Terror']);

  const seriesGenres = extractAvailableGenres(mixedItems, 'Series');
  assert.deepEqual(seriesGenres, ['Comédia', 'Drama']);

  const horrorMovies = filterEligibleItems(mixedItems, 'Movie', 'Terror');
  assert.deepEqual(horrorMovies.map((i) => i.Id), ['m1', 'm2']);

  const allSeries = filterEligibleItems(mixedItems, 'Series', '');
  assert.deepEqual(allSeries.map((i) => i.Id), ['s1']);
  console.log('✓ 2. Extração de gêneros por tipo e filtragem de elegíveis validadas');
}

// 3. Sorteio uniforme em todo o catálogo (incluindo itens além da 1ª página)
{
  const catalog = Array.from({ length: 250 }, (_, idx) => ({
    Id: `movie-${idx}`,
    Type: 'Movie',
    Name: `Filme ${idx}`,
  }));

  const first = pickUniformWinner(catalog, () => 0);
  const beyondPage1 = pickUniformWinner(catalog, () => 0.72);
  const last = pickUniformWinner(catalog, () => 0.9999);

  assert.equal(first.Id, 'movie-0');
  assert.equal(beyondPage1.Id, 'movie-180');
  assert.equal(last.Id, 'movie-249');
  assert.equal(pickUniformWinner([]), null);
  console.log('✓ 3. Sorteio uniforme cobre todo o catálogo além da primeira página');
}

// 4. Montagem do anel: inclui vencedor, limita a 12 e evita duplicatas visuais
{
  const bigPool = Array.from({ length: 80 }, (_, idx) => ({
    Id: `item-${idx}`,
    Type: 'Movie',
    Name: `Item ${idx}`,
  }));
  const winner = bigPool[67];
  const { ringItems, winnerIndex } = buildRouletteRing(bigPool, winner, MAX_ROULETTE_RING_ITEMS);

  assert.equal(ringItems.length, MAX_ROULETTE_RING_ITEMS);
  assert.ok(winnerIndex >= 0 && winnerIndex < ringItems.length);
  assert.equal(ringItems[winnerIndex].Id, winner.Id);
  assert.equal(new Set(ringItems.map((i) => i.Id)).size, ringItems.length, 'Não deve haver duplicatas no anel');

  // Poucos títulos elegíveis (ex: 3 e 1) e catálogo vazio
  const smallPool = bigPool.slice(0, 3);
  const smallRing = buildRouletteRing(smallPool, smallPool[2]);
  assert.equal(smallRing.ringItems.length, 3);
  assert.equal(smallRing.ringItems[smallRing.winnerIndex].Id, smallPool[2].Id);

  const singleRing = buildRouletteRing([smallPool[0]], smallPool[0]);
  assert.equal(singleRing.ringItems.length, 1);
  assert.equal(singleRing.winnerIndex, 0);

  const emptyRing = buildRouletteRing([], null);
  assert.equal(emptyRing.ringItems.length, 0);
  assert.equal(emptyRing.winnerIndex, -1);
  console.log('✓ 4. buildRouletteRing garante vencedor no anel, sem duplicatas e com fallback para poucos títulos');
}

// 5. Ângulo de parada coloca o vencedor exatamente no centro (0° mod 360°) em giros consecutivos
{
  let angle = 0;
  const scenarios = [
    { totalSlots: 12, winnerIndex: 5, fullTurns: 3 },
    { totalSlots: 12, winnerIndex: 0, fullTurns: 3 },
    { totalSlots: 7, winnerIndex: 4, fullTurns: 3 },
    { totalSlots: 2, winnerIndex: 1, fullTurns: 3 },
    { totalSlots: 1, winnerIndex: 0, fullTurns: 3 },
  ];

  for (const s of scenarios) {
    const nextAngle = computeSpinTargetAngle({
      currentAngle: angle,
      winnerIndex: s.winnerIndex,
      totalSlots: s.totalSlots,
      fullTurns: s.fullTurns,
    });
    assert.ok(nextAngle > angle, 'O giro deve avançar no sentido positivo');

    const step = 360 / s.totalSlots;
    const winnerFinalAngle = ((s.winnerIndex * step + nextAngle) % 360 + 360) % 360;
    const distanceFromCenter = Math.min(winnerFinalAngle, Math.abs(360 - winnerFinalAngle));
    assert.ok(distanceFromCenter < 1e-6, `Vencedor deve parar exatamente no centro (0°), obteve ${winnerFinalAngle}`);

    const pose = computeCylinderCardPose({
      index: s.winnerIndex,
      totalSlots: s.totalSlots,
      rotationDeg: nextAngle,
    });
    assert.equal(pose.isFront, true, 'Vencedor final deve estar marcado como frente');
    assert.ok(Math.abs(pose.x) < 1e-4, 'Vencedor final deve ter x = 0');

    angle = nextAngle;
  }
  console.log('✓ 5. computeSpinTargetAngle alinha o vencedor no centro em giros consecutivos');
}

// 6. Curva de aceleração/desaceleração e geometria 3D de profundidade
{
  assert.equal(easeRoulette(0), 0);
  assert.equal(easeRoulette(1), 1);

  let prev = -1;
  for (let i = 0; i <= 100; i++) {
    const val = easeRoulette(i / 100);
    assert.ok(val >= prev, 'Curva de easing deve ser monotonicamente não decrescente');
    prev = val;
  }

  // Arranque rápido seguido de desaceleração contínua até os últimos instantes
  assert.ok(easeRoulette(0.25) > 0.45, 'Início do giro deve ganhar velocidade rapidamente');
  const d1 = easeRoulette(0.2) - easeRoulette(0.1);
  const d2 = easeRoulette(0.5) - easeRoulette(0.4);
  const d3 = easeRoulette(0.8) - easeRoulette(0.7);
  const d4 = easeRoulette(1.0) - easeRoulette(0.9);
  assert.ok(d1 > d2 && d2 > d3 && d3 > d4 && d4 > 0, 'Velocidade deve cair continuamente até parar suavemente no final');

  const frontPose = computeCylinderCardPose({ index: 0, totalSlots: 12, rotationDeg: 0 });
  const sidePose = computeCylinderCardPose({ index: 3, totalSlots: 12, rotationDeg: 0 });
  const backPose = computeCylinderCardPose({ index: 6, totalSlots: 12, rotationDeg: 0 });

  assert.ok(frontPose.scale > sidePose.scale && sidePose.scale > backPose.scale, 'Frente deve ser maior que laterais e fundo');
  assert.ok(frontPose.opacity > sidePose.opacity && sidePose.opacity > backPose.opacity, 'Frente deve ser mais nítida/visível');
  assert.ok(frontPose.zIndex > sidePose.zIndex && sidePose.zIndex > backPose.zIndex, 'Frente deve ficar na camada superior');
  assert.ok(Math.abs(sidePose.rotY) > 30, 'Laterais devem ficar inclinadas ao redor do cilindro');
  assert.ok(backPose.blur > 0, 'Capas de trás devem ter leve desfoque de profundidade');
  console.log('✓ 6. Easing (acelera e desacelera) e poses 3D em profundidade validados');
}

clearServerUrl();

// 7. prepareSpinRing preserva os pôsteres montados e só troca 1 slot traseiro quando necessário
{
  const pool = Array.from({ length: 30 }, (_, idx) => ({
    Id: `m-${idx}`,
    Type: 'Movie',
    Name: `Filme ${idx}`,
  }));
  const initialRing = pool.slice(0, 12);

  // Caso A: vencedor já está no anel -> mantém exatamente o mesmo array
  const sameRingRes = prepareSpinRing(initialRing, pool, pool[4], 0, 12);
  assert.equal(sameRingRes.ringItems, initialRing);
  assert.equal(sameRingRes.winnerIndex, 4);

  // Caso B: vencedor fora do anel -> substitui apenas o slot de trás (índice 6 em ângulo 0°), mantendo frente e laterais
  const newWinner = pool[25];
  const swappedRes = prepareSpinRing(initialRing, pool, newWinner, 0, 12);
  assert.equal(swappedRes.ringItems.length, 12);
  assert.equal(swappedRes.winnerIndex, 6);
  assert.equal(swappedRes.ringItems[6].Id, 'm-25');
  assert.equal(swappedRes.ringItems[0].Id, 'm-0', 'Pôster da frente deve permanecer montado');
  console.log('✓ 7. prepareSpinRing preserva capas montadas e troca apenas o fundo quando necessário');
}

console.log('--- Todos os testes da Roleta passaram com sucesso! ---');
