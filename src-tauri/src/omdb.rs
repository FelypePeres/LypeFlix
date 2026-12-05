// lypeflix/src-tauri/src/omdb.rs
use crate::opensubtitles::{dpapi_decrypt, dpapi_encrypt, load_storage, make_preview, save_storage};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Manager;

pub const OMDB_USER_AGENT: &str = "LypeFlix v0.1.0";
pub const OMDB_BASE_URL: &str = "https://www.omdbapi.com";
pub const OMDB_TEST_IMDB_ID: &str = "tt0111161"; // The Shawshank Redemption
pub const TTL_VALID_SECS: u64 = 30 * 86_400; // 30 dias de cache para itens com notas
pub const TTL_EMPTY_SECS: u64 = 7 * 86_400;  // 7 dias de negative caching para itens sem notas
pub const MAX_CACHE_ENTRIES: usize = 3000;
pub const MAX_DAILY_REQUESTS: u32 = 950;     // Margem de segurança para o plano gratuito (1.000 req/dia)
pub const OMDB_TIMEOUT_SECS: u64 = 8;

// ============================================================================
// ESTRUTURAS DO CACHE PERSISTENTE (omdb_ratings_cache.json)
// ============================================================================

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct OmdbRatingEntry {
    pub imdb_id: String,
    pub imdb_rating: Option<String>,
    pub imdb_votes: Option<String>,
    pub rt_score: Option<u8>,
    pub rt_rating: Option<String>,
    pub has_ratings: bool,
    pub fetched_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct OmdbCacheStore {
    #[serde(default)]
    pub entries: HashMap<String, OmdbRatingEntry>,
    #[serde(default)]
    pub quota_epoch_day: u64,
    #[serde(default)]
    pub daily_requests: u32,
    #[serde(default)]
    pub quota_exhausted: bool,
}

// ============================================================================
// DTOs PARA COMUNICAÇÃO COM O FRONTEND
// ============================================================================

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct OmdbStatus {
    pub is_configured: bool,
    pub has_api_key: bool,
    pub api_key_preview: Option<String>,
    pub cached_items_count: usize,
    pub daily_requests: u32,
    pub quota_exhausted: bool,
    pub message: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct OmdbRatingsResponse {
    pub configured: bool,
    pub imdb_id: String,
    pub imdb_rating: Option<String>,
    pub imdb_votes: Option<String>,
    pub rt_score: Option<u8>,
    pub rt_rating: Option<String>,
    pub has_ratings: bool,
    pub from_cache: bool,
    pub stale: bool,
    pub message: Option<String>,
}

// ============================================================================
// RESPOSTAS BRUTAS DA API OMDB (INTERNAS)
// ============================================================================

#[derive(Deserialize, Debug)]
struct RawOmdbRating {
    #[serde(rename = "Source")]
    source: Option<String>,
    #[serde(rename = "Value")]
    value: Option<String>,
}

#[derive(Deserialize, Debug)]
struct RawOmdbResponse {
    #[serde(rename = "Response")]
    response: Option<String>,
    #[serde(rename = "Error")]
    error: Option<String>,
    #[serde(rename = "imdbRating")]
    imdb_rating: Option<String>,
    #[serde(rename = "imdbVotes")]
    imdb_votes: Option<String>,
    #[serde(rename = "Ratings")]
    ratings: Option<Vec<RawOmdbRating>>,
}

// Mutex para leitura e escrita atômica do cache persistente
static CACHE_LOCK: Mutex<()> = Mutex::new(());

// ============================================================================
// FUNÇÕES AUXILIARES DE ARMAZENAMENTO E CACHE
// ============================================================================

fn get_cache_file_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Não foi possível obter app_config_dir: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Erro ao criar pasta de config: {}", e))?;
    dir.push("omdb_ratings_cache.json");
    Ok(dir)
}

fn load_cache_store(app: &tauri::AppHandle) -> OmdbCacheStore {
    if let Ok(path) = get_cache_file_path(app) {
        if path.exists() {
            if let Ok(content) = fs::read_to_string(&path) {
                if let Ok(parsed) = serde_json::from_str::<OmdbCacheStore>(&content) {
                    return parsed;
                }
            }
        }
    }
    OmdbCacheStore::default()
}

fn save_cache_store(app: &tauri::AppHandle, store: &OmdbCacheStore) -> Result<(), String> {
    let path = get_cache_file_path(app)?;
    let serialized = serde_json::to_string_pretty(store)
        .map_err(|e| format!("Erro ao serializar cache OMDb: {}", e))?;
    fs::write(&path, serialized).map_err(|e| format!("Erro ao gravar cache OMDb: {}", e))?;
    Ok(())
}

pub fn current_time_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::from_secs(0))
        .as_secs()
}

pub fn is_entry_expired(entry: &OmdbRatingEntry, now_secs: u64) -> bool {
    let ttl = if entry.has_ratings {
        TTL_VALID_SECS
    } else {
        TTL_EMPTY_SECS
    };
    now_secs.saturating_sub(entry.fetched_at) > ttl
}

fn check_and_update_quota_day(store: &mut OmdbCacheStore, now_secs: u64) {
    let current_day = now_secs / 86_400;
    if store.quota_epoch_day != current_day {
        store.quota_epoch_day = current_day;
        store.daily_requests = 0;
        store.quota_exhausted = false;
    }
}

pub fn prune_cache_if_needed(store: &mut OmdbCacheStore) {
    if store.entries.len() > MAX_CACHE_ENTRIES {
        let mut items: Vec<(String, u64)> = store
            .entries
            .iter()
            .map(|(k, v)| (k.clone(), v.fetched_at))
            .collect();
        items.sort_by_key(|&(_, fetched)| fetched);
        let remove_count = store.entries.len().saturating_sub(MAX_CACHE_ENTRIES) + 100;
        for (key, _) in items.into_iter().take(remove_count) {
            store.entries.remove(&key);
        }
    }
}

pub fn normalize_imdb_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim().to_lowercase();
    if !trimmed.starts_with("tt") {
        return None;
    }
    let digits = &trimmed[2..];
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some(trimmed)
}

pub fn parse_omdb_json(body: &str, imdb_id: &str, now_secs: u64) -> Result<OmdbRatingEntry, String> {
    let raw: RawOmdbResponse = serde_json::from_str(body)
        .map_err(|e| format!("Resposta inválida da OMDb API: {}", e))?;

    let is_true = raw
        .response
        .as_deref()
        .map(|r| r.eq_ignore_ascii_case("True"))
        .unwrap_or(false);

    if !is_true {
        let err_msg = raw.error.unwrap_or_default();
        if err_msg.contains("Request limit reached") {
            return Err("REQUEST_LIMIT_REACHED".to_string());
        }
        if err_msg.contains("Invalid API key") {
            return Err("INVALID_API_KEY".to_string());
        }
        // Negative caching: título não encontrado ou sem registro
        return Ok(OmdbRatingEntry {
            imdb_id: imdb_id.to_string(),
            imdb_rating: None,
            imdb_votes: None,
            rt_score: None,
            rt_rating: None,
            has_ratings: false,
            fetched_at: now_secs,
        });
    }

    // 1. Processa nota do IMDb (escala 0.0 a 10.0)
    let mut imdb_rating = raw.imdb_rating.and_then(|r| {
        let trimmed = r.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("N/A") {
            None
        } else if let Ok(val) = trimmed.parse::<f32>() {
            if (0.0..=10.0).contains(&val) {
                Some(format!("{:.1}", val))
            } else {
                None
            }
        } else {
            None
        }
    });

    // Fallback: se imdb_rating for None, busca no array Ratings onde Source == "Internet Movie Database"
    if imdb_rating.is_none() {
        if let Some(ratings) = &raw.ratings {
            for r in ratings {
                if let (Some(source), Some(val)) = (&r.source, &r.value) {
                    if source.eq_ignore_ascii_case("Internet Movie Database") {
                        let parts: Vec<&str> = val.split('/').collect();
                        if let Some(first) = parts.first() {
                            if let Ok(score) = first.trim().parse::<f32>() {
                                if (0.0..=10.0).contains(&score) {
                                    imdb_rating = Some(format!("{:.1}", score));
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Processa contagem de votos do IMDb (ex: "1,850,210")
    let imdb_votes = raw.imdb_votes.and_then(|v| {
        let trimmed = v.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("N/A") {
            None
        } else {
            Some(trimmed.to_string())
        }
    });

    // 3. Processa Rotten Tomatoes Tomatometer (ex: "87%")
    let mut rt_score = None;
    let mut rt_rating = None;

    if let Some(ratings) = &raw.ratings {
        for r in ratings {
            if let (Some(source), Some(val)) = (&r.source, &r.value) {
                if source.eq_ignore_ascii_case("Rotten Tomatoes") {
                    let cleaned = val.trim();
                    if !cleaned.eq_ignore_ascii_case("N/A") {
                        let pct_trimmed = cleaned.trim_end_matches('%').trim();
                        if let Ok(score_num) = pct_trimmed.parse::<u8>() {
                            if score_num <= 100 {
                                rt_score = Some(score_num);
                                rt_rating = Some(format!("{}%", score_num));
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    let has_ratings = imdb_rating.is_some() || rt_rating.is_some();

    Ok(OmdbRatingEntry {
        imdb_id: imdb_id.to_string(),
        imdb_rating,
        imdb_votes,
        rt_score,
        rt_rating,
        has_ratings,
        fetched_at: now_secs,
    })
}

fn entry_to_response(
    entry: &OmdbRatingEntry,
    from_cache: bool,
    stale: bool,
    configured: bool,
    message: Option<String>,
) -> OmdbRatingsResponse {
    OmdbRatingsResponse {
        configured,
        imdb_id: entry.imdb_id.clone(),
        imdb_rating: entry.imdb_rating.clone(),
        imdb_votes: entry.imdb_votes.clone(),
        rt_score: entry.rt_score,
        rt_rating: entry.rt_rating.clone(),
        has_ratings: entry.has_ratings,
        from_cache,
        stale,
        message,
    }
}

fn build_omdb_status(app: &tauri::AppHandle, message: Option<String>) -> OmdbStatus {
    let storage = load_storage(app);
    let cache = load_cache_store(app);

    let has_key = storage
        .omdb
        .api_key_encrypted
        .as_ref()
        .map(|k| !k.is_empty())
        .unwrap_or(false);

    let key_preview = if has_key {
        if let Some(enc) = &storage.omdb.api_key_encrypted {
            dpapi_decrypt(enc).ok().map(|k| make_preview(&k))
        } else {
            None
        }
    } else {
        None
    };

    OmdbStatus {
        is_configured: has_key,
        has_api_key: has_key,
        api_key_preview: key_preview,
        cached_items_count: cache.entries.len(),
        daily_requests: cache.daily_requests,
        quota_exhausted: cache.quota_exhausted,
        message,
    }
}

// ============================================================================
// COMANDOS TAURI EXPOSTOS AO FRONTEND
// ============================================================================

#[tauri::command]
pub async fn get_omdb_status(app: tauri::AppHandle) -> Result<OmdbStatus, String> {
    let _lock = CACHE_LOCK.lock().unwrap();
    Ok(build_omdb_status(&app, None))
}

#[tauri::command]
pub async fn get_omdb_cached_critic_scores(
    app: tauri::AppHandle,
) -> Result<HashMap<String, u8>, String> {
    let _lock = CACHE_LOCK.lock().unwrap();
    let store = load_cache_store(&app);
    let mut scores = HashMap::new();
    for (imdb_id, entry) in store.entries {
        if let Some(rt_score) = entry.rt_score {
            scores.insert(imdb_id, rt_score);
        }
    }
    Ok(scores)
}

#[tauri::command]
pub async fn save_and_test_omdb_key(
    app: tauri::AppHandle,
    api_key: String,
) -> Result<OmdbStatus, String> {
    let clean_key = api_key.trim();
    if clean_key.is_empty() {
        return Err("A chave da API OMDb não pode estar vazia.".to_string());
    }

    // 1. Testa a chave com tt0111161 (Shawshank Redemption)
    let client = reqwest::Client::builder()
        .user_agent(OMDB_USER_AGENT)
        .timeout(Duration::from_secs(OMDB_TIMEOUT_SECS))
        .build()
        .map_err(|e| format!("Erro ao inicializar cliente HTTP: {}", e))?;

    let url = format!("{}/?i={}&apikey={}", OMDB_BASE_URL, OMDB_TEST_IMDB_ID, clean_key);
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|_| "Falha de rede ao conectar com a OMDb API. Verifique sua conexão.".to_string())?;

    let body = resp
        .text()
        .await
        .map_err(|_| "Falha ao ler resposta da OMDb API.".to_string())?;

    if body.contains("Invalid API key") {
        return Err("Chave da API OMDb inválida ou ainda não ativada. Verifique o link de ativação enviado por e-mail pelo OMDb.".to_string());
    }

    if body.contains("Request limit reached") {
        return Err("O limite diário de requisições desta chave OMDb já foi atingido.".to_string());
    }

    // 2. Criptografa via Windows DPAPI e salva em integrations.json
    let encrypted = dpapi_encrypt(clean_key)?;
    let mut storage = load_storage(&app);
    storage.omdb.api_key_encrypted = Some(encrypted);
    save_storage(&app, &storage)?;

    // 3. Reseta flag de cota esgotada no cache local
    {
        let _lock = CACHE_LOCK.lock().unwrap();
        let mut cache = load_cache_store(&app);
        cache.quota_exhausted = false;
        let _ = save_cache_store(&app, &cache);
    }

    let _lock = CACHE_LOCK.lock().unwrap();
    Ok(build_omdb_status(
        &app,
        Some("Chave OMDb validada e salva com sucesso!".to_string()),
    ))
}

#[tauri::command]
pub async fn test_omdb_connection(app: tauri::AppHandle) -> Result<OmdbStatus, String> {
    let storage = load_storage(&app);
    let encrypted = storage
        .omdb
        .api_key_encrypted
        .as_ref()
        .ok_or_else(|| "Nenhuma chave da OMDb API está configurada.".to_string())?;

    let key = dpapi_decrypt(encrypted)?;
    if key.is_empty() {
        return Err("Chave OMDb vazia ou inválida.".to_string());
    }

    let client = reqwest::Client::builder()
        .user_agent(OMDB_USER_AGENT)
        .timeout(Duration::from_secs(OMDB_TIMEOUT_SECS))
        .build()
        .map_err(|e| format!("Erro ao inicializar cliente HTTP: {}", e))?;

    let url = format!("{}/?i={}&apikey={}", OMDB_BASE_URL, OMDB_TEST_IMDB_ID, key);
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|_| "Falha de rede ao conectar com a OMDb API.".to_string())?;

    let body = resp
        .text()
        .await
        .map_err(|_| "Falha ao ler resposta da OMDb API.".to_string())?;

    if body.contains("Invalid API key") {
        return Err("A chave da OMDb foi recusada pelo servidor. Reconfigure sua chave.".to_string());
    }

    if body.contains("Request limit reached") {
        let _lock = CACHE_LOCK.lock().unwrap();
        let mut cache = load_cache_store(&app);
        cache.quota_exhausted = true;
        let _ = save_cache_store(&app, &cache);
        return Err("Limite diário de requisições da chave OMDb atingido (1.000 requisições/dia).".to_string());
    }

    let _lock = CACHE_LOCK.lock().unwrap();
    Ok(build_omdb_status(
        &app,
        Some("Conexão com a OMDb API testada com sucesso!".to_string()),
    ))
}

#[tauri::command]
pub async fn disconnect_omdb(app: tauri::AppHandle) -> Result<OmdbStatus, String> {
    let mut storage = load_storage(&app);
    storage.omdb.api_key_encrypted = None;
    save_storage(&app, &storage)?;

    let _lock = CACHE_LOCK.lock().unwrap();
    Ok(build_omdb_status(
        &app,
        Some("Configuração da OMDb removida com sucesso. As notas em cache foram preservadas.".to_string()),
    ))
}

#[tauri::command]
pub async fn get_omdb_ratings(
    app: tauri::AppHandle,
    imdb_id: String,
) -> Result<OmdbRatingsResponse, String> {
    let norm_id = match normalize_imdb_id(&imdb_id) {
        Some(id) => id,
        None => {
            return Ok(OmdbRatingsResponse {
                configured: true,
                imdb_id: imdb_id.trim().to_string(),
                imdb_rating: None,
                imdb_votes: None,
                rt_score: None,
                rt_rating: None,
                has_ratings: false,
                from_cache: false,
                stale: false,
                message: Some("Identificador IMDb inválido ou ausente.".to_string()),
            });
        }
    };

    let now_secs = current_time_secs();

    // 1. Verifica cache local sob o lock
    let cached_entry = {
        let _lock = CACHE_LOCK.lock().unwrap();
        let mut cache = load_cache_store(&app);
        check_and_update_quota_day(&mut cache, now_secs);
        let _ = save_cache_store(&app, &cache);
        cache.entries.get(&norm_id).cloned()
    };

    // Se existe no cache e NÃO expirou, retorna imediatamente
    if let Some(ref entry) = cached_entry {
        if !is_entry_expired(entry, now_secs) {
            return Ok(entry_to_response(entry, true, false, true, None));
        }
    }

    // 2. Se expirou ou não existe, verifica se a chave está configurada
    let storage = load_storage(&app);
    let key = match storage.omdb.api_key_encrypted.as_ref() {
        Some(enc) if !enc.is_empty() => match dpapi_decrypt(enc) {
            Ok(k) if !k.is_empty() => k,
            _ => {
                if let Some(ref stale) = cached_entry {
                    return Ok(entry_to_response(
                        stale,
                        true,
                        true,
                        false,
                        Some("Chave OMDb inválida. Exibindo dados anteriores em cache.".to_string()),
                    ));
                }
                return Ok(OmdbRatingsResponse {
                    configured: false,
                    imdb_id: norm_id,
                    imdb_rating: None,
                    imdb_votes: None,
                    rt_score: None,
                    rt_rating: None,
                    has_ratings: false,
                    from_cache: false,
                    stale: false,
                    message: Some("OMDb não configurada.".to_string()),
                });
            }
        },
        _ => {
            if let Some(ref stale) = cached_entry {
                return Ok(entry_to_response(
                    stale,
                    true,
                    true,
                    false,
                    Some("Chave OMDb não configurada. Exibindo dados anteriores em cache.".to_string()),
                ));
            }
            return Ok(OmdbRatingsResponse {
                configured: false,
                imdb_id: norm_id,
                imdb_rating: None,
                imdb_votes: None,
                rt_score: None,
                rt_rating: None,
                has_ratings: false,
                from_cache: false,
                stale: false,
                message: Some("OMDb não configurada.".to_string()),
            });
        }
    };

    // 3. Verifica limite diário da cota
    {
        let _lock = CACHE_LOCK.lock().unwrap();
        let cache = load_cache_store(&app);
        if cache.quota_exhausted || cache.daily_requests >= MAX_DAILY_REQUESTS {
            if let Some(ref stale) = cached_entry {
                return Ok(entry_to_response(
                    stale,
                    true,
                    true,
                    true,
                    Some("Cota diária da OMDb atingida. Exibindo dados anteriores em cache.".to_string()),
                ));
            }
            return Ok(OmdbRatingsResponse {
                configured: true,
                imdb_id: norm_id,
                imdb_rating: None,
                imdb_votes: None,
                rt_score: None,
                rt_rating: None,
                has_ratings: false,
                from_cache: false,
                stale: false,
                message: Some("Cota diária da OMDb atingida para hoje.".to_string()),
            });
        }
    }

    // 4. Executa requisição HTTP à OMDb
    let client = match reqwest::Client::builder()
        .user_agent(OMDB_USER_AGENT)
        .timeout(Duration::from_secs(OMDB_TIMEOUT_SECS))
        .build()
    {
        Ok(c) => c,
        Err(_) => {
            if let Some(ref stale) = cached_entry {
                return Ok(entry_to_response(stale, true, true, true, None));
            }
            return Err("Falha ao inicializar cliente HTTP.".to_string());
        }
    };

    let url = format!("{}/?i={}&apikey={}", OMDB_BASE_URL, norm_id, key);
    let resp = match client.get(&url).send().await {
        Ok(r) => r,
        Err(_) => {
            // Falha de rede: Stale-While-Revalidate
            if let Some(ref stale) = cached_entry {
                return Ok(entry_to_response(
                    stale,
                    true,
                    true,
                    true,
                    Some("Falha de conexão com a OMDb API. Exibindo dados anteriores em cache.".to_string()),
                ));
            }
            return Err("Falha de conexão com a OMDb API.".to_string());
        }
    };

    let body = match resp.text().await {
        Ok(t) => t,
        Err(_) => {
            if let Some(ref stale) = cached_entry {
                return Ok(entry_to_response(stale, true, true, true, None));
            }
            return Err("Falha ao ler dados da OMDb API.".to_string());
        }
    };

    // 5. Incrementa contador de requisições sob lock
    {
        let _lock = CACHE_LOCK.lock().unwrap();
        let mut cache = load_cache_store(&app);
        cache.daily_requests = cache.daily_requests.saturating_add(1);
        let _ = save_cache_store(&app, &cache);
    }

    // 6. Faz o parse do resultado
    let parsed_entry = match parse_omdb_json(&body, &norm_id, now_secs) {
        Ok(entry) => entry,
        Err(err_code) => {
            if err_code == "REQUEST_LIMIT_REACHED" {
                let _lock = CACHE_LOCK.lock().unwrap();
                let mut cache = load_cache_store(&app);
                cache.quota_exhausted = true;
                let _ = save_cache_store(&app, &cache);

                if let Some(ref stale) = cached_entry {
                    return Ok(entry_to_response(
                        stale,
                        true,
                        true,
                        true,
                        Some("Limite de requisições OMDb atingido. Exibindo dados anteriores em cache.".to_string()),
                    ));
                }
                return Ok(OmdbRatingsResponse {
                    configured: true,
                    imdb_id: norm_id,
                    imdb_rating: None,
                    imdb_votes: None,
                    rt_score: None,
                    rt_rating: None,
                    has_ratings: false,
                    from_cache: false,
                    stale: false,
                    message: Some("Limite diário de requisições da OMDb atingido.".to_string()),
                });
            }

            if err_code == "INVALID_API_KEY" {
                if let Some(ref stale) = cached_entry {
                    return Ok(entry_to_response(stale, true, true, false, None));
                }
                return Ok(OmdbRatingsResponse {
                    configured: false,
                    imdb_id: norm_id,
                    imdb_rating: None,
                    imdb_votes: None,
                    rt_score: None,
                    rt_rating: None,
                    has_ratings: false,
                    from_cache: false,
                    stale: false,
                    message: Some("Chave da OMDb inválida.".to_string()),
                });
            }

            if let Some(ref stale) = cached_entry {
                return Ok(entry_to_response(stale, true, true, true, None));
            }
            return Err("Resposta inesperada da OMDb API.".to_string());
        }
    };

    // 7. Salva a nova entrada no cache persistente
    {
        let _lock = CACHE_LOCK.lock().unwrap();
        let mut cache = load_cache_store(&app);
        cache.entries.insert(norm_id.clone(), parsed_entry.clone());
        prune_cache_if_needed(&mut cache);
        let _ = save_cache_store(&app, &cache);
    }

    Ok(entry_to_response(&parsed_entry, false, false, true, None))
}

// ============================================================================
// TESTES UNITÁRIOS AUTOMATIZADOS
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_imdb_id() {
        assert_eq!(normalize_imdb_id("tt0816692"), Some("tt0816692".to_string()));
        assert_eq!(normalize_imdb_id("  TT0816692  "), Some("tt0816692".to_string()));
        assert_eq!(normalize_imdb_id("tt1"), Some("tt1".to_string()));
        assert_eq!(normalize_imdb_id("tt"), None);
        assert_eq!(normalize_imdb_id("0816692"), None);
        assert_eq!(normalize_imdb_id("ttabc"), None);
        assert_eq!(normalize_imdb_id(""), None);
    }

    #[test]
    fn test_parse_omdb_full_response_fresh() {
        let json = r#"{
            "Title": "Interstellar",
            "Year": "2014",
            "imdbRating": "8.7",
            "imdbVotes": "2,130,554",
            "Ratings": [
                { "Source": "Internet Movie Database", "Value": "8.7/10" },
                { "Source": "Rotten Tomatoes", "Value": "73%" },
                { "Source": "Metacritic", "Value": "74/100" }
            ],
            "Response": "True"
        }"#;

        let entry = parse_omdb_json(json, "tt0816692", 1000).expect("Falha ao analisar JSON da OMDb");
        assert_eq!(entry.imdb_id, "tt0816692");
        assert_eq!(entry.imdb_rating, Some("8.7".to_string()));
        assert_eq!(entry.imdb_votes, Some("2,130,554".to_string()));
        assert_eq!(entry.rt_score, Some(73));
        assert_eq!(entry.rt_rating, Some("73%".to_string()));
        assert!(entry.has_ratings);
        assert_eq!(entry.fetched_at, 1000);
    }

    #[test]
    fn test_parse_omdb_rotten_score() {
        let json = r#"{
            "Title": "Filme Ruim",
            "imdbRating": "4.1",
            "imdbVotes": "12,000",
            "Ratings": [
                { "Source": "Rotten Tomatoes", "Value": "38%" }
            ],
            "Response": "True"
        }"#;

        let entry = parse_omdb_json(json, "tt9999999", 2000).expect("Falha ao analisar JSON");
        assert_eq!(entry.imdb_rating, Some("4.1".to_string()));
        assert_eq!(entry.rt_score, Some(38));
        assert_eq!(entry.rt_rating, Some("38%".to_string()));
        assert!(entry.has_ratings);
    }

    #[test]
    fn test_parse_omdb_na_values_and_fallback() {
        let json = r#"{
            "Title": "Filme Obscuro",
            "imdbRating": "N/A",
            "imdbVotes": "N/A",
            "Ratings": [
                { "Source": "Internet Movie Database", "Value": "6.5/10" }
            ],
            "Response": "True"
        }"#;

        let entry = parse_omdb_json(json, "tt1234567", 3000).expect("Falha ao analisar JSON");
        assert_eq!(entry.imdb_rating, Some("6.5".to_string()));
        assert_eq!(entry.imdb_votes, None);
        assert_eq!(entry.rt_score, None);
        assert_eq!(entry.rt_rating, None);
        assert!(entry.has_ratings);
    }

    #[test]
    fn test_parse_omdb_negative_caching_movie_not_found() {
        let json = r#"{
            "Response": "False",
            "Error": "Movie not found!"
        }"#;

        let entry = parse_omdb_json(json, "tt0000000", 4000).expect("Falha ao processar negative caching");
        assert_eq!(entry.imdb_id, "tt0000000");
        assert_eq!(entry.imdb_rating, None);
        assert_eq!(entry.rt_score, None);
        assert!(!entry.has_ratings);
        assert_eq!(entry.fetched_at, 4000);
    }

    #[test]
    fn test_parse_omdb_errors_quota_and_key() {
        let json_quota = r#"{"Response":"False","Error":"Request limit reached!"}"#;
        let err_quota = parse_omdb_json(json_quota, "tt1234567", 5000).unwrap_err();
        assert_eq!(err_quota, "REQUEST_LIMIT_REACHED");

        let json_key = r#"{"Response":"False","Error":"Invalid API key!"}"#;
        let err_key = parse_omdb_json(json_key, "tt1234567", 5000).unwrap_err();
        assert_eq!(err_key, "INVALID_API_KEY");
    }

    #[test]
    fn test_is_entry_expired_rules() {
        let entry_with_ratings = OmdbRatingEntry {
            imdb_id: "tt123".to_string(),
            imdb_rating: Some("8.0".to_string()),
            imdb_votes: None,
            rt_score: Some(80),
            rt_rating: Some("80%".to_string()),
            has_ratings: true,
            fetched_at: 1_000_000,
        };

        // 29 dias depois: não expirou
        assert!(!is_entry_expired(&entry_with_ratings, 1_000_000 + (29 * 86_400)));
        // 31 dias depois: expirou
        assert!(is_entry_expired(&entry_with_ratings, 1_000_000 + (31 * 86_400)));

        let entry_empty = OmdbRatingEntry {
            imdb_id: "tt456".to_string(),
            imdb_rating: None,
            imdb_votes: None,
            rt_score: None,
            rt_rating: None,
            has_ratings: false,
            fetched_at: 1_000_000,
        };

        // 6 dias depois: não expirou (negative caching ativo)
        assert!(!is_entry_expired(&entry_empty, 1_000_000 + (6 * 86_400)));
        // 8 dias depois: expirou
        assert!(is_entry_expired(&entry_empty, 1_000_000 + (8 * 86_400)));
    }

    #[test]
    fn test_prune_cache_if_needed() {
        let mut store = OmdbCacheStore::default();
        for i in 0..3050 {
            store.entries.insert(
                format!("tt{:07}", i),
                OmdbRatingEntry {
                    imdb_id: format!("tt{:07}", i),
                    imdb_rating: Some("7.0".to_string()),
                    imdb_votes: None,
                    rt_score: None,
                    rt_rating: None,
                    has_ratings: true,
                    fetched_at: i as u64,
                },
            );
        }

        assert_eq!(store.entries.len(), 3050);
        prune_cache_if_needed(&mut store);
        assert!(store.entries.len() <= MAX_CACHE_ENTRIES);
    }

    #[test]
    fn test_omdb_lifecycle_and_storage_preservation() {
        use crate::opensubtitles::{IntegrationsStorage, OpenSubtitlesStoredConfig};

        // 1. Inicia com OpenSubtitles previamente configurado
        let mut storage = IntegrationsStorage {
            opensubtitles: OpenSubtitlesStoredConfig {
                username: Some("usuario_teste".to_string()),
                api_key_encrypted: Some("os_key_enc".to_string()),
                token_encrypted: Some("os_token_enc".to_string()),
                preferred_language: "pt-br".to_string(),
                vip: true,
                allowed_downloads: 100,
                remaining_downloads: 98,
                ..Default::default()
            },
            omdb: Default::default(),
        };

        // 2. Simula salvar chave OMDb com DPAPI
        let omdb_key = "test_key_1234";
        let encrypted_omdb = dpapi_encrypt(omdb_key).expect("Falha ao cifrar chave OMDb");
        storage.omdb.api_key_encrypted = Some(encrypted_omdb.clone());

        // Valida que OpenSubtitles permaneceu 100% inalterado
        assert_eq!(storage.opensubtitles.username, Some("usuario_teste".to_string()));
        assert_eq!(storage.opensubtitles.api_key_encrypted, Some("os_key_enc".to_string()));
        assert_eq!(storage.opensubtitles.vip, true);
        assert_eq!(storage.opensubtitles.remaining_downloads, 98);

        // 3. Testa conexão: descriptografa chave salva com DPAPI
        let decrypted = dpapi_decrypt(&encrypted_omdb).expect("Falha ao decifrar chave");
        assert_eq!(decrypted, omdb_key);
        assert_eq!(make_preview(&decrypted), "••••••••1234");

        // 4. Simula desconexão da OMDb
        storage.omdb.api_key_encrypted = None;
        assert_eq!(storage.omdb.api_key_encrypted, None);

        // Valida que OpenSubtitles ainda está totalmente preservado
        assert_eq!(storage.opensubtitles.username, Some("usuario_teste".to_string()));
        assert_eq!(storage.opensubtitles.api_key_encrypted, Some("os_key_enc".to_string()));
    }
}
