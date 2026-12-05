// lypeflix/src-tauri/src/opensubtitles.rs
use base64::prelude::*;
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
use std::path::PathBuf;
use tauri::Manager;

const USER_AGENT: &str = "LypeFlix v0.1.0";
const DEFAULT_BASE_URL: &str = "api.opensubtitles.com";
const DEFAULT_LANG: &str = "pt-br";
const DPAPI_ENTROPY: &[u8] = b"LypeFlix::Integrations::v1";
const MAX_COMPRESSED_SUB_BYTES: usize = 10 * 1024 * 1024;   // 10 MB
const MAX_DECOMPRESSED_SUB_BYTES: u64 = 25 * 1024 * 1024;   // 25 MB

fn resolve_safe_opensubtitles_host(candidate: &str) -> String {
    let host = candidate.trim().to_ascii_lowercase();
    let is_valid_chars = !host.is_empty()
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    let is_official = host == "api.opensubtitles.com" || host.ends_with(".opensubtitles.com");
    if is_valid_chars && is_official {
        host
    } else {
        DEFAULT_BASE_URL.to_string()
    }
}

// ============================================================================
// WINDOWS DPAPI (Data Protection API) VIA FFI
// ============================================================================

#[repr(C)]
struct DataBlob {
    cb_data: u32,
    pb_data: *mut u8,
}

#[link(name = "crypt32")]
extern "system" {
    fn CryptProtectData(
        p_data_in: *mut DataBlob,
        sz_data_descr: *const u16,
        p_optional_entropy: *mut DataBlob,
        pv_reserved: *mut std::ffi::c_void,
        p_prompt_struct: *mut std::ffi::c_void,
        dw_flags: u32,
        p_data_out: *mut DataBlob,
    ) -> i32;

    fn CryptUnprotectData(
        p_data_in: *mut DataBlob,
        ppsz_data_descr: *mut *mut u16,
        p_optional_entropy: *mut DataBlob,
        pv_reserved: *mut std::ffi::c_void,
        p_prompt_struct: *mut std::ffi::c_void,
        dw_flags: u32,
        p_data_out: *mut DataBlob,
    ) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn LocalFree(h_mem: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
}

pub fn dpapi_encrypt(plaintext: &str) -> Result<String, String> {
    if plaintext.is_empty() {
        return Ok(String::new());
    }
    let bytes = plaintext.as_bytes();
    let mut in_blob = DataBlob {
        cb_data: bytes.len() as u32,
        pb_data: bytes.as_ptr() as *mut u8,
    };
    let mut out_blob = DataBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };

    let mut entropy_blob = DataBlob {
        cb_data: DPAPI_ENTROPY.len() as u32,
        pb_data: DPAPI_ENTROPY.as_ptr() as *mut u8,
    };

    let success = unsafe {
        CryptProtectData(
            &mut in_blob,
            std::ptr::null(),
            &mut entropy_blob,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            1, // CRYPTPROTECT_UI_FORBIDDEN
            &mut out_blob,
        )
    };

    if success == 0 || out_blob.pb_data.is_null() {
        return Err("Falha ao criptografar credencial com DPAPI do Windows.".to_string());
    }

    let slice = unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize) };
    let encoded = BASE64_STANDARD.encode(slice);

    unsafe { LocalFree(out_blob.pb_data as *mut std::ffi::c_void) };
    Ok(encoded)
}

pub fn dpapi_decrypt(ciphertext_b64: &str) -> Result<String, String> {
    if ciphertext_b64.is_empty() {
        return Ok(String::new());
    }
    let decoded = BASE64_STANDARD
        .decode(ciphertext_b64)
        .map_err(|e| format!("Base64 inválido: {}", e))?;

    let mut in_blob = DataBlob {
        cb_data: decoded.len() as u32,
        pb_data: decoded.as_ptr() as *mut u8,
    };
    let mut out_blob = DataBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };

    let mut entropy_blob = DataBlob {
        cb_data: DPAPI_ENTROPY.len() as u32,
        pb_data: DPAPI_ENTROPY.as_ptr() as *mut u8,
    };

    let mut success = unsafe {
        CryptUnprotectData(
            &mut in_blob,
            std::ptr::null_mut(),
            &mut entropy_blob,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            1, // CRYPTPROTECT_UI_FORBIDDEN
            &mut out_blob,
        )
    };

    // Fallback sem entropia apenas na descriptografia para migrar instalações existentes
    if success == 0 || out_blob.pb_data.is_null() {
        out_blob = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        success = unsafe {
            CryptUnprotectData(
                &mut in_blob,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                1, // CRYPTPROTECT_UI_FORBIDDEN
                &mut out_blob,
            )
        };
    }

    if success == 0 || out_blob.pb_data.is_null() {
        return Err("Falha ao descriptografar credencial com DPAPI do Windows.".to_string());
    }

    let slice = unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize) };
    let string = String::from_utf8(slice.to_vec())
        .map_err(|e| format!("Conteúdo descriptografado não é UTF-8 válido: {}", e))?;

    unsafe { LocalFree(out_blob.pb_data as *mut std::ffi::c_void) };
    Ok(string)
}

// ============================================================================
// CONFIGURAÇÃO LOCAL E PERSISTÊNCIA EM ARQUIVO
// ============================================================================

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct OpenSubtitlesStoredConfig {
    pub api_key_encrypted: Option<String>,
    pub username: Option<String>,
    pub password_encrypted: Option<String>,
    pub token_encrypted: Option<String>,
    #[serde(default = "default_base_url")]
    pub base_url: String,
    #[serde(default = "default_preferred_language")]
    pub preferred_language: String,
    pub level: Option<String>,
    pub vip: bool,
    pub allowed_downloads: u32,
    pub remaining_downloads: u32,
    pub reset_time_utc: Option<String>,
}

fn default_base_url() -> String {
    DEFAULT_BASE_URL.to_string()
}

fn default_preferred_language() -> String {
    DEFAULT_LANG.to_string()
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct OmdbStoredConfig {
    pub api_key_encrypted: Option<String>,
}

#[derive(Serialize, Deserialize, Default)]
pub(crate) struct IntegrationsStorage {
    #[serde(default)]
    pub opensubtitles: OpenSubtitlesStoredConfig,
    #[serde(default)]
    pub omdb: OmdbStoredConfig,
}

fn get_config_file_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Não foi possível obter app_config_dir: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Erro ao criar pasta de config: {}", e))?;
    dir.push("integrations.json");
    Ok(dir)
}

pub(crate) fn load_storage(app: &tauri::AppHandle) -> IntegrationsStorage {
    if let Ok(path) = get_config_file_path(app) {
        if path.exists() {
            if let Ok(content) = fs::read_to_string(&path) {
                if let Ok(parsed) = serde_json::from_str::<IntegrationsStorage>(&content) {
                    return parsed;
                }
            }
        }
    }
    IntegrationsStorage::default()
}

pub(crate) fn save_storage(app: &tauri::AppHandle, storage: &IntegrationsStorage) -> Result<(), String> {
    let path = get_config_file_path(app)?;
    let serialized = serde_json::to_string_pretty(storage)
        .map_err(|e| format!("Erro ao serializar integrations.json: {}", e))?;
    fs::write(&path, serialized).map_err(|e| format!("Erro ao gravar integrations.json: {}", e))?;
    Ok(())
}

// ============================================================================
// DTOs SEGUROS PARA A INTERFACE (FRONTEND)
// ============================================================================

#[derive(Serialize, Deserialize, Clone)]
pub struct OpenSubtitlesStatus {
    pub is_configured: bool,
    pub has_api_key: bool,
    pub api_key_preview: Option<String>,
    pub username: Option<String>,
    pub is_authenticated: bool,
    pub preferred_language: String,
    pub level: Option<String>,
    pub vip: bool,
    pub allowed_downloads: u32,
    pub remaining_downloads: u32,
    pub reset_time_utc: Option<String>,
    pub message: Option<String>,
}

pub(crate) fn make_preview(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let len = trimmed.len();
    if len <= 4 {
        return "••••".to_string();
    }
    let suffix = &trimmed[len - 4..];
    format!("••••••••{}", suffix)
}

fn build_status(cfg: &OpenSubtitlesStoredConfig, message: Option<String>) -> OpenSubtitlesStatus {
    let has_key = cfg
        .api_key_encrypted
        .as_ref()
        .map(|s| !s.is_empty())
        .unwrap_or(false);

    let key_preview = if has_key {
        if let Some(enc) = &cfg.api_key_encrypted {
            dpapi_decrypt(enc).ok().map(|k| make_preview(&k))
        } else {
            None
        }
    } else {
        None
    };

    let is_auth = cfg
        .token_encrypted
        .as_ref()
        .map(|s| !s.is_empty())
        .unwrap_or(false);

    let is_conf = has_key || is_auth;

    OpenSubtitlesStatus {
        is_configured: is_conf,
        has_api_key: has_key,
        api_key_preview: key_preview,
        username: cfg.username.clone(),
        is_authenticated: is_auth,
        preferred_language: if cfg.preferred_language.is_empty() {
            DEFAULT_LANG.to_string()
        } else {
            cfg.preferred_language.clone()
        },
        level: cfg.level.clone(),
        vip: cfg.vip,
        allowed_downloads: cfg.allowed_downloads,
        remaining_downloads: cfg.remaining_downloads,
        reset_time_utc: cfg.reset_time_utc.clone(),
        message,
    }
}

// ============================================================================
// MODELOS DA API DO OPENSUBTITLES (INTERNOS)
// ============================================================================

#[derive(Deserialize)]
struct ApiUserObj {
    #[serde(default)]
    allowed_downloads: u32,
    #[serde(default)]
    level: String,
    #[serde(default)]
    vip: bool,
}

#[allow(dead_code)]
#[derive(Deserialize)]
struct ApiLoginResponse {
    user: Option<ApiUserObj>,
    base_url: Option<String>,
    token: Option<String>,
    status: Option<u16>,
    message: Option<String>,
    reset_time_utc: Option<String>,
}

#[allow(dead_code)]
#[derive(Deserialize)]
struct ApiUserInfoData {
    allowed_downloads: Option<u32>,
    remaining_downloads: Option<u32>,
    level: Option<String>,
    vip: Option<bool>,
    reset_time_utc: Option<String>,
}

#[derive(Deserialize)]
struct ApiUserInfoResponse {
    data: Option<ApiUserInfoData>,
}

// ============================================================================
// COMANDOS TAURI (EXPOSTOS AO FRONTEND)
// ============================================================================

#[tauri::command]
pub async fn get_opensubtitles_status(
    app: tauri::AppHandle,
) -> Result<OpenSubtitlesStatus, String> {
    let storage = load_storage(&app);
    Ok(build_status(&storage.opensubtitles, None))
}

#[tauri::command]
pub async fn save_and_connect_opensubtitles(
    app: tauri::AppHandle,
    api_key: Option<String>,
    username: Option<String>,
    password: Option<String>,
    preferred_language: Option<String>,
) -> Result<OpenSubtitlesStatus, String> {
    let mut storage = load_storage(&app);
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Erro ao inicializar cliente HTTP: {}", e))?;

    // 1. Resolve a Api-Key (nova ou existente criptografada)
    let raw_api_key = if let Some(k) = api_key {
        let trimmed = k.trim().to_string();
        if !trimmed.is_empty() {
            Some(trimmed)
        } else {
            None
        }
    } else {
        None
    };

    let active_api_key = match raw_api_key {
        Some(new_key) => {
            storage.opensubtitles.api_key_encrypted = Some(dpapi_encrypt(&new_key)?);
            new_key
        }
        None => {
            if let Some(enc) = &storage.opensubtitles.api_key_encrypted {
                dpapi_decrypt(enc)?
            } else {
                return Err("Informe uma chave de API válida do OpenSubtitles.com.".to_string());
            }
        }
    };

    if active_api_key.trim().is_empty() {
        return Err("A chave de API não pode estar em branco.".to_string());
    }

    if let Some(lang) = preferred_language {
        let trimmed_lang = lang.trim().to_lowercase();
        if !trimmed_lang.is_empty() {
            storage.opensubtitles.preferred_language = trimmed_lang;
        }
    }

    // 2. Fluxo de Autenticação com Usuário e Senha (se fornecidos)
    let has_user_input = username.as_ref().map(|u| !u.trim().is_empty()).unwrap_or(false);
    let has_pass_input = password.as_ref().map(|p| !p.trim().is_empty()).unwrap_or(false);

    if has_user_input || has_pass_input {
        let user_val = username.unwrap_or_default().trim().to_string();
        let pass_val = password.unwrap_or_default().trim().to_string();

        if user_val.is_empty() || pass_val.is_empty() {
            return Err("Informe o usuário e a senha completos para conectar a conta.".to_string());
        }

        let login_url = format!("https://{}/api/v1/login", DEFAULT_BASE_URL);
        let login_payload = serde_json::json!({
            "username": user_val,
            "password": pass_val,
        });

        let res = client
            .post(&login_url)
            .header("Api-Key", &active_api_key)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .json(&login_payload)
            .send()
            .await
            .map_err(|e| format!("Falha de conexão com OpenSubtitles.com: {}", e))?;

        let status_code = res.status();
        let body_text = res
            .text()
            .await
            .unwrap_or_else(|_| "Sem resposta legível".to_string());

        if status_code.as_u16() == 401 || status_code.as_u16() == 400 {
            return Err("Usuário, senha ou chave de API inválidos no OpenSubtitles.com.".to_string());
        }

        if !status_code.is_success() {
            return Err(format!(
                "Erro retornado pelo OpenSubtitles (HTTP {}). Tente novamente mais tarde.",
                status_code.as_u16()
            ));
        }

        let login_data: ApiLoginResponse = serde_json::from_str(&body_text).map_err(|_| {
            "Resposta inesperada do servidor OpenSubtitles no login.".to_string()
        })?;

        let token = login_data
            .token
            .ok_or_else(|| "Servidor não retornou token de acesso.".to_string())?;

        // Salva dados validados de forma protegida
        storage.opensubtitles.username = Some(user_val);
        storage.opensubtitles.password_encrypted = Some(dpapi_encrypt(&pass_val)?);
        storage.opensubtitles.token_encrypted = Some(dpapi_encrypt(&token)?);
        if let Some(b) = login_data.base_url {
            if !b.trim().is_empty() {
                storage.opensubtitles.base_url = resolve_safe_opensubtitles_host(&b);
            }
        }
        if let Some(u) = login_data.user {
            storage.opensubtitles.allowed_downloads = u.allowed_downloads;
            storage.opensubtitles.level = Some(u.level);
            storage.opensubtitles.vip = u.vip;
        }
        storage.opensubtitles.reset_time_utc = login_data.reset_time_utc;

        // Consulta cota atualizada em /api/v1/infos/user
        let safe_base_url = resolve_safe_opensubtitles_host(&storage.opensubtitles.base_url);
        let info_url = format!("https://{}/api/v1/infos/user", safe_base_url);
        if let Ok(info_res) = client
            .get(&info_url)
            .header("Api-Key", &active_api_key)
            .header("Authorization", format!("Bearer {}", token))
            .header("Accept", "application/json")
            .send()
            .await
        {
            if info_res.status().is_success() {
                if let Ok(info_data) = info_res.json::<ApiUserInfoResponse>().await {
                    if let Some(d) = info_data.data {
                        if let Some(rem) = d.remaining_downloads {
                            storage.opensubtitles.remaining_downloads = rem;
                        }
                        if let Some(all) = d.allowed_downloads {
                            storage.opensubtitles.allowed_downloads = all;
                        }
                        if let Some(lvl) = d.level {
                            storage.opensubtitles.level = Some(lvl);
                        }
                        if let Some(v) = d.vip {
                            storage.opensubtitles.vip = v;
                        }
                    }
                }
            }
        }

        save_storage(&app, &storage)?;
        return Ok(build_status(
            &storage.opensubtitles,
            Some("Conta conectada com sucesso!".to_string()),
        ));
    }

    // 3. Caso tenha informado apenas a Api-Key (sem usuário/senha):
    // Testa a chave consumindo o endpoint público /api/v1/formats
    let test_url = format!("https://{}/api/v1/formats", DEFAULT_BASE_URL);
    let res = client
        .get(&test_url)
        .header("Api-Key", &active_api_key)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Falha de conexão ao testar a chave: {}", e))?;

    if res.status().as_u16() == 401 || res.status().as_u16() == 403 {
        return Err("A chave de API informada foi rejeitada pelo OpenSubtitles.com.".to_string());
    }

    if !res.status().is_success() {
        return Err(format!(
            "Falha ao validar chave de API (HTTP {}).",
            res.status()
        ));
    }

    save_storage(&app, &storage)?;
    Ok(build_status(
        &storage.opensubtitles,
        Some("Chave de API validada e salva com sucesso!".to_string()),
    ))
}

#[tauri::command]
pub async fn test_opensubtitles_connection(
    app: tauri::AppHandle,
) -> Result<OpenSubtitlesStatus, String> {
    let mut storage = load_storage(&app);
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Erro ao inicializar cliente HTTP: {}", e))?;

    let api_key = if let Some(enc) = &storage.opensubtitles.api_key_encrypted {
        dpapi_decrypt(enc)?
    } else {
        return Err("Nenhuma chave de API configurada no aplicativo.".to_string());
    };

    let base_url = resolve_safe_opensubtitles_host(&storage.opensubtitles.base_url);

    // Se temos token, testamos o token e cota em /api/v1/infos/user
    if let Some(enc_token) = &storage.opensubtitles.token_encrypted {
        if let Ok(token) = dpapi_decrypt(enc_token) {
            let info_url = format!("https://{}/api/v1/infos/user", base_url);
            let res = client
                .get(&info_url)
                .header("Api-Key", &api_key)
                .header("Authorization", format!("Bearer {}", token))
                .header("Accept", "application/json")
                .send()
                .await
                .map_err(|e| format!("Falha de rede ao testar conexão: {}", e))?;

            if res.status().is_success() {
                if let Ok(info_data) = res.json::<ApiUserInfoResponse>().await {
                    if let Some(d) = info_data.data {
                        if let Some(rem) = d.remaining_downloads {
                            storage.opensubtitles.remaining_downloads = rem;
                        }
                        if let Some(all) = d.allowed_downloads {
                            storage.opensubtitles.allowed_downloads = all;
                        }
                        if let Some(lvl) = d.level {
                            storage.opensubtitles.level = Some(lvl);
                        }
                        if let Some(v) = d.vip {
                            storage.opensubtitles.vip = v;
                        }
                        let _ = save_storage(&app, &storage);
                        return Ok(build_status(
                            &storage.opensubtitles,
                            Some("Conexão e sessão ativas com sucesso!".to_string()),
                        ));
                    }
                }
            } else if res.status().as_u16() == 401 {
                // Token expirou: tenta re-autenticar se houver senha salva
                if let (Some(u), Some(enc_p)) = (
                    &storage.opensubtitles.username,
                    &storage.opensubtitles.password_encrypted,
                ) {
                    if let Ok(p) = dpapi_decrypt(enc_p) {
                        let login_url = format!("https://{}/api/v1/login", DEFAULT_BASE_URL);
                        let login_payload = serde_json::json!({
                            "username": u,
                            "password": p,
                        });
                        let re_login = client
                            .post(&login_url)
                            .header("Api-Key", &api_key)
                            .header("Content-Type", "application/json")
                            .header("Accept", "application/json")
                            .json(&login_payload)
                            .send()
                            .await;

                        if let Ok(re_res) = re_login {
                            if re_res.status().is_success() {
                                if let Ok(data) = re_res.json::<ApiLoginResponse>().await {
                                    if let Some(new_token) = data.token {
                                        storage.opensubtitles.token_encrypted =
                                            Some(dpapi_encrypt(&new_token)?);
                                        let _ = save_storage(&app, &storage);
                                        return Ok(build_status(
                                            &storage.opensubtitles,
                                            Some("Sessão renovada com sucesso!".to_string()),
                                        ));
                                    }
                                }
                            }
                        }
                    }
                }
                return Err("Sessão expirada. Por favor, conecte a conta novamente.".to_string());
            } else {
                return Err(format!(
                    "Erro ao verificar conta (HTTP {}).",
                    res.status()
                ));
            }
        }
    }

    // Se não há token, testa apenas a Api-Key
    let test_url = format!("https://{}/api/v1/formats", DEFAULT_BASE_URL);
    let res = client
        .get(&test_url)
        .header("Api-Key", &api_key)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Falha de conexão ao testar chave: {}", e))?;

    if res.status().is_success() {
        Ok(build_status(
            &storage.opensubtitles,
            Some("Chave de API ativa e funcional!".to_string()),
        ))
    } else {
        Err("Chave de API inválida ou expirada no OpenSubtitles.com.".to_string())
    }
}

#[tauri::command]
pub async fn disconnect_opensubtitles(
    app: tauri::AppHandle,
) -> Result<OpenSubtitlesStatus, String> {
    let mut storage = load_storage(&app);

    // Tenta logout na API remota se houver token ativo
    if let (Some(enc_k), Some(enc_t)) = (
        &storage.opensubtitles.api_key_encrypted,
        &storage.opensubtitles.token_encrypted,
    ) {
        if let (Ok(key), Ok(tok)) = (dpapi_decrypt(enc_k), dpapi_decrypt(enc_t)) {
            let client = reqwest::Client::builder().user_agent(USER_AGENT).build();
            if let Ok(c) = client {
                let logout_url = format!(
                    "https://{}/api/v1/logout",
                    resolve_safe_opensubtitles_host(&storage.opensubtitles.base_url)
                );
                let _ = c
                    .delete(&logout_url)
                    .header("Api-Key", key)
                    .header("Authorization", format!("Bearer {}", tok))
                    .header("Accept", "application/json")
                    .send()
                    .await;
            }
        }
    }

    // Limpa credenciais sensíveis e preserva idioma preferencial
    let pref_lang = storage.opensubtitles.preferred_language.clone();
    storage.opensubtitles = OpenSubtitlesStoredConfig {
        preferred_language: if pref_lang.is_empty() {
            DEFAULT_LANG.to_string()
        } else {
            pref_lang
        },
        ..Default::default()
    };

    save_storage(&app, &storage)?;
    Ok(build_status(
        &storage.opensubtitles,
        Some("Conta desconectada e credenciais removidas.".to_string()),
    ))
}

// ============================================================================
// PESQUISA DE LEGENDAS (OPENSUBTITLES REST API V1)
// ============================================================================

#[derive(Deserialize, Debug)]
pub struct SubtitleSearchParams {
    pub query: Option<String>,
    pub imdb_id: Option<String>,
    pub tmdb_id: Option<u64>,
    pub season_number: Option<u32>,
    pub episode_number: Option<u32>,
    pub parent_imdb_id: Option<String>,
    pub parent_tmdb_id: Option<u64>,
    pub language: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SubtitleSearchResultItem {
    pub id: String,
    pub subtitle_id: Option<String>,
    pub language: String,
    pub format: String,
    pub release: String,
    pub file_name: String,
    pub file_id: u64,
    pub download_count: u32,
    pub hearing_impaired: bool,
    pub hd: bool,
    pub fps: Option<f64>,
    pub ratings: Option<f64>,
    pub votes: Option<u32>,
    pub from_trusted: bool,
    pub foreign_parts_only: bool,
    pub ai_translated: bool,
    pub machine_translated: bool,
    pub uploader_name: Option<String>,
    pub comments: Option<String>,
}

#[derive(Deserialize)]
struct ApiSubUploader {
    name: Option<String>,
}

#[derive(Deserialize)]
struct ApiSubFile {
    file_id: Option<u64>,
    file_name: Option<String>,
}

#[derive(Deserialize)]
struct ApiSubAttributes {
    subtitle_id: Option<String>,
    language: Option<String>,
    format: Option<String>,
    download_count: Option<u32>,
    hearing_impaired: Option<bool>,
    hd: Option<bool>,
    fps: Option<f64>,
    ratings: Option<f64>,
    votes: Option<u32>,
    from_trusted: Option<bool>,
    foreign_parts_only: Option<bool>,
    ai_translated: Option<bool>,
    machine_translated: Option<bool>,
    release: Option<String>,
    comments: Option<String>,
    uploader: Option<ApiSubUploader>,
    files: Option<Vec<ApiSubFile>>,
}

#[derive(Deserialize)]
struct ApiSubItem {
    id: String,
    attributes: Option<ApiSubAttributes>,
}

#[derive(Deserialize)]
struct ApiSubSearchResponse {
    data: Option<Vec<ApiSubItem>>,
}

fn parse_imdb_num(id_str: &str) -> Option<String> {
    let clean = id_str.trim().trim_start_matches(|c| c == 't' || c == 'T');
    let num: u64 = clean.parse().ok()?;
    Some(format!("{}", num))
}

#[tauri::command]
pub async fn search_opensubtitles(
    app: tauri::AppHandle,
    params: SubtitleSearchParams,
) -> Result<Vec<SubtitleSearchResultItem>, String> {
    let storage = load_storage(&app);
    let api_key = if let Some(enc) = &storage.opensubtitles.api_key_encrypted {
        dpapi_decrypt(enc)?
    } else {
        return Err("Chave de API do OpenSubtitles.com não configurada. Acesse o Menu lateral > Integrações para configurar.".to_string());
    };

    if api_key.trim().is_empty() {
        return Err("Chave de API vazia. Configure em Menu > Integrações.".to_string());
    }

    let base_url = resolve_safe_opensubtitles_host(&storage.opensubtitles.base_url);

    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Erro ao criar cliente HTTP: {}", e))?;

    let token = storage
        .opensubtitles
        .token_encrypted
        .as_ref()
        .and_then(|enc| dpapi_decrypt(enc).ok());

    let target_lang = params
        .language
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if storage.opensubtitles.preferred_language.is_empty() {
                DEFAULT_LANG.to_string()
            } else {
                storage.opensubtitles.preferred_language.clone()
            }
        });

    let endpoint = format!("https://{}/api/v1/subtitles", base_url);

    // 1. Tenta busca por identificadores (IMDb / TMDb) se disponíveis
    let mut id_queries: Vec<(&str, String)> = Vec::new();
    id_queries.push(("languages", target_lang.clone()));

    let mut has_id = false;

    // Se for episódio de série
    if let (Some(season), Some(episode)) = (params.season_number, params.episode_number) {
        id_queries.push(("season_number", season.to_string()));
        id_queries.push(("episode_number", episode.to_string()));

        if let Some(parent_imdb) = params.parent_imdb_id.as_deref().and_then(parse_imdb_num) {
            id_queries.push(("parent_imdb_id", parent_imdb));
            has_id = true;
        } else if let Some(ep_imdb) = params.imdb_id.as_deref().and_then(parse_imdb_num) {
            id_queries.push(("imdb_id", ep_imdb));
            has_id = true;
        } else if let Some(parent_tmdb) = params.parent_tmdb_id {
            id_queries.push(("parent_tmdb_id", parent_tmdb.to_string()));
            has_id = true;
        } else if let Some(ep_tmdb) = params.tmdb_id {
            id_queries.push(("tmdb_id", ep_tmdb.to_string()));
            has_id = true;
        }
    } else {
        // Se for filme
        if let Some(imdb) = params.imdb_id.as_deref().and_then(parse_imdb_num) {
            id_queries.push(("imdb_id", imdb));
            has_id = true;
        } else if let Some(tmdb) = params.tmdb_id {
            id_queries.push(("tmdb_id", tmdb.to_string()));
            has_id = true;
        }
    }

    let mut raw_items: Vec<ApiSubItem> = Vec::new();

    if has_id {
        id_queries.sort_by(|a, b| a.0.cmp(b.0));

        let mut req = client
            .get(&endpoint)
            .header("Api-Key", &api_key)
            .header("Accept", "application/json");
        if let Some(t) = &token {
            req = req.header("Authorization", format!("Bearer {}", t));
        }
        req = req.query(&id_queries);

        let res = req
            .send()
            .await
            .map_err(|e| format!("Falha de conexão com OpenSubtitles: {}", e))?;

        let status = res.status();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err("Chave de API do OpenSubtitles inválida ou rejeitada pelo servidor.".to_string());
        }
        if status.is_success() {
            if let Ok(resp) = res.json::<ApiSubSearchResponse>().await {
                raw_items = resp.data.unwrap_or_default();
            }
        }
    }

    // 2. Fallback: se busca por ID não retornou resultados (ou não havia ID), busca por query de texto
    if raw_items.is_empty() {
        if let Some(q) = params.query.as_deref() {
            let clean_q = q.trim();
            if !clean_q.is_empty() {
                let mut text_queries: Vec<(&str, String)> = Vec::new();
                text_queries.push(("languages", target_lang.clone()));
                text_queries.push(("query", clean_q.to_string()));

                if let (Some(s), Some(e)) = (params.season_number, params.episode_number) {
                    text_queries.push(("season_number", s.to_string()));
                    text_queries.push(("episode_number", e.to_string()));
                }

                text_queries.sort_by(|a, b| a.0.cmp(b.0));

                let mut req = client
                    .get(&endpoint)
                    .header("Api-Key", &api_key)
                    .header("Accept", "application/json");
                if let Some(t) = &token {
                    req = req.header("Authorization", format!("Bearer {}", t));
                }
                req = req.query(&text_queries);

                let res = req
                    .send()
                    .await
                    .map_err(|e| format!("Falha de conexão com OpenSubtitles: {}", e))?;

                let status = res.status();
                if status.as_u16() == 401 || status.as_u16() == 403 {
                    return Err("Chave de API do OpenSubtitles inválida ou rejeitada pelo servidor.".to_string());
                }
                if status.is_success() {
                    if let Ok(resp) = res.json::<ApiSubSearchResponse>().await {
                        raw_items = resp.data.unwrap_or_default();
                    }
                }
            }
        }
    }

    // 3. Estruturação dos resultados para o frontend
    let mut mapped_results: Vec<SubtitleSearchResultItem> = Vec::new();

    for item in raw_items {
        if let Some(attr) = item.attributes {
            let files = attr.files.unwrap_or_default();
            let first_file = files.first();

            let file_id = first_file
                .and_then(|f| f.file_id)
                .unwrap_or_else(|| item.id.parse::<u64>().unwrap_or(0));

            let file_name = first_file
                .and_then(|f| f.file_name.clone())
                .or_else(|| attr.release.clone())
                .unwrap_or_else(|| format!("legenda_{}.srt", item.id));

            let release = attr
                .release
                .clone()
                .unwrap_or_else(|| file_name.clone());

            let format = attr
                .format
                .clone()
                .or_else(|| {
                    file_name
                        .split('.')
                        .last()
                        .map(|ext| ext.to_lowercase())
                })
                .unwrap_or_else(|| "srt".to_string());

            let lang = attr
                .language
                .unwrap_or_else(|| target_lang.clone())
                .to_lowercase();

            mapped_results.push(SubtitleSearchResultItem {
                id: item.id,
                subtitle_id: attr.subtitle_id,
                language: lang,
                format,
                release,
                file_name,
                file_id,
                download_count: attr.download_count.unwrap_or(0),
                hearing_impaired: attr.hearing_impaired.unwrap_or(false),
                hd: attr.hd.unwrap_or(false),
                fps: attr.fps,
                ratings: attr.ratings,
                votes: attr.votes,
                from_trusted: attr.from_trusted.unwrap_or(false),
                foreign_parts_only: attr.foreign_parts_only.unwrap_or(false),
                ai_translated: attr.ai_translated.unwrap_or(false),
                machine_translated: attr.machine_translated.unwrap_or(false),
                uploader_name: attr.uploader.and_then(|u| u.name),
                comments: attr.comments,
            });
        }
    }

    Ok(mapped_results)
}

// ============================================================================
// DOWNLOAD DE LEGENDA (OPENSUBTITLES REST API V1)
// ============================================================================

#[derive(Deserialize)]
struct ApiDownloadResponse {
    link: Option<String>,
    file_name: Option<String>,
    remaining: Option<u32>,
    #[allow(dead_code)]
    message: Option<String>,
    reset_time_utc: Option<String>,
}

#[derive(Serialize)]
pub struct DownloadedSubtitlePayload {
    pub file_id: u64,
    pub file_name: String,
    pub format: String,
    pub base64: String,
    pub remaining: Option<u32>,
    pub reset_time_utc: Option<String>,
}

#[tauri::command]
pub async fn download_opensubtitles_subtitle(
    app: tauri::AppHandle,
    file_id: u64,
    sub_format: Option<String>,
) -> Result<DownloadedSubtitlePayload, String> {
    let mut storage = load_storage(&app);
    let api_key = if let Some(enc) = &storage.opensubtitles.api_key_encrypted {
        dpapi_decrypt(enc)?
    } else {
        return Err("Chave de API do OpenSubtitles.com não configurada.".to_string());
    };

    if api_key.trim().is_empty() {
        return Err("Chave de API vazia. Configure em Menu > Integrações.".to_string());
    }

    let base_url = resolve_safe_opensubtitles_host(&storage.opensubtitles.base_url);

    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Erro ao criar cliente HTTP: {}", e))?;

    let download_url = format!("https://{}/api/v1/download", base_url);
    let desired_format = normalize_subtitle_format(
        &sub_format.unwrap_or_else(|| "srt".to_string()),
        "",
    );
    let payload_body = serde_json::json!({
        "file_id": file_id,
        "sub_format": desired_format
    });

    let request_download_link = |token: Option<String>| {
        let c = client.clone();
        let k = api_key.clone();
        let url = download_url.clone();
        let body = payload_body.clone();
        async move {
            let mut req = c
                .post(&url)
                .header("Api-Key", &k)
                .header("Content-Type", "application/json")
                .header("Accept", "application/json");
            if let Some(t) = token {
                req = req.header("Authorization", format!("Bearer {}", t));
            }
            req.json(&body).send().await
        }
    };

    let mut current_token = storage
        .opensubtitles
        .token_encrypted
        .as_ref()
        .and_then(|enc| dpapi_decrypt(enc).ok());

    let mut res = request_download_link(current_token.clone())
        .await
        .map_err(|e| format!("Falha de conexão com OpenSubtitles: {}", e))?;

    // Se receber 401 e houver usuário/senha salvos, tenta re-autenticar uma vez
    if res.status().as_u16() == 401 {
        if let (Some(u), Some(enc_p)) = (
            &storage.opensubtitles.username,
            &storage.opensubtitles.password_encrypted,
        ) {
            if let Ok(p) = dpapi_decrypt(enc_p) {
                let login_url = format!("https://{}/api/v1/login", DEFAULT_BASE_URL);
                let login_payload = serde_json::json!({
                    "username": u,
                    "password": p,
                });
                if let Ok(login_res) = client
                    .post(&login_url)
                    .header("Api-Key", &api_key)
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .json(&login_payload)
                    .send()
                    .await
                {
                    if login_res.status().is_success() {
                        if let Ok(login_data) = login_res.json::<ApiLoginResponse>().await {
                            if let Some(new_tok) = login_data.token {
                                storage.opensubtitles.token_encrypted =
                                    Some(dpapi_encrypt(&new_tok)?);
                                let _ = save_storage(&app, &storage);
                                current_token = Some(new_tok);
                                res = request_download_link(current_token.clone())
                                    .await
                                    .map_err(|e| format!("Falha de conexão com OpenSubtitles: {}", e))?;
                            }
                        }
                    }
                }
            }
        }
    }

    let status = res.status();
    if status.as_u16() == 429 {
        return Err("Limite diário de downloads atingido no OpenSubtitles.com. Aguarde a renovação diária da cota.".to_string());
    }
    if status.as_u16() == 401 || status.as_u16() == 403 {
        return Err("Autenticação rejeitada ou cota não disponível no OpenSubtitles.com.".to_string());
    }
    if !status.is_success() {
        return Err(format!("Erro ao solicitar download no OpenSubtitles (HTTP {}).", status));
    }

    let download_resp = res
        .json::<ApiDownloadResponse>()
        .await
        .map_err(|e| format!("Erro ao decodificar link de download retornado: {}", e))?;

    let link = download_resp
        .link
        .ok_or_else(|| "Link de download não disponibilizado pelo OpenSubtitles.".to_string())?;

    // Atualiza cota restante local se informada
    if let Some(rem) = download_resp.remaining {
        storage.opensubtitles.remaining_downloads = rem;
        if let Some(reset_utc) = download_resp.reset_time_utc.clone() {
            storage.opensubtitles.reset_time_utc = Some(reset_utc);
        }
        let _ = save_storage(&app, &storage);
    }

    // Faz o download dos bytes reais do arquivo de legenda a partir do link temporário
    if !link.starts_with("https://") {
        return Err("Link de download inseguro recusado.".to_string());
    }
    let file_res = client
        .get(&link)
        .send()
        .await
        .map_err(|e| format!("Falha ao baixar arquivo de legenda: {}", e))?;

    if !file_res.status().is_success() {
        return Err(format!(
            "Falha ao obter arquivo de legenda a partir do link (HTTP {}).",
            file_res.status()
        ));
    }

    let sub_bytes = file_res
        .bytes()
        .await
        .map_err(|e| format!("Falha ao ler bytes da legenda: {}", e))?;

    if sub_bytes.len() > MAX_COMPRESSED_SUB_BYTES {
        return Err("Arquivo de legenda excede o limite de segurança (10 MB).".to_string());
    }

    if sub_bytes.is_empty() {
        return Err("O arquivo de legenda baixado está vazio.".to_string());
    }

    let raw_file_name = download_resp
        .file_name
        .unwrap_or_else(|| format!("legenda_{}.srt", file_id));

    // Remove extensão .gz caso o arquivo retornado seja identificado como comprimido
    let file_name = if raw_file_name.to_lowercase().ends_with(".gz") {
        raw_file_name[..raw_file_name.len() - 3].to_string()
    } else {
        raw_file_name
    };

    let ext = file_name.split('.').last().unwrap_or("srt");
    let format = normalize_subtitle_format(ext, &file_name);

    // Descomprime os bytes caso tenham vindo comprimidos em gzip (padrão OpenSubtitles CDN)
    let decompressed_bytes = decompress_if_gzip_bounded(&sub_bytes)?;
    let base64_data = BASE64_STANDARD.encode(&decompressed_bytes);

    Ok(DownloadedSubtitlePayload {
        file_id,
        file_name,
        format,
        base64: base64_data,
        remaining: download_resp.remaining,
        reset_time_utc: download_resp.reset_time_utc,
    })
}

/// Normaliza extensões e nomes de formatos para os aceitos pelo Jellyfin (.srt, .ass, etc.)
pub fn normalize_subtitle_format(raw_format: &str, file_name: &str) -> String {
    let candidate = if !raw_format.trim().is_empty() {
        raw_format
    } else {
        file_name.split('.').last().unwrap_or("srt")
    };

    let clean = candidate.trim().trim_start_matches('.').to_lowercase();
    match clean.as_str() {
        "subrip" | "srt" => "srt".to_string(),
        "ass" => "ass".to_string(),
        "ssa" => "ssa".to_string(),
        "vtt" => "vtt".to_string(),
        "sub" => "sub".to_string(),
        "smi" => "smi".to_string(),
        _ => "srt".to_string(),
    }
}

/// Decomprime automaticamente buffers gzip (magic bytes 0x1f 0x8b) com limite contra GZIP bomb
pub fn decompress_if_gzip_bounded(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.len() >= 2 && data[0] == 0x1f && data[1] == 0x8b {
        let decoder = GzDecoder::new(data);
        let mut limited = decoder.take(MAX_DECOMPRESSED_SUB_BYTES + 1);
        let mut decompressed = Vec::new();
        limited
            .read_to_end(&mut decompressed)
            .map_err(|_| "Arquivo GZIP corrompido.".to_string())?;
        if decompressed.len() as u64 > MAX_DECOMPRESSED_SUB_BYTES {
            return Err("Legenda descomprimida excede o limite máximo de 25 MB.".to_string());
        }
        if !decompressed.is_empty() {
            return Ok(decompressed);
        }
    }
    Ok(data.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::io::Write;

    #[test]
    fn test_dpapi_roundtrip() {
        let secret = "minha_chave_secreta_12345!@#";
        let encrypted = dpapi_encrypt(secret).expect("Falha ao criptografar");
        assert_ne!(secret, encrypted);
        let decrypted = dpapi_decrypt(&encrypted).expect("Falha ao descriptografar");
        assert_eq!(secret, decrypted);
    }

    #[test]
    fn test_dpapi_empty() {
        let encrypted = dpapi_encrypt("").expect("Falha ao criptografar");
        assert_eq!(encrypted, "");
        let decrypted = dpapi_decrypt("").expect("Falha ao descriptografar");
        assert_eq!(decrypted, "");
    }

    #[test]
    fn test_parse_imdb_num() {
        assert_eq!(parse_imdb_num("tt1375666"), Some("1375666".to_string()));
        assert_eq!(parse_imdb_num("TT0903747"), Some("903747".to_string()));
        assert_eq!(parse_imdb_num("1375666"), Some("1375666".to_string()));
        assert_eq!(parse_imdb_num("  tt1375666  "), Some("1375666".to_string()));
        assert_eq!(parse_imdb_num("invalido"), None);
    }

    #[test]
    fn test_preview_masking() {
        assert_eq!(make_preview("1234567890"), "••••••••7890");
        assert_eq!(make_preview("abcd"), "••••");
        assert_eq!(make_preview(""), "");
    }

    #[test]
    fn test_normalize_subtitle_format() {
        assert_eq!(normalize_subtitle_format("subrip", "legenda.srt"), "srt");
        assert_eq!(normalize_subtitle_format("SUBRIP", "legenda.subrip"), "srt");
        assert_eq!(normalize_subtitle_format("srt", "legenda.srt"), "srt");
        assert_eq!(normalize_subtitle_format(".ass", "legenda.ass"), "ass");
        assert_eq!(normalize_subtitle_format("vtt", "legenda.vtt"), "vtt");
        assert_eq!(normalize_subtitle_format("", "legenda.ssa"), "ssa");
        assert_eq!(normalize_subtitle_format("unknown", "legenda.xyz"), "srt");
    }

    #[test]
    fn test_decompress_gzip_and_plain() {
        let raw_srt = "1\n00:00:01,000 --> 00:00:04,000\nOlá mundo em PT-BR!\n\n";

        // 1. Testa buffer em texto puro (não deve alterar)
        let plain_result = decompress_if_gzip_bounded(raw_srt.as_bytes()).unwrap();
        assert_eq!(plain_result, raw_srt.as_bytes());

        // 2. Comprime com gzip e valida a descompressão automática
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(raw_srt.as_bytes()).unwrap();
        let gzipped_bytes = encoder.finish().unwrap();

        // Confirma magic bytes do gzip
        assert_eq!(gzipped_bytes[0], 0x1f);
        assert_eq!(gzipped_bytes[1], 0x8b);

        let decompressed = decompress_if_gzip_bounded(&gzipped_bytes).unwrap();
        assert_eq!(String::from_utf8(decompressed).unwrap(), raw_srt);
    }

    #[test]
    fn test_integrations_storage_compatibility() {
        // Valida que um arquivo integrations.json antigo (somente com opensubtitles)
        // carrega perfeitamente e atribui o padrão vazio para omdb
        let legacy_json = r#"{
            "opensubtitles": {
                "api_key_encrypted": "enc_key_123",
                "username": "meu_usuario",
                "preferred_language": "pt-br"
            }
        }"#;

        let storage: IntegrationsStorage = serde_json::from_str(legacy_json)
            .expect("Falha ao desserializar storage legado");
        assert_eq!(storage.opensubtitles.api_key_encrypted, Some("enc_key_123".to_string()));
        assert_eq!(storage.opensubtitles.username, Some("meu_usuario".to_string()));
        assert_eq!(storage.omdb.api_key_encrypted, None);

        // Valida que ao serializar e desserializar novamente com omdb populado, ambos coexistem
        let full_json = r#"{
            "opensubtitles": {
                "api_key_encrypted": "enc_os_key"
            },
            "omdb": {
                "api_key_encrypted": "enc_omdb_key"
            }
        }"#;
        let full_storage: IntegrationsStorage = serde_json::from_str(full_json)
            .expect("Falha ao desserializar storage completo");
        assert_eq!(full_storage.opensubtitles.api_key_encrypted, Some("enc_os_key".to_string()));
        assert_eq!(full_storage.omdb.api_key_encrypted, Some("enc_omdb_key".to_string()));
    }
}
