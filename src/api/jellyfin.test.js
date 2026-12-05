// lypeflix/src/api/jellyfin.test.js
import assert from 'node:assert/strict';
import {
  setServerUrl,
  clearServerUrl,
  getServerUrl,
  bumpImageCacheBuster,
  getImageVersion,
  getItemImageUrl,
  IMAGE_PRESETS,
  IMAGE_FIELDS,
  markImageLoaded,
  isImageLoaded,
} from './jellyfin.js';

console.log('--- Iniciando Testes Unitários da Etapa 1: jellyfin.js ---');

// Mock do localStorage para ambiente Node.js caso não esteja definido
if (typeof globalThis.localStorage === 'undefined') {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) || null,
    setItem: (key, val) => storage.set(key, String(val)),
    removeItem: (key) => storage.delete(key),
    clear: () => storage.clear(),
  };
}

// Configura URL base para os testes
setServerUrl('http://192.168.1.100:8096');
assert.equal(getServerUrl(), 'http://192.168.1.100:8096');

// 1. URLs idênticas para o mesmo item, tipo e preset (Estabilidade e Determinismo)
{
  const item = {
    Id: 'movie-1',
    Name: 'Filme Teste',
    Type: 'Movie',
    ImageTags: { Primary: 'tag-primary-123' },
  };

  const url1 = getItemImageUrl(item, { type: 'Primary', preset: 'poster' });
  const url2 = getItemImageUrl(item, { type: 'Primary', preset: 'poster' });
  const url3 = getItemImageUrl(item, 'poster');

  assert.equal(url1, url2, 'URLs sucessivas devem ser estritamente idênticas');
  assert.equal(url1, url3, 'Passar string do preset deve gerar a mesma URL que passar objeto');
  assert.equal(
    url1,
    'http://192.168.1.100:8096/Items/movie-1/Images/Primary?tag=tag-primary-123&fillWidth=360&fillHeight=540&quality=85'
  );
  console.log('✓ 1. URLs idênticas e determinísticas validadas');
}

// 2. Inclusão correta de tags quando disponíveis
{
  const movie = {
    Id: 'movie-tag-test',
    ImageTags: { Primary: 'prim-tag', Backdrop: 'bd-tag', Logo: 'logo-tag' },
    BackdropImageTags: ['bd-array-0', 'bd-array-1'],
  };

  const primaryUrl = getItemImageUrl(movie, { type: 'Primary', preset: 'poster' });
  assert.match(primaryUrl, /tag=prim-tag/);

  const backdrop0Url = getItemImageUrl(movie, { type: 'Backdrop', preset: 'backdrop', index: 0 });
  assert.match(backdrop0Url, /tag=bd-array-0/);

  const backdrop1Url = getItemImageUrl(movie, { type: 'Backdrop', preset: 'backdrop', index: 1 });
  assert.match(backdrop1Url, /\/Items\/movie-tag-test\/Images\/Backdrop\/1\?tag=bd-array-1/);

  const logoUrl = getItemImageUrl(movie, { type: 'Logo', preset: 'logo' });
  assert.match(logoUrl, /tag=logo-tag/);
  console.log('✓ 2. Inclusão correta de tags para Primary, Backdrop (índices 0 e 1) e Logo validada');
}

// 3. Funcionamento com itens sem ImageTags
{
  const bareItem = {
    Id: 'bare-item-99',
    Name: 'Sem Tags',
    Type: 'Movie',
  };

  const barePrimary = getItemImageUrl(bareItem, { type: 'Primary', preset: 'poster' });
  assert.equal(
    barePrimary,
    'http://192.168.1.100:8096/Items/bare-item-99/Images/Primary?fillWidth=360&fillHeight=540&quality=85'
  );
  assert.ok(!barePrimary.includes('tag='), 'Não deve incluir parâmetro tag se ausente');

  const bareBackdrop = getItemImageUrl(bareItem, { type: 'Backdrop', preset: 'backdrop' });
  assert.equal(
    bareBackdrop,
    'http://192.168.1.100:8096/Items/bare-item-99/Images/Backdrop?maxWidth=1920&quality=85'
  );

  const bareLogo = getItemImageUrl(bareItem, { type: 'Logo', preset: 'logo' });
  assert.equal(
    bareLogo,
    'http://192.168.1.100:8096/Items/bare-item-99/Images/Logo?maxWidth=800&quality=90'
  );
  console.log('✓ 3. Itens sem ImageTags tratados graciosamente sem erro');
}

// 4. Resolução correta de imagens herdadas (Episódios e Séries)
{
  // 4a. Episódio sem Primary próprio, mas com SeriesPrimaryImageTag
  const episodeInheritSeriesPrimary = {
    Id: 'ep-101',
    Type: 'Episode',
    SeriesId: 'series-001',
    SeriesPrimaryImageTag: 'series-prim-tag',
  };
  const epPrimaryUrl = getItemImageUrl(episodeInheritSeriesPrimary, { type: 'Primary', preset: 'poster' });
  assert.equal(
    epPrimaryUrl,
    'http://192.168.1.100:8096/Items/series-001/Images/Primary?tag=series-prim-tag&fillWidth=360&fillHeight=540&quality=85'
  );

  // 4b. Episódio na fileira landscape (Continuar a Ver): usa Primary (16:9) do próprio episódio em vez de Backdrop 404
  const episodeLandscape = {
    Id: 'ep-102',
    Type: 'Episode',
    ImageTags: { Primary: 'ep-thumb-tag' },
    SeriesId: 'series-001',
  };
  const epLandscapeUrl = getItemImageUrl(episodeLandscape, { type: 'Backdrop', preset: 'landscapeCard' });
  assert.equal(
    epLandscapeUrl,
    'http://192.168.1.100:8096/Items/ep-102/Images/Primary?tag=ep-thumb-tag&fillWidth=640&fillHeight=360&quality=85',
    'Episódios em landscapeCard devem resolver para Primary próprio para prevenir erro 404'
  );

  // 4c. Episódio/Temporada com ParentBackdropItemId e ParentBackdropImageTags
  const seasonWithParentBackdrop = {
    Id: 'season-1',
    Type: 'Season',
    ParentBackdropItemId: 'series-backdrop-id',
    ParentBackdropImageTags: ['parent-bd-tag-0'],
  };
  const seasonBdUrl = getItemImageUrl(seasonWithParentBackdrop, { type: 'Backdrop', preset: 'backdrop' });
  assert.equal(
    seasonBdUrl,
    'http://192.168.1.100:8096/Items/series-backdrop-id/Images/Backdrop?tag=parent-bd-tag-0&maxWidth=1920&quality=85'
  );

  // 4d. Item com ParentLogoItemId e ParentLogoImageTag
  const itemWithParentLogo = {
    Id: 'ep-103',
    ParentLogoItemId: 'series-logo-id',
    ParentLogoImageTag: 'parent-logo-tag-abc',
  };
  const epLogoUrl = getItemImageUrl(itemWithParentLogo, { type: 'Logo', preset: 'logo' });
  assert.equal(
    epLogoUrl,
    'http://192.168.1.100:8096/Items/series-logo-id/Images/Logo?tag=parent-logo-tag-abc&maxWidth=800&quality=90'
  );

  console.log('✓ 4. Resolução de herança para Episódios, Séries e Pais validada');
}

// 5. Aplicação dos presets de dimensionamento
{
  const sample = { Id: 'item-dims', ImageTags: { Primary: 'tag-1', Backdrop: 'tag-2', Logo: 'tag-3' } };

  // poster: 360x540, quality 85
  const posterUrl = getItemImageUrl(sample, { preset: 'poster' });
  assert.match(posterUrl, /fillWidth=360&fillHeight=540&quality=85/);

  // movieNightPoster: maxWidth 720, maxHeight 900, quality 88 (sem recorte)
  const movieNightUrl = getItemImageUrl(sample, { preset: 'movieNightPoster' });
  assert.match(movieNightUrl, /maxWidth=720&maxHeight=900&quality=88/);

  // landscapeCard: 640x360, quality 85
  const landscapeUrl = getItemImageUrl(sample, { preset: 'landscapeCard' });
  assert.match(landscapeUrl, /fillWidth=640&fillHeight=360&quality=85/);

  // episode: 640x360, quality 85
  const episodeUrl = getItemImageUrl(sample, { preset: 'episode' });
  assert.match(episodeUrl, /fillWidth=640&fillHeight=360&quality=85/);

  // backdrop: maxWidth 1920, quality 85
  const backdropUrl = getItemImageUrl(sample, { preset: 'backdrop' });
  assert.match(backdropUrl, /maxWidth=1920&quality=85/);

  // logo: maxWidth 800, quality 90
  const logoUrl = getItemImageUrl(sample, { preset: 'logo' });
  assert.match(logoUrl, /maxWidth=800&quality=90/);

  // Overrides manuais
  const customUrl = getItemImageUrl(sample, { preset: 'poster', quality: 95, fillWidth: 400 });
  assert.match(customUrl, /fillWidth=400&fillHeight=540&quality=95/);

  console.log('✓ 5. Todos os 5 presets de dimensionamento e qualidade validados');
}

// 6 e 7. Invalidação de URLs e Registro em Memória com bumpImageCacheBuster e clearServerUrl
{
  const item = { Id: 'cache-bust-item', ImageTags: { Primary: 'tag-cb' } };
  const initialUrl = getItemImageUrl(item, 'poster');
  assert.ok(!initialUrl.includes('_v='), 'Inicialmente sem _v');

  // Marca como carregada
  markImageLoaded(initialUrl);
  assert.equal(isImageLoaded(initialUrl), true);

  // Aciona bumpImageCacheBuster
  const ts = bumpImageCacheBuster('cache-bust-item');
  assert.ok(ts > 0);
  assert.equal(getImageVersion('cache-bust-item'), ts);

  // URL agora deve conter _v com o timestamp
  const bustedUrl = getItemImageUrl(item, 'poster');
  assert.match(bustedUrl, new RegExp(`_v=${ts}`));

  // O registro em memória deve ter sido limpo para esta URL
  assert.equal(isImageLoaded(initialUrl), false, 'initialUrl deve ter sido removida de loadedImageUrls');
  assert.equal(isImageLoaded(bustedUrl), false, 'bustedUrl não foi carregada ainda');

  // Marca a nova URL e testa clearServerUrl
  markImageLoaded(bustedUrl);
  assert.equal(isImageLoaded(bustedUrl), true);

  clearServerUrl();
  assert.equal(isImageLoaded(bustedUrl), false, 'clearServerUrl deve esvaziar loadedImageUrls');
  assert.equal(getImageVersion('cache-bust-item'), 0, 'clearServerUrl deve resetar imageCacheBusterMap');

  console.log('✓ 6 e 7. Invalidação por bumpImageCacheBuster e clearServerUrl validada');
}

// 8. Limite de entradas do registro em memória (5000 entradas FIFO)
{
  clearServerUrl();

  // Insere 5.000 URLs distintas
  for (let i = 0; i < 5000; i++) {
    markImageLoaded(`http://test/image-${i}.jpg`);
  }

  assert.equal(isImageLoaded('http://test/image-0.jpg'), true);
  assert.equal(isImageLoaded('http://test/image-4999.jpg'), true);

  // Insere a 5.001ª URL -> deve remover a mais antiga (image-0)
  markImageLoaded('http://test/image-5000.jpg');

  assert.equal(isImageLoaded('http://test/image-0.jpg'), false, 'Mais antiga deve ter sido descartada (FIFO)');
  assert.equal(isImageLoaded('http://test/image-1.jpg'), true, 'Segunda mais antiga deve permanecer');
  assert.equal(isImageLoaded('http://test/image-5000.jpg'), true, 'Nova entrada deve estar presente');

  console.log('✓ 8. Limite de 5.000 entradas com despejo FIFO do loadedImageUrls validado');
}

// 9. Compatibilidade com itens nulos, inválidos ou constantes exportadas
{
  assert.equal(getItemImageUrl(null), '');
  assert.equal(getItemImageUrl(undefined), '');
  assert.equal(getItemImageUrl({}), '');
  assert.equal(getItemImageUrl({ Name: 'Sem ID' }), '');

  assert.ok(typeof IMAGE_FIELDS === 'string' && IMAGE_FIELDS.length > 0);
  assert.ok(IMAGE_FIELDS.includes('ImageTags'));
  assert.ok(IMAGE_FIELDS.includes('BackdropImageTags'));
  assert.ok(IMAGE_FIELDS.includes('ParentBackdropItemId'));
  assert.ok(IMAGE_FIELDS.includes('ParentLogoImageTag'));

  assert.ok(IMAGE_PRESETS.poster.fillWidth === 360);
  assert.ok(IMAGE_PRESETS.backdrop.maxWidth === 1920);

  console.log('✓ 9. Entradas inválidas e constantes exportadas (IMAGE_FIELDS, IMAGE_PRESETS) validadas');
}

console.log('\nTODOS OS TESTES DA ETAPA 1 FORAM EXECUTADOS COM SUCESSO!\n');
