#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod opensubtitles;
mod omdb;

use std::collections::HashSet;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

static ALLOWED_DROPPED_PATHS: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

#[repr(C)]
struct RECT {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
struct POINT {
    x: i32,
    y: i32,
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
struct XINPUT_GAMEPAD {
    w_buttons: u16,
    b_left_trigger: u8,
    b_right_trigger: u8,
    s_thumb_lx: i16,
    s_thumb_ly: i16,
    s_thumb_rx: i16,
    s_thumb_ry: i16,
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
struct XINPUT_STATE {
    dw_packet_number: u32,
    gamepad: XINPUT_GAMEPAD,
}

#[link(name = "xinput9_1_0")]
extern "system" {
    fn XInputGetState(dwUserIndex: u32, pState: *mut XINPUT_STATE) -> u32;
}

#[link(name = "user32")]
extern "system" {
    fn EnumWindows(lpEnumFunc: extern "system" fn(isize, isize) -> i32, lParam: isize) -> i32;
    fn GetWindowThreadProcessId(hWnd: isize, lpdwProcessId: *mut u32) -> u32;
    fn GetClassNameW(hWnd: isize, lpClassName: *mut u16, nMaxCount: i32) -> i32;
    fn ShowWindow(hWnd: isize, nCmdShow: i32) -> i32;
    fn SetFocus(hWnd: isize) -> isize;
    fn SetForegroundWindow(hWnd: isize) -> i32;
    fn GetClientRect(hWnd: isize, lpRect: *mut RECT) -> i32;
    fn GetWindowRect(hWnd: isize, lpRect: *mut RECT) -> i32;
    fn ClientToScreen(hWnd: isize, lpPoint: *mut POINT) -> i32;
    fn SetWindowPos(
        hWnd: isize,
        hWndInsertAfter: isize,
        X: i32,
        Y: i32,
        cx: i32,
        cy: i32,
        uFlags: u32,
    ) -> i32;
    fn GetWindowLongPtrW(hWnd: isize, nIndex: i32) -> isize;
    fn SetWindowLongPtrW(hWnd: isize, nIndex: i32, dwNewLong: isize) -> isize;
}

const GWL_EXSTYLE: i32 = -20;
const GWLP_HWNDPARENT: i32 = -8;
const WS_EX_TOOLWINDOW: isize = 0x00000080;
const WS_EX_APPWINDOW: isize = 0x00040000;

const HWND_TOP: isize = 0;
const SW_HIDE: i32 = 0;
const SW_SHOW: i32 = 5;
const SWP_NOACTIVATE: u32 = 0x0010;
const SWP_FRAMECHANGED: u32 = 0x0020;
const SWP_SHOWWINDOW: u32 = 0x0040;

struct FindMpvData {
    target_pid: u32,
    found_hwnd: isize,
}

extern "system" fn enum_windows_proc(hwnd: isize, lparam: isize) -> i32 {
    unsafe {
        let data = &mut *(lparam as *mut FindMpvData);
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == data.target_pid {
            let mut class_buf = [0u16; 64];
            let len = GetClassNameW(hwnd, class_buf.as_mut_ptr(), 64);
            if len > 0 {
                let class_name = String::from_utf16_lossy(&class_buf[..len as usize]);
                if class_name == "mpv" {
                    data.found_hwnd = hwnd;
                    return 0;
                }
            }
        }
        1
    }
}

fn find_mpv_hwnd(pid: u32) -> isize {
    let mut data = FindMpvData {
        target_pid: pid,
        found_hwnd: 0,
    };
    unsafe {
        EnumWindows(enum_windows_proc, &mut data as *mut FindMpvData as isize);
    }
    data.found_hwnd
}

fn get_tauri_client_rect(tauri_hwnd: isize) -> Option<(i32, i32, i32, i32)> {
    unsafe {
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetClientRect(tauri_hwnd, &mut rect) == 0 {
            return None;
        }
        let mut pt = POINT { x: 0, y: 0 };
        ClientToScreen(tauri_hwnd, &mut pt);
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if width <= 0 || height <= 0 {
            return None;
        }
        Some((pt.x, pt.y, width, height))
    }
}

fn get_window_screen_rect(hwnd: isize) -> Option<(i32, i32, i32, i32)> {
    unsafe {
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetWindowRect(hwnd, &mut rect) == 0 {
            return None;
        }
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if width <= 0 || height <= 0 {
            return None;
        }
        Some((rect.left, rect.top, width, height))
    }
}

unsafe fn attach_mpv_to_tauri(mpv_hwnd: isize, tauri_hwnd: isize) {
    let ex_style = GetWindowLongPtrW(mpv_hwnd, GWL_EXSTYLE);
    let new_ex_style = (ex_style & !WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW;
    if ex_style != new_ex_style {
        SetWindowLongPtrW(mpv_hwnd, GWL_EXSTYLE, new_ex_style);
    }
    SetWindowLongPtrW(mpv_hwnd, GWLP_HWNDPARENT, tauri_hwnd);
}

#[tauri::command]
fn toggle_fullscreen(window: tauri::WebviewWindow) -> Result<bool, String> {
    let is_fullscreen = window.is_fullscreen().map_err(|e| e.to_string())?;
    let next_state = !is_fullscreen;

    window.set_fullscreen(next_state).map_err(|e| e.to_string())?;

    if !next_state {
        let _ = window.unmaximize();
        let _ = window.set_decorations(true);
        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize {
            width: 1280.0,
            height: 720.0,
        }));
        let _ = window.center();
    }

    Ok(next_state)
}

fn get_mpv_ipc_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("mpv_ipc");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn validate_http_url(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if (trimmed.starts_with("http://") || trimmed.starts_with("https://"))
        && !trimmed.chars().any(|c| c.is_control())
    {
        Ok(trimmed)
    } else {
        Err("URL de mídia inválida: apenas http:// ou https:// são permitidos.".to_string())
    }
}

fn sanitize_tone_mapping(tm: Option<String>) -> &'static str {
    match tm.as_deref().map(|s| s.trim()) {
        Some("hable") => "hable",
        Some("reinhard") => "reinhard",
        Some("spline") => "spline",
        _ => "bt.2390",
    }
}

#[tauri::command]
fn send_mpv_command(app: tauri::AppHandle, command: String) -> Result<(), String> {
    const ALLOWED_CMDS: &[&str] = &[
        "QUIT", "PAUSE", "SEEK_FWD", "SEEK_BACK", "SKIP_INTRO",
        "ANIME4K_0", "ANIME4K_D", "ANIME4K_1", "ANIME4K_2",
        "ANIME4K_3", "ANIME4K_4", "ANIME4K_5", "ANIME4K_6",
    ];
    let cmd = command.trim();
    if !ALLOWED_CMDS.contains(&cmd) {
        return Err("Comando MPV não autorizado.".to_string());
    }
    let cmd_file = get_mpv_ipc_dir(&app)?.join("lypeflix_mpv_cmd.txt");
    fs::write(cmd_file, cmd).map_err(|e| e.to_string())
}

fn resolve_mpv_assets(app: &tauri::AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir);
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.to_path_buf());
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("src-tauri"));
        candidates.push(cwd);
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")));

    let mut deduped: Vec<PathBuf> = Vec::new();
    for dir in candidates {
        if !deduped.iter().any(|existing| existing == &dir) {
            deduped.push(dir);
        }
    }

    let mpv_path = deduped
        .iter()
        .map(|dir| dir.join("mpv.exe"))
        .find(|p| p.is_file())
        .ok_or_else(|| {
            format!(
                "Reprodutor MPV (mpv.exe) não encontrado. Pastas verificadas: {:?}",
                deduped
            )
        })?;

    let mpv_dir = mpv_path
        .parent()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| "Não foi possível determinar a pasta do MPV.".to_string())?;

    let shaders_dir = if mpv_dir.join("shaders").is_dir() {
        mpv_dir.join("shaders")
    } else {
        deduped
            .iter()
            .map(|dir| dir.join("shaders"))
            .find(|p| p.is_dir())
            .unwrap_or_else(|| mpv_dir.join("shaders"))
    };

    Ok((mpv_path, shaders_dir))
}

#[tauri::command]
async fn play_in_mpv(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    stream_url: String,
    title: String,
    audio_id: Option<i32>,
    subtitle_id: Option<i32>,
    start_time: Option<f64>,
    tone_mapping: Option<String>,
    external_subs: Option<Vec<String>>,
    intro_start: Option<f64>,
    intro_end: Option<f64>,
    auth_token: Option<String>,
) -> Result<f64, String> {
    let safe_stream_url = validate_http_url(&stream_url)?.to_string();
    let (mpv_path, shaders_dir) = resolve_mpv_assets(&app)?;
    let mpv_dir = mpv_path
        .parent()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| "Pasta do MPV inválida.".to_string())?;

    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    let tauri_wid = hwnd.0 as isize;

    let app_data_dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&app_data_dir).map_err(|e| e.to_string())?;

    let ipc_dir = get_mpv_ipc_dir(&app)?;
    let pos_file = ipc_dir.join("lypeflix_mpv_pos.txt");
    let cmd_file = ipc_dir.join("lypeflix_mpv_cmd.txt");
    let ready_file = ipc_dir.join("lypeflix_mpv_ready.txt");
    let lua_file = ipc_dir.join("lypeflix_mpv_tracker.lua");
    let shader_cache_dir = std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .map(|p| p.join("LypeFlix").join("mpv_shader_cache"))
        .unwrap_or_else(|| ipc_dir.join("lypeflix_mpv_shader_cache"));
    let _ = fs::create_dir_all(&shader_cache_dir);

    let _ = fs::write(&pos_file, "-1");
    let _ = fs::write(&cmd_file, "");
    let _ = fs::write(&ready_file, "0");

    let pos_file_str = pos_file.to_string_lossy().replace("\\", "/");
    let cmd_file_str = cmd_file.to_string_lossy().replace("\\", "/");
    let ready_file_str = ready_file.to_string_lossy().replace("\\", "/");
    let shaders_dir_str = shaders_dir.to_string_lossy().replace("\\", "/");
    let initial_tm = sanitize_tone_mapping(tone_mapping);
    let intro_start_val = intro_start.unwrap_or(-1.0);
    let intro_end_val = intro_end.unwrap_or(-1.0);

    let lua_template = r##"
os.setlocale("C", "numeric")

local last_pos = -1
local pos_observed = false
local media_duration = 0
local pos_file = "__POS_FILE__"
local cmd_file = "__CMD_FILE__"
local ready_file = "__READY_FILE__"
local shaders_dir = "__SHADERS_DIR__"
local intro_start = __INTRO_START__
local intro_end = __INTRO_END__

local ov = mp.create_osd_overlay and mp.create_osd_overlay("ass-events") or nil
local ui_visible = true
local last_activity = mp.get_time()
local last_mx, last_my = -1, -1
local is_dragging_seek = false
local is_dragging_vol = false

-- Estado Unificado para os Menus Roláveis ("tm", "audio", "sub" ou nil)
local active_menu = nil
local menu_scroll_offset = 0
local menu_focused_idx = 1
local MENU_MAX_VISIBLE = 7

-- Navegação Espacial por Controle (Gamepad / D-Pad)
local dock_widgets = {
    "btn_play",
    "btn_seek_back",
    "btn_seek_fwd",
    "btn_vol",
    "btn_sync_minus",
    "btn_sync",
    "btn_sync_plus",
    "btn_tone",
    "btn_audio",
    "btn_sub"
}
local focused_widget = "btn_play"
local last_dock_widget = "btn_play"
local last_b_press_time = 0

local function get_dock_index(widget_id)
    for idx, id in ipairs(dock_widgets) do
        if id == widget_id then
            return idx
        end
    end
    return nil
end

local tm_list = { "bt.2390", "hable", "reinhard", "spline" }
local tm_labels = {
    ["bt.2390"] = "BT.2390",
    ["hable"] = "Hable",
    ["reinhard"] = "Reinhard",
    ["spline"] = "Spline"
}
local current_tm = "__INITIAL_TM__"
local toast_text = ""
local toast_until = 0
local toast_sticky = false
local anime4k_request_id = 0
local anime4k_loading_timer = nil
local anime4k_poll_timer = nil
local anime4k_active_key = nil
local render_ui

local function ass_escape(s)
    if not s then return "" end
    return (tostring(s):gsub("\\", "\\\\"):gsub("{", "\\{"):gsub("}", "\\}"))
end

local function round(v)
    return math.floor((v or 0) + 0.5)
end

local function show_toast(msg, duration)
    toast_sticky = false
    toast_text = msg
    toast_until = mp.get_time() + (duration or 2.0)
end

local function show_loading_toast(msg)
    toast_sticky = true
    toast_text = msg
    toast_until = mp.get_time() + 15.0
end

local function mark_ready()
    if not pos_observed then
        local cur_pos = mp.get_property_number("time-pos")
        if cur_pos ~= nil and cur_pos >= 0 then
            last_pos = cur_pos
            pos_observed = true
        end
    end
    local f = io.open(ready_file, "w")
    if f then
        f:write("1")
        f:close()
    end
end

local function save_pos()
    if pos_observed and last_pos >= 0 then
        local f = io.open(pos_file, "w")
        if f then
            f:write(tostring(last_pos))
            f:close()
        end
    end
end

local function quit_player()
    local cur_pos = mp.get_property_number("time-pos")
    if cur_pos ~= nil and cur_pos >= 0 then
        last_pos = cur_pos
        pos_observed = true
    end
    save_pos()
    mp.command("quit")
end

local function format_time(sec)
    if not sec or sec < 0 then sec = 0 end
    local s = math.floor(sec)
    local h = math.floor(s / 3600)
    local m = math.floor((s % 3600) / 60)
    local rem = s % 60
    if h > 0 then
        return string.format("%d:%02d:%02d", h, m, rem)
    else
        return string.format("%02d:%02d", m, rem)
    end
end

local function ass_round_rect(x, y, w, h, r, color, alpha, border_w, border_color, border_alpha)
    x = round(x)
    y = round(y)
    w = math.max(2, round(w))
    h = math.max(2, round(h))
    r = math.floor(math.min(r or 0, w / 2, h / 2))
    local k = round(r * 0.45)

    local p1 = string.format("m %d 0 l %d 0", r, w - r)
    local p2 = string.format("b %d 0 %d %d %d %d l %d %d", w - k, w, k, w, r, w, h - r)
    local p3 = string.format("b %d %d %d %d %d %d l %d %d", w, h - k, w - k, h, w - r, h, r, h)
    local p4 = string.format("b %d %d 0 %d 0 %d l 0 %d", k, h, h - k, h - r, r)
    local p5 = string.format("b 0 %d %d 0 %d 0", k, k, r)
    local path = p1 .. " " .. p2 .. " " .. p3 .. " " .. p4 .. " " .. p5

    local b_str = "\\bord0"
    if border_w and border_w > 0 then
        b_str = string.format("\\bord%d\\3c&H%s&\\3a&H%s&", border_w, border_color or "FFFFFF", border_alpha or "D8")
    end
    return string.format(
        "{\\an7\\pos(%d,%d)\\p1%s\\shad0\\1c&H%s&\\1a&H%s&}%s{\\p0}",
        x, y, b_str, color or "000000", alpha or "00", path
    )
end

local function get_mouse_1080p()
    local m = mp.get_property_native("mouse-pos")
    local dim = mp.get_property_native("osd-dimensions")
    if not m or not dim or not dim.w or dim.w <= 0 or not dim.h or dim.h <= 0 then
        return -1, -1, false
    end
    return (m.x / dim.w) * 1920, (m.y / dim.h) * 1080, m.hover
end

local function in_box(mx, my, x, y, w, h)
    return mx >= x and mx <= (x + w) and my >= y and my <= (y + h)
end

local function get_track_info(track_type)
    local tracks = mp.get_property_native("track-list") or {}
    local count = 0
    local current_label = track_type == "sub" and "Off" or "Padrão"
    for _, t in ipairs(tracks) do
        if t.type == track_type then
            count = count + 1
            if t.selected then
                local lang = t.lang and string.upper(t.lang) or ""
                local title = t.title or ""
                if lang ~= "" then
                    current_label = lang
                elseif title ~= "" then
                    current_label = string.sub(title, 1, 10)
                else
                    current_label = "#" .. tostring(t.id)
                end
            end
        end
    end
    return current_label, count
end

-- 1. Lista de opções de Tone Mapping para o menu flutuante
local function get_tm_menu_list()
    return {
        { id = "bt.2390", label = "BT.2390 (Padrão ITU HDR)", selected = (current_tm == "bt.2390") },
        { id = "hable",   label = "Hable (Filmic / Detalhe em Sombras)", selected = (current_tm == "hable") },
        { id = "reinhard",label = "Reinhard (Suave / Brilho Intenso)", selected = (current_tm == "reinhard") },
        { id = "spline",  label = "Spline (Curva Suave / Contraste)", selected = (current_tm == "spline") }
    }
end

-- 2. Lista de trilhas de Áudio para o menu flutuante
local function get_audio_menu_list()
    local tracks = mp.get_property_native("track-list") or {}
    local list = {}
    for _, t in ipairs(tracks) do
        if t.type == "audio" then
            local lang = t.lang and string.upper(t.lang) or "UND"
            local title = t.title or ""
            local codec = t.codec and string.upper(t.codec) or ""
            local ch = t["demux-channel-count"] and (tostring(t["demux-channel-count"]) .. "ch") or ""

            local details = {}
            if title ~= "" then table.insert(details, title) end
            if codec ~= "" then table.insert(details, codec) end
            if ch ~= "" then table.insert(details, ch) end

            local full_name = lang
            if #details > 0 then
                full_name = lang .. " - " .. table.concat(details, " ")
            end
            if #full_name > 36 then
                full_name = string.sub(full_name, 1, 34) .. ".."
            end
            table.insert(list, {
                id = tostring(t.id),
                label = string.format("#%d  %s", t.id, full_name),
                selected = t.selected == true
            })
        end
    end
    return list
end

-- 3. Lista de Legendas para o menu flutuante
local function get_sub_menu_list()
    local tracks = mp.get_property_native("track-list") or {}
    local list = {}
    local any_selected = false

    for _, t in ipairs(tracks) do
        if t.type == "sub" and t.selected then
            any_selected = true
            break
        end
    end

    table.insert(list, {
        id = "no",
        label = "Desligada (Off)",
        selected = not any_selected
    })

    for _, t in ipairs(tracks) do
        if t.type == "sub" then
            local lang = t.lang and string.upper(t.lang) or "UND"
            local title = t.title or ""
            local ext = t.external and " [Externa]" or ""
            local forced = t.forced and " [Forçada]" or ""
            local full_name = lang
            if title ~= "" then
                full_name = lang .. " - " .. title
            end
            full_name = full_name .. forced .. ext
            if #full_name > 36 then
                full_name = string.sub(full_name, 1, 34) .. ".."
            end
            table.insert(list, {
                id = tostring(t.id),
                label = string.format("#%d  %s", t.id, full_name),
                selected = t.selected == true
            })
        end
    end
    return list
end

-- Retorna os dados e posição do menu atualmente aberto
local function get_active_menu_info()
    if active_menu == "tm" then
        local list = get_tm_menu_list()
        return list, "SELECIONAR TONE MAPPING • SCROLL", 955, 360
    elseif active_menu == "audio" then
        local list = get_audio_menu_list()
        return list, string.format("SELECIONAR ÁUDIO (%d) • ROLE O SCROLL", #list), 1150, 390
    elseif active_menu == "sub" then
        local list = get_sub_menu_list()
        return list, string.format("SELECIONAR LEGENDA (%d) • ROLE O SCROLL", math.max(0, #list - 1)), 1354, 390
    end
    return nil, "", 0, 0
end

local function toggle_popup_menu(menu_type)
    if active_menu == menu_type then
        active_menu = nil
    else
        active_menu = menu_type
        menu_scroll_offset = 0
        menu_focused_idx = 1
        if menu_type == "tm" then
            focused_widget = "btn_tone"
            last_dock_widget = "btn_tone"
        elseif menu_type == "audio" then
            focused_widget = "btn_audio"
            last_dock_widget = "btn_audio"
        elseif menu_type == "sub" then
            focused_widget = "btn_sub"
            last_dock_widget = "btn_sub"
        end
        local list = get_active_menu_info()
        if list then
            for idx, item in ipairs(list) do
                if item.selected then
                    menu_focused_idx = idx
                    menu_scroll_offset = math.max(0, math.min(#list - MENU_MAX_VISIBLE, idx - 3))
                    break
                end
            end
        end
    end
end

local function adjust_sub_delay(delta)
    local cur = mp.get_property_number("sub-delay", 0)
    local next_val = round((cur + delta) * 10) / 10
    if math.abs(next_val) < 0.05 then next_val = 0 end
    mp.set_property_number("sub-delay", next_val)
    show_toast(string.format("Sincronia da Legenda: %+.1fs", next_val))
end

local function reset_sub_delay()
    mp.set_property_number("sub-delay", 0)
    show_toast("Sincronia da Legenda: 0.0s")
end

local function apply_tone_mapping(target_tm, silent)
    local ok, _ = mp.set_property("tone-mapping", target_tm)
    local active_tm = mp.get_property("tone-mapping")
    if not ok or (active_tm and active_tm ~= "" and active_tm ~= target_tm) then
        if active_tm and active_tm ~= "" then
            current_tm = active_tm
        end
        if not silent then
            show_toast("Erro ao aplicar Tone Mapping: " .. (tm_labels[target_tm] or target_tm))
        end
        return false
    end
    current_tm = target_tm
    if not silent then
        show_toast("Tone Mapping: " .. (tm_labels[current_tm] or current_tm))
    end
    return true
end

local function step_tone_mapping(dir)
    local cur_idx = 1
    for i, v in ipairs(tm_list) do
        if v == current_tm then
            cur_idx = i
            break
        end
    end
    local next_idx = ((cur_idx - 1 + dir) % #tm_list) + 1
    apply_tone_mapping(tm_list[next_idx], false)
end

local function step_audio(dir)
    if dir > 0 then
        mp.command("cycle audio")
    else
        mp.command("cycle audio down")
    end
    local lbl, _ = get_track_info("audio")
    show_toast("Áudio: " .. lbl)
end

local function step_subtitle(dir)
    if dir > 0 then
        mp.command("cycle sub")
    else
        mp.command("cycle sub down")
    end
    local lbl, _ = get_track_info("sub")
    show_toast("Legenda: " .. lbl)
end

-- Funções de Suporte ao Anime4K e Pular Abertura (Skip Intro)
local anime4k_modes = {
    ["1"] = {
        label = "Anime4K: Mode A (HQ)",
        chain = "~~/shaders/Anime4K_Clamp_Highlights.glsl;~~/shaders/Anime4K_Restore_CNN_VL.glsl;~~/shaders/Anime4K_Upscale_CNN_x2_VL.glsl;~~/shaders/Anime4K_AutoDownscalePre_x2.glsl;~~/shaders/Anime4K_AutoDownscalePre_x4.glsl;~~/shaders/Anime4K_Upscale_CNN_x2_M.glsl",
        req_passes = { "Restore-CNN-(VL)" },
        forbid_passes = { "Restore-CNN-(M)", "Restore-CNN-Soft" }
    },
    ["2"] = {
        label = "Anime4K: Mode B (HQ)",
        chain = "~~/shaders/Anime4K_Clamp_Highlights.glsl;~~/shaders/Anime4K_Restore_CNN_Soft_VL.glsl;~~/shaders/Anime4K_Upscale_CNN_x2_VL.glsl;~~/shaders/Anime4K_AutoDownscalePre_x2.glsl;~~/shaders/Anime4K_AutoDownscalePre_x4.glsl;~~/shaders/Anime4K_Upscale_CNN_x2_M.glsl",
        req_passes = { "Restore-CNN-Soft-(VL)" },
        forbid_passes = { "Restore-CNN-Soft-(M)", "Restore-CNN-(VL)", "Restore-CNN-(M)" }
    },
    ["3"] = {
        label = "Anime4K: Mode C (HQ)",
        chain = "~~/shaders/Anime4K_Clamp_Highlights.glsl;~~/shaders/Anime4K_Upscale_Denoise_CNN_x2_VL.glsl;~~/shaders/Anime4K_AutoDownscalePre_x2.glsl;~~/shaders/Anime4K_AutoDownscalePre_x4.glsl;~~/shaders/Anime4K_Upscale_CNN_x2_M.glsl",
        req_passes = { "De-Ring" },
        forbid_passes = { "Restore-CNN-(VL)", "Restore-CNN-(M)", "Restore-CNN-Soft" }
    },
    ["4"] = {
        label = "Anime4K: Mode A+A (HQ)",
        chain = "~~/shaders/Anime4K_Clamp_Highlights.glsl;~~/shaders/Anime4K_Restore_CNN_VL.glsl;~~/shaders/Anime4K_Upscale_CNN_x2_VL.glsl;~~/shaders/Anime4K_Restore_CNN_M.glsl;~~/shaders/Anime4K_AutoDownscalePre_x2.glsl;~~/shaders/Anime4K_AutoDownscalePre_x4.glsl;~~/shaders/Anime4K_Upscale_CNN_x2_M.glsl",
        req_passes = { "Restore-CNN-(VL)", "Restore-CNN-(M)" },
        forbid_passes = { "Restore-CNN-Soft" }
    },
    ["5"] = {
        label = "Anime4K: Mode B+B (HQ)",
        chain = "~~/shaders/Anime4K_Clamp_Highlights.glsl;~~/shaders/Anime4K_Restore_CNN_Soft_VL.glsl;~~/shaders/Anime4K_Upscale_CNN_x2_VL.glsl;~~/shaders/Anime4K_AutoDownscalePre_x2.glsl;~~/shaders/Anime4K_AutoDownscalePre_x4.glsl;~~/shaders/Anime4K_Restore_CNN_Soft_M.glsl;~~/shaders/Anime4K_Upscale_CNN_x2_M.glsl",
        req_passes = { "Restore-CNN-Soft-(VL)", "Restore-CNN-Soft-(M)" },
        forbid_passes = { "Restore-CNN-(VL)", "Restore-CNN-(M)" }
    },
    ["6"] = {
        label = "Anime4K: Mode C+A (HQ)",
        chain = "~~/shaders/Anime4K_Clamp_Highlights.glsl;~~/shaders/Anime4K_Upscale_Denoise_CNN_x2_VL.glsl;~~/shaders/Anime4K_AutoDownscalePre_x2.glsl;~~/shaders/Anime4K_AutoDownscalePre_x4.glsl;~~/shaders/Anime4K_Restore_CNN_M.glsl;~~/shaders/Anime4K_Upscale_CNN_x2_M.glsl",
        req_passes = { "De-Ring", "Restore-CNN-(M)" },
        forbid_passes = { "Restore-CNN-(VL)", "Restore-CNN-Soft" }
    }
}

local function resolve_shader_chain(chain)
    if shaders_dir ~= "" then
        local test_file = io.open(shaders_dir .. "/Anime4K_Clamp_Highlights.glsl", "r")
        if test_file then
            test_file:close()
            local resolved = string.gsub(chain, "~~/shaders/", shaders_dir .. "/")
            return resolved, true
        end
    end
    local expanded = mp.command_native({ "expand-path", "~~/shaders/Anime4K_Clamp_Highlights.glsl" })
    if type(expanded) == "string" and expanded ~= "" then
        local f = io.open(expanded, "r")
        if f then
            f:close()
            return chain, true
        end
    end
    return chain, false
end

local function cancel_anime4k_pending()
    anime4k_request_id = anime4k_request_id + 1
    if anime4k_loading_timer then
        anime4k_loading_timer:kill()
        anime4k_loading_timer = nil
    end
    if anime4k_poll_timer then
        anime4k_poll_timer:kill()
        anime4k_poll_timer = nil
    end
end

local function vo_matches_preset(mode)
    local vo_name = mp.get_property("current-vo", "")
    if vo_name ~= "gpu-next" and vo_name ~= "gpu" then
        local glsl = mp.get_property_native("glsl-shaders")
        return glsl ~= nil and #glsl > 0
    end
    local vp = mp.get_property_native("vo-passes")
    if not vp or not vp.fresh or #vp.fresh == 0 then
        return false
    end
    local found_req = {}
    for _, p in ipairs(vp.fresh) do
        local desc = p.desc or ""
        for _, f in ipairs(mode.forbid_passes) do
            if string.find(desc, f, 1, true) then
                return false
            end
        end
        for _, r in ipairs(mode.req_passes) do
            if string.find(desc, r, 1, true) then
                found_req[r] = true
            end
        end
    end
    for _, r in ipairs(mode.req_passes) do
        if not found_req[r] then
            return false
        end
    end
    return true
end

local function vo_has_no_anime4k()
    local vo_name = mp.get_property("current-vo", "")
    if vo_name ~= "gpu-next" and vo_name ~= "gpu" then
        local glsl = mp.get_property_native("glsl-shaders")
        return glsl == nil or #glsl == 0
    end
    local vp = mp.get_property_native("vo-passes")
    if not vp or not vp.fresh then
        return false
    end
    for _, p in ipairs(vp.fresh) do
        if p.desc and string.find(p.desc, "Anime4K", 1, true) then
            return false
        end
    end
    return true
end

local function apply_anime4k(key)
    local mode = anime4k_modes[key]
    if not mode then return end

    cancel_anime4k_pending()
    local req_id = anime4k_request_id

    local final_chain, resolved_ok = resolve_shader_chain(mode.chain)
    if not resolved_ok then
        show_toast("Anime4K: Shaders não encontrados", 2.5)
        render_ui()
        return
    end

    if anime4k_active_key == key and vo_matches_preset(mode) then
        show_toast(mode.label, 2.5)
        render_ui()
        return
    end

    show_loading_toast("Ativando Anime4K...")
    render_ui()

    -- Aguarda o frame atual desenhar "Ativando Anime4K..." antes de aplicar e compilar os shaders no VO
    anime4k_loading_timer = mp.add_timeout(0.08, function()
        anime4k_loading_timer = nil
        if req_id ~= anime4k_request_id then return end

        mp.commandv("change-list", "glsl-shaders", "set", final_chain)
        local deadline = mp.get_time() + 15.0

        local function check_ready()
            if req_id ~= anime4k_request_id then
                if anime4k_poll_timer then
                    anime4k_poll_timer:kill()
                    anime4k_poll_timer = nil
                end
                return
            end

            if vo_matches_preset(mode) then
                if anime4k_poll_timer then
                    anime4k_poll_timer:kill()
                    anime4k_poll_timer = nil
                end
                anime4k_active_key = key
                show_toast(mode.label, 2.5)
                render_ui()
            elseif mp.get_time() >= deadline then
                if anime4k_poll_timer then
                    anime4k_poll_timer:kill()
                    anime4k_poll_timer = nil
                end
                anime4k_active_key = nil
                show_toast("Anime4K: Falha ao ativar", 2.5)
                render_ui()
            end
        end

        anime4k_poll_timer = mp.add_periodic_timer(0.05, check_ready)
        check_ready()
    end)
end

local function clear_anime4k()
    cancel_anime4k_pending()
    local req_id = anime4k_request_id
    anime4k_active_key = nil
    mp.commandv("change-list", "glsl-shaders", "clr", "")

    if vo_has_no_anime4k() then
        show_toast("Anime4K: Desativado", 2.0)
        render_ui()
        return
    end

    local deadline = mp.get_time() + 3.0
    anime4k_poll_timer = mp.add_periodic_timer(0.04, function()
        if req_id ~= anime4k_request_id then
            if anime4k_poll_timer then
                anime4k_poll_timer:kill()
                anime4k_poll_timer = nil
            end
            return
        end
        if vo_has_no_anime4k() or mp.get_time() >= deadline then
            if anime4k_poll_timer then
                anime4k_poll_timer:kill()
                anime4k_poll_timer = nil
            end
            show_toast("Anime4K: Desativado", 2.0)
            render_ui()
        end
    end)
end

local function is_in_intro(t)
    if not t then t = mp.get_property_number("time-pos", 0) end
    return intro_start >= 0 and intro_end > intro_start and t >= intro_start and t < intro_end
end

local function trigger_skip_intro()
    if is_in_intro() then
        mp.commandv("seek", tostring(intro_end), "absolute+exact")
        show_toast("Abertura pulada")
        return true
    end
    return false
end

render_ui = function()
    if not ov then return end
    local now = mp.get_time()
    local paused = mp.get_property_bool("pause", false)
    local mx, my, _ = get_mouse_1080p()
    local time_pos = mp.get_property_number("time-pos", 0)
    local in_intro = is_in_intro(time_pos)

    if not in_intro and focused_widget == "btn_skip_intro" then
        focused_widget = last_dock_widget or "btn_play"
    end

    local hovering_bar = in_box(mx, my, 120, 890, 1680, 160)
        or in_box(mx, my, 40, 25, 200, 75)
        or in_box(mx, my, 1790, 25, 90, 75)
        or (in_intro and in_box(mx, my, 1524, 834, 256, 52))
        or (active_menu ~= nil and in_box(mx, my, 930, 440, 830, 460))

    if ui_visible and not paused and not is_dragging_seek and not is_dragging_vol and not active_menu and not hovering_bar then
        if (now - last_activity) > 3.0 then
            ui_visible = false
        end
    end

    local lines = {}

    -- Notificação Toast logo abaixo do título central
    if (toast_sticky or now < toast_until) and toast_text ~= "" then
        table.insert(lines, ass_round_rect(740, 102, 440, 42, 21, "141414", "18", 1, "FFFFFF", "C0"))
        table.insert(lines, string.format(
            "{\\an5\\pos(960,123)\\fnSegoe UI\\fs19\\b1\\bord0\\shad0\\1c&HFFFFFF&}%s",
            ass_escape(toast_text)
        ))
    end

    -- Botão Flutuante [ ❯❯ Pular Abertura ] no canto inferior direito (acima do dock de controles)
    if in_intro then
        local skip_x, skip_y, skip_w, skip_h = 1524, 834, 256, 52
        local skip_hover = in_box(mx, my, skip_x, skip_y, skip_w, skip_h)
            or (ui_visible and active_menu == nil and focused_widget == "btn_skip_intro")
        table.insert(lines, ass_round_rect(
            skip_x, skip_y, skip_w, skip_h, 26,
            skip_hover and "FFFFFF" or "141414",
            skip_hover and "00" or "18",
            skip_hover and 2 or 1, "FFFFFF", skip_hover and "00" or "C8"
        ))
        local skip_fg = skip_hover and "000000" or "FFFFFF"
        table.insert(lines, string.format(
            "{\\an5\\pos(%d,%d)\\fnSegoe UI\\fs19\\b1\\bord0\\shad0\\1c&H%s&}❯❯  Pular Abertura",
            skip_x + 128, skip_y + 26, skip_fg
        ))
    end

    if not ui_visible then
        ov.res_x = 1920
        ov.res_y = 1080
        ov.data = table.concat(lines, "\n")
        ov:update()
        return
    end

    local duration = mp.get_property_number("duration", 0)
    local media_title = mp.get_property("media-title", "")
    local volume = mp.get_property_number("volume", 100)
    local muted = mp.get_property_bool("mute", false)
    local sub_delay = mp.get_property_number("sub-delay", 0)

    -- 1. TOPO: Botão Voltar (Esquerda) + Título Centralizado + Botão Fechar (Direita)
    local back_hover = in_box(mx, my, 60, 40, 136, 46)
        or (active_menu == nil and focused_widget == "btn_back")
    table.insert(lines, ass_round_rect(
        60, 40, 136, 46, 23,
        back_hover and "FFFFFF" or "161616",
        back_hover and "00" or "35",
        back_hover and 2 or 1, "FFFFFF", back_hover and "00" or "D0"
    ))
    local back_fg = back_hover and "000000" or "FFFFFF"
    table.insert(lines, string.format(
        "{\\an7\\pos(82,55)\\p1\\bord0\\shad0\\1c&H%s&}m 8 0 l 10 2 l 4 8 l 10 14 l 8 16 l 0 8{\\p0}",
        back_fg
    ))
    table.insert(lines, string.format(
        "{\\an5\\pos(138,63)\\fnSegoe UI\\fs20\\b1\\bord0\\shad0\\1c&H%s&}Voltar",
        back_fg
    ))

    -- TÍTULO CENTRALIZADO NO TOPO
    table.insert(lines, string.format(
        "{\\an5\\pos(960,63)\\fnSegoe UI\\fs28\\b1\\bord0\\shad1\\4c&H000000&\\4a&H50&\\1c&HFFFFFF&}%s",
        ass_escape(media_title)
    ))

    -- Botão Fechar (X)
    local close_hover = in_box(mx, my, 1814, 40, 46, 46)
        or (active_menu == nil and focused_widget == "btn_close")
    table.insert(lines, ass_round_rect(
        1814, 40, 46, 46, 23,
        close_hover and "FFFFFF" or "161616",
        close_hover and "00" or "35",
        close_hover and 2 or 1, "FFFFFF", close_hover and "00" or "D0"
    ))
    local close_fg = close_hover and "000000" or "FFFFFF"
    table.insert(lines, string.format(
        "{\\an7\\pos(1831,57)\\p1\\bord0\\shad0\\1c&H%s&}m 2 0 l 6 4 l 10 0 l 12 2 l 8 6 l 12 10 l 10 12 l 6 8 l 2 12 l 0 10 l 4 6 l 0 2{\\p0}",
        close_fg
    ))

    -- 2. DOCK INFERIOR FLUTUANTE
    table.insert(lines, ass_round_rect(140, 906, 1640, 128, 28, "121212", "22", 1, "FFFFFF", "D8"))

    -- LINHA 1 DO DOCK: Tempos e Barra de Progresso
    local rem_time = math.max(0, duration - time_pos)
    table.insert(lines, string.format(
        "{\\an4\\pos(176,942)\\fnSegoe UI\\fs19\\b1\\bord0\\shad0\\1c&HE0E0E0&}%s",
        format_time(time_pos)
    ))
    table.insert(lines, string.format(
        "{\\an6\\pos(1744,942)\\fnSegoe UI\\fs19\\b1\\bord0\\shad0\\1c&HA0A0A0&}-%s",
        format_time(rem_time)
    ))

    local sb_x, sb_y, sb_w = 276, 938, 1368
    local sb_mouse_hover = in_box(mx, my, sb_x - 8, sb_y - 14, sb_w + 16, 36) or is_dragging_seek
    local sb_gp_focus = (active_menu == nil and focused_widget == "seekbar")
    local sb_hover = sb_mouse_hover or sb_gp_focus
    local sb_h = sb_hover and 10 or 6
    local sb_draw_y = sb_y + (8 - sb_h) / 2

    table.insert(lines, ass_round_rect(sb_x, sb_draw_y, sb_w, sb_h, sb_h / 2, "555555", "45", sb_gp_focus and 1 or 0, "FFFFFF", "60"))

    local pct = (duration > 0) and math.min(1, math.max(0, time_pos / duration)) or 0
    local fill_w = math.max(sb_h, sb_w * pct)
    if pct > 0 then
        table.insert(lines, ass_round_rect(sb_x, sb_draw_y, fill_w, sb_h, sb_h / 2, "FFFFFF", "00", 0))
    end

    if sb_hover and duration > 0 then
        local thumb_x = sb_x + (sb_w * pct) - 8
        table.insert(lines, ass_round_rect(thumb_x, sb_y - 4, 16, 16, 8, "FFFFFF", "00", 0))

        local target_x = sb_mouse_hover and mx or (sb_x + (sb_w * pct))
        local hover_pct = math.min(1, math.max(0, (target_x - sb_x) / sb_w))
        local hover_sec = sb_mouse_hover and (duration * hover_pct) or time_pos
        local tip_x = round(math.min(1610, math.max(310, target_x)))
        table.insert(lines, ass_round_rect(tip_x - 44, sb_y - 44, 88, 28, 10, "181818", "10", 1, "FFFFFF", "B0"))
        table.insert(lines, string.format(
            "{\\an5\\pos(%d,%d)\\fnSegoe UI\\fs16\\b1\\bord0\\shad0\\1c&HFFFFFF&}%s",
            tip_x, round(sb_y - 30), format_time(hover_sec)
        ))
    end

    -- LINHA 2 DO DOCK: Controles de Reprodução (Esquerda)
    local play_hover = in_box(mx, my, 176, 972, 54, 44)
        or (active_menu == nil and focused_widget == "btn_play")
    table.insert(lines, ass_round_rect(
        176, 972, 54, 44, 22,
        play_hover and "FFFFFF" or "2A2A2A",
        play_hover and "00" or "20",
        play_hover and 2 or 0, "FFFFFF", "00"
    ))
    local p_color = play_hover and "000000" or "FFFFFF"
    if paused then
        table.insert(lines, string.format(
            "{\\an7\\pos(198,985)\\p1\\bord0\\shad0\\1c&H%s&}m 0 0 l 0 18 l 15 9{\\p0}",
            p_color
        ))
    else
        table.insert(lines, string.format(
            "{\\an7\\pos(196,985)\\p1\\bord0\\shad0\\1c&H%s&}m 0 0 l 5 0 l 5 18 l 0 18 m 9 0 l 14 0 l 14 18 l 9 18{\\p0}",
            p_color
        ))
    end

    -- Botão -10s
    local back10_hover = in_box(mx, my, 240, 972, 68, 44)
        or (active_menu == nil and focused_widget == "btn_seek_back")
    table.insert(lines, ass_round_rect(
        240, 972, 68, 44, 22,
        back10_hover and "FFFFFF" or "2A2A2A",
        back10_hover and "00" or "20",
        back10_hover and 2 or 0, "FFFFFF", "00"
    ))
    table.insert(lines, string.format(
        "{\\an5\\pos(274,994)\\fnSegoe UI\\fs17\\b1\\bord0\\shad0\\1c&H%s&}-10s",
        back10_hover and "000000" or "FFFFFF"
    ))

    -- Botão +10s
    local fwd10_hover = in_box(mx, my, 316, 972, 68, 44)
        or (active_menu == nil and focused_widget == "btn_seek_fwd")
    table.insert(lines, ass_round_rect(
        316, 972, 68, 44, 22,
        fwd10_hover and "FFFFFF" or "2A2A2A",
        fwd10_hover and "00" or "20",
        fwd10_hover and 2 or 0, "FFFFFF", "00"
    ))
    table.insert(lines, string.format(
        "{\\an5\\pos(350,994)\\fnSegoe UI\\fs17\\b1\\bord0\\shad0\\1c&H%s&}+10s",
        fwd10_hover and "000000" or "FFFFFF"
    ))

    -- Controle de Volume
    local mute_hover = in_box(mx, my, 392, 972, 78, 44)
        or (active_menu == nil and focused_widget == "btn_vol")
    table.insert(lines, ass_round_rect(
        392, 972, 78, 44, 22,
        mute_hover and "FFFFFF" or "2A2A2A",
        mute_hover and "00" or "20",
        mute_hover and 2 or 0, "FFFFFF", "00"
    ))
    local vol_label = muted and "Mudo" or string.format("%d%%", math.min(100, round(volume)))
    table.insert(lines, string.format(
        "{\\an5\\pos(431,994)\\fnSegoe UI\\fs16\\b1\\bord0\\shad0\\1c&H%s&}%s",
        mute_hover and "000000" or "FFFFFF", vol_label
    ))

    local vb_x, vb_y, vb_w = 480, 991, 96
    table.insert(lines, ass_round_rect(vb_x, vb_y, vb_w, 6, 3, "555555", "45", 0))
    local vol_pct = muted and 0 or math.min(1, math.max(0, volume / 100))
    if vol_pct > 0 then
        table.insert(lines, ass_round_rect(vb_x, vb_y, math.max(6, vb_w * vol_pct), 6, 3, "FFFFFF", "00", 0))
    end

    -- LINHA 2 DO DOCK: Controles Direita (Sincronia de Legenda, Tone Mapping, Áudio, Legenda)
    -- 1. Sincronia de Legenda: [-] [Sync: 0.0s] [+]
    local sync_minus_hover = in_box(mx, my, 800, 972, 40, 44)
        or (active_menu == nil and focused_widget == "btn_sync_minus")
    table.insert(lines, ass_round_rect(
        800, 972, 40, 44, 20,
        sync_minus_hover and "FFFFFF" or "2A2A2A",
        sync_minus_hover and "00" or "20",
        sync_minus_hover and 2 or 1, "FFFFFF", sync_minus_hover and "00" or "D0"
    ))
    table.insert(lines, string.format(
        "{\\an5\\pos(820,993)\\fnSegoe UI\\fs20\\b1\\bord0\\shad0\\1c&H%s&}-",
        sync_minus_hover and "000000" or "FFFFFF"
    ))

    local sync_reset_hover = in_box(mx, my, 844, 972, 132, 44)
        or (active_menu == nil and focused_widget == "btn_sync")
    table.insert(lines, ass_round_rect(
        844, 972, 132, 44, 22,
        sync_reset_hover and "FFFFFF" or "2A2A2A",
        sync_reset_hover and "00" or "20",
        sync_reset_hover and 2 or 1, "FFFFFF", sync_reset_hover and "00" or "D0"
    ))
    local sync_str = math.abs(sub_delay) < 0.05 and "0.0s" or string.format("%+.1fs", sub_delay)
    table.insert(lines, string.format(
        "{\\an5\\pos(910,994)\\fnSegoe UI\\fs15\\b1\\bord0\\shad0\\1c&H%s&}Sync: %s",
        sync_reset_hover and "000000" or "FFFFFF", sync_str
    ))

    local sync_plus_hover = in_box(mx, my, 980, 972, 40, 44)
        or (active_menu == nil and focused_widget == "btn_sync_plus")
    table.insert(lines, ass_round_rect(
        980, 972, 40, 44, 20,
        sync_plus_hover and "FFFFFF" or "2A2A2A",
        sync_plus_hover and "00" or "20",
        sync_plus_hover and 2 or 1, "FFFFFF", sync_plus_hover and "00" or "D0"
    ))
    table.insert(lines, string.format(
        "{\\an5\\pos(1000,993)\\fnSegoe UI\\fs20\\b1\\bord0\\shad0\\1c&H%s&}+",
        sync_plus_hover and "000000" or "FFFFFF"
    ))

    -- 2. Pílula Tone Mapping (Clique/A abre o menu; Scroll troca rápido)
    local tm_hover = in_box(mx, my, 1032, 972, 200, 44)
        or active_menu == "tm"
        or (active_menu == nil and focused_widget == "btn_tone")
    table.insert(lines, ass_round_rect(
        1032, 972, 200, 44, 22,
        tm_hover and "FFFFFF" or "2A2A2A",
        tm_hover and "00" or "20",
        tm_hover and 2 or 1, "FFFFFF", tm_hover and "00" or "D0"
    ))
    table.insert(lines, string.format(
        "{\\an5\\pos(1132,994)\\fnSegoe UI\\fs16\\b1\\bord0\\shad0\\1c&H%s&}Tone: %s",
        tm_hover and "000000" or "FFFFFF", tm_labels[current_tm] or current_tm
    ))

    -- 3. Pílula de Áudio (Clique/A abre o menu rolável; Scroll troca rápido)
    local aud_label, _ = get_track_info("audio")
    local aud_hover = in_box(mx, my, 1244, 972, 210, 44)
        or active_menu == "audio"
        or (active_menu == nil and focused_widget == "btn_audio")
    table.insert(lines, ass_round_rect(
        1244, 972, 210, 44, 22,
        aud_hover and "FFFFFF" or "2A2A2A",
        aud_hover and "00" or "20",
        aud_hover and 2 or 1, "FFFFFF", aud_hover and "00" or "D0"
    ))
    table.insert(lines, string.format(
        "{\\an5\\pos(1349,994)\\fnSegoe UI\\fs16\\b1\\bord0\\shad0\\1c&H%s&}Áudio: %s",
        aud_hover and "000000" or "FFFFFF", aud_label
    ))

    -- 4. Pílula de Legenda (Clique/A abre o menu rolável; Scroll troca rápido)
    local sub_label, _ = get_track_info("sub")
    local sub_hover = in_box(mx, my, 1466, 972, 278, 44)
        or active_menu == "sub"
        or (active_menu == nil and focused_widget == "btn_sub")
    table.insert(lines, ass_round_rect(
        1466, 972, 278, 44, 22,
        sub_hover and "FFFFFF" or "2A2A2A",
        sub_hover and "00" or "20",
        sub_hover and 2 or 1, "FFFFFF", sub_hover and "00" or "D0"
    ))
    table.insert(lines, string.format(
        "{\\an5\\pos(1605,994)\\fnSegoe UI\\fs16\\b1\\bord0\\shad0\\1c&H%s&}Legenda: %s",
        sub_hover and "000000" or "FFFFFF", sub_label
    ))

    -- 3. MENU FLUTUANTE UNIFICADO (TONE MAPPING / ÁUDIO / LEGENDA) COM SCROLL E D-PAD
    if active_menu ~= nil then
        local menu_list, header_text, menu_x, menu_w = get_active_menu_info()
        if menu_list and #menu_list > 0 then
            local total_items = #menu_list
            if menu_focused_idx > total_items then menu_focused_idx = total_items end
            if menu_focused_idx < 1 then menu_focused_idx = 1 end

            local max_offset = math.max(0, total_items - MENU_MAX_VISIBLE)
            if menu_scroll_offset > max_offset then menu_scroll_offset = max_offset end
            if menu_scroll_offset < 0 then menu_scroll_offset = 0 end

            local visible_count = math.min(total_items, MENU_MAX_VISIBLE)
            local item_h = 44
            local menu_h = 58 + (visible_count * item_h) + 14
            local menu_y = 894 - menu_h

            -- Fundo do Menu
            table.insert(lines, ass_round_rect(menu_x, menu_y, menu_w, menu_h, 24, "121212", "12", 1, "FFFFFF", "C8"))

            -- Cabeçalho do Menu
            table.insert(lines, string.format(
                "{\\an4\\pos(%d,%d)\\fnSegoe UI\\fs15\\b1\\bord0\\shad0\\1c&H999999&}%s",
                menu_x + 22, menu_y + 28, header_text
            ))

            -- Itens da Lista
            for i = 1, visible_count do
                local idx = menu_scroll_offset + i
                local item = menu_list[idx]
                if item then
                    local iy = menu_y + 48 + ((i - 1) * item_h)
                    local ix = menu_x + 14
                    local iw = menu_w - 36
                    local ih = 38
                    local item_hover = in_box(mx, my, ix, iy, iw, ih)
                    local is_focused = (idx == menu_focused_idx) or item_hover

                    if is_focused then
                        table.insert(lines, ass_round_rect(
                            ix, iy, iw, ih, 14,
                            "FFFFFF", "00", 2, "FFFFFF", "00"
                        ))
                    elseif item.selected then
                        table.insert(lines, ass_round_rect(
                            ix, iy, iw, ih, 14,
                            "2E2E2E", "00", 1, "FFFFFF", "80"
                        ))
                    end

                    local text_color = is_focused and "000000" or "FFFFFF"
                    local prefix = item.selected and "✓ " or ""
                    table.insert(lines, string.format(
                        "{\\an4\\pos(%d,%d)\\fnSegoe UI\\fs16\\b1\\bord0\\shad0\\1c&H%s&}%s%s",
                        ix + 16, iy + 19, text_color, prefix, ass_escape(item.label)
                    ))
                end
            end

            -- Barra de rolagem lateral (Scrollbar) se houver mais de 7 opções
            if total_items > MENU_MAX_VISIBLE then
                local track_x = menu_x + menu_w - 14
                local track_y = menu_y + 50
                local track_h = (visible_count * item_h) - 8
                table.insert(lines, ass_round_rect(track_x, track_y, 5, track_h, 2, "444444", "40", 0))

                local thumb_h = math.max(24, round(track_h * (MENU_MAX_VISIBLE / total_items)))
                local scroll_pct = max_offset > 0 and (menu_scroll_offset / max_offset) or 0
                local thumb_y = track_y + round((track_h - thumb_h) * scroll_pct)
                table.insert(lines, ass_round_rect(track_x, thumb_y, 5, thumb_h, 2, "FFFFFF", "00", 0))
            end
        end
    end

    ov.res_x = 1920
    ov.res_y = 1080
    ov.data = table.concat(lines, "\n")
    ov:update()
end

local function seek_to_mouse(mx)
    local duration = mp.get_property_number("duration", 0)
    if duration > 0 then
        local pct = math.min(100, math.max(0, ((mx - 276) / 1368) * 100))
        mp.commandv("seek", string.format("%.2f", pct), "absolute-percent+exact")
    end
end

local function vol_to_mouse(mx)
    local v = math.min(100, math.max(0, round(((mx - 480) / 96) * 100)))
    mp.set_property_number("volume", v)
    if v > 0 then mp.set_property_bool("mute", false) end
end

-- Scroll do Mouse (Roda para cima / para baixo)
local function handle_wheel(dir)
    local mx, my, _ = get_mouse_1080p()
    ui_visible = true
    last_activity = mp.get_time()

    -- 1. Se algum menu flutuante (Tone Mapping, Áudio ou Legenda) estiver aberto:
    if active_menu ~= nil then
        local menu_list = get_active_menu_info()
        if menu_list and #menu_list > MENU_MAX_VISIBLE then
            local max_offset = math.max(0, #menu_list - MENU_MAX_VISIBLE)
            menu_scroll_offset = math.min(max_offset, math.max(0, menu_scroll_offset + (dir * 2)))
        elseif active_menu == "tm" then
            step_tone_mapping(dir)
        elseif active_menu == "audio" then
            step_audio(dir)
        elseif active_menu == "sub" then
            step_subtitle(dir)
        end
        render_ui()
        return
    end

    -- 2. Se o mouse estiver sobre a pílula Legenda, passa as legendas direto no scroll
    if in_box(mx, my, 1466, 972, 278, 44) then
        step_subtitle(dir)
        render_ui()
        return
    end

    -- 3. Se o mouse estiver sobre a pílula de Áudio, alterna as faixas de áudio no scroll
    if in_box(mx, my, 1244, 972, 210, 44) then
        step_audio(dir)
        render_ui()
        return
    end

    -- 4. Se o mouse estiver sobre a pílula de Tone Mapping, alterna o algoritmo no scroll
    if in_box(mx, my, 1032, 972, 200, 44) then
        step_tone_mapping(dir)
        render_ui()
        return
    end

    -- 5. Se o mouse estiver sobre o controle de Sync, ajusta a sincronia em 0.1s
    if in_box(mx, my, 800, 972, 220, 44) then
        adjust_sub_delay(-dir * 0.1)
        render_ui()
        return
    end

    -- 6. Padrão: ajusta o volume com o scroll
    local vol = mp.get_property_number("volume", 100)
    local next_vol = math.min(100, math.max(0, round(vol - (dir * 5))))
    mp.set_property_number("volume", next_vol)
    if next_vol > 0 then mp.set_property_bool("mute", false) end
    render_ui()
end

mp.add_forced_key_binding("WHEEL_UP", "lypeflix_wheel_up", function()
    handle_wheel(-1)
end)

mp.add_forced_key_binding("WHEEL_DOWN", "lypeflix_wheel_down", function()
    handle_wheel(1)
end)

-- Clique do Mouse na Interface Customizada
mp.add_forced_key_binding("MBTN_LEFT", "lypeflix_mouse_left", function(tbl)
    local mx, my, _ = get_mouse_1080p()
    last_activity = mp.get_time()

    if tbl.event == "up" then
        is_dragging_seek = false
        is_dragging_vol = false
        render_ui()
        return
    end

    if tbl.event == "down" or tbl.event == "press" then
        -- Clique no botão flutuante [ ❯❯ Pular Abertura ] (funciona mesmo se o dock estiver oculto)
        if is_in_intro() and in_box(mx, my, 1524, 834, 256, 52) then
            trigger_skip_intro()
            render_ui()
            return
        end

        if not ui_visible then
            ui_visible = true
            render_ui()
            return
        end

        -- Verifica cliques nas pílulas de Tone Mapping, Áudio e Legenda (abre/troca entre menus)
        if in_box(mx, my, 1032, 972, 200, 44) then
            toggle_popup_menu("tm")
            render_ui()
            return
        end

        if in_box(mx, my, 1244, 972, 210, 44) then
            toggle_popup_menu("audio")
            render_ui()
            return
        end

        if in_box(mx, my, 1466, 972, 278, 44) then
            toggle_popup_menu("sub")
            render_ui()
            return
        end

        -- Se algum menu flutuante estiver aberto, verifica clique nos itens da lista
        if active_menu ~= nil then
            local menu_list, _, menu_x, menu_w = get_active_menu_info()
            if menu_list and #menu_list > 0 then
                local total_items = #menu_list
                local visible_count = math.min(total_items, MENU_MAX_VISIBLE)
                local item_h = 44
                local menu_h = 58 + (visible_count * item_h) + 14
                local menu_y = 894 - menu_h

                if in_box(mx, my, menu_x, menu_y, menu_w, menu_h) then
                    for i = 1, visible_count do
                        local iy = menu_y + 48 + ((i - 1) * item_h)
                        local ix = menu_x + 14
                        local iw = menu_w - 36
                        local ih = 38
                        if in_box(mx, my, ix, iy, iw, ih) then
                            local chosen = menu_list[menu_scroll_offset + i]
                            if chosen then
                                if active_menu == "tm" then
                                    apply_tone_mapping(chosen.id, false)
                                elseif active_menu == "audio" then
                                    mp.set_property("aid", chosen.id)
                                    show_toast("Áudio: " .. chosen.label)
                                elseif active_menu == "sub" then
                                    mp.set_property("sid", chosen.id)
                                    show_toast("Legenda: " .. chosen.label)
                                end
                                active_menu = nil
                                render_ui()
                            end
                            return
                        end
                    end
                    return
                else
                    -- Clicou fora do menu flutuante: fecha o menu
                    active_menu = nil
                    render_ui()
                    return
                end
            else
                active_menu = nil
            end
        end

        -- Botão Voltar ou Botão X
        if in_box(mx, my, 60, 40, 136, 46) or in_box(mx, my, 1814, 40, 46, 46) then
            quit_player()
            return
        end

        -- Barra de Progresso (Seekbar)
        if in_box(mx, my, 268, 922, 1384, 36) then
            is_dragging_seek = true
            seek_to_mouse(mx)
            render_ui()
            return
        end

        -- Play / Pause
        if in_box(mx, my, 176, 972, 54, 44) then
            mp.command("cycle pause")
            render_ui()
            return
        end

        -- -10s
        if in_box(mx, my, 240, 972, 68, 44) then
            mp.command("seek -10")
            render_ui()
            return
        end

        -- +10s
        if in_box(mx, my, 316, 972, 68, 44) then
            mp.command("seek 10")
            render_ui()
            return
        end

        -- Mute / Unmute
        if in_box(mx, my, 392, 972, 78, 44) then
            mp.command("cycle mute")
            render_ui()
            return
        end

        -- Barra de Volume
        if in_box(mx, my, 474, 975, 108, 36) then
            is_dragging_vol = true
            vol_to_mouse(mx)
            render_ui()
            return
        end

        -- Sincronia de Legenda: [-]
        if in_box(mx, my, 800, 972, 40, 44) then
            adjust_sub_delay(-0.1)
            render_ui()
            return
        end

        -- Sincronia de Legenda: [Sync: 0.0s] (Zerar)
        if in_box(mx, my, 844, 972, 132, 44) then
            reset_sub_delay()
            render_ui()
            return
        end

        -- Sincronia de Legenda: [+]
        if in_box(mx, my, 980, 972, 40, 44) then
            adjust_sub_delay(0.1)
            render_ui()
            return
        end

        -- Clique no centro do vídeo alterna Play/Pause
        if not in_box(mx, my, 140, 906, 1640, 128) then
            mp.command("cycle pause")
            render_ui()
        end
    end
end, { complex = true })

mp.observe_property("mouse-pos", "native", function()
    local mx, my, _ = get_mouse_1080p()
    if math.abs(mx - last_mx) > 2 or math.abs(my - last_my) > 2 then
        last_mx, last_my = mx, my
        ui_visible = true
        last_activity = mp.get_time()
        if is_dragging_seek then
            seek_to_mouse(mx)
        elseif is_dragging_vol then
            vol_to_mouse(mx)
        end
        render_ui()
    end
end)

mp.register_event("file-loaded", function()
    apply_tone_mapping(current_tm, true)
    -- Fallback automático: se intro_start não veio pela API, verifica os capítulos internos do arquivo no MPV
    if intro_start < 0 or intro_end <= intro_start then
        local chapters = mp.get_property_native("chapter-list") or {}
        for i, ch in ipairs(chapters) do
            local t = string.lower(ch.title or "")
            local is_op = (string.find(t, "intro") ~= nil or string.find(t, "opening") ~= nil or string.find(t, "abertura") ~= nil or t == "op" or string.find(t, "^op ") ~= nil or string.find(t, " op$") ~= nil)
            local is_ed = (string.find(t, "end") ~= nil or string.find(t, "outro") ~= nil or string.find(t, "credits") ~= nil)
            if is_op and not is_ed and ch.time then
                local next_ch = chapters[i + 1]
                if next_ch and next_ch.time and next_ch.time > ch.time then
                    intro_start = ch.time
                    intro_end = next_ch.time
                    break
                end
            end
        end
    end
    mark_ready()
    render_ui()
end)
mp.register_event("playback-restart", mark_ready)

-- Atalhos de Teclado
mp.add_forced_key_binding("ESC", "lypeflix_esc", function()
    if active_menu ~= nil then
        active_menu = nil
        render_ui()
    else
        quit_player()
    end
end)
mp.add_forced_key_binding("BS", "lypeflix_bs", quit_player)
mp.add_forced_key_binding("q", "lypeflix_q", quit_player)
mp.add_forced_key_binding("t", "lypeflix_tm", function()
    ui_visible = true
    last_activity = mp.get_time()
    step_tone_mapping(1)
    render_ui()
end)
mp.add_forced_key_binding("z", "lypeflix_sub_minus", function()
    ui_visible = true
    last_activity = mp.get_time()
    adjust_sub_delay(-0.1)
    render_ui()
end)
mp.add_forced_key_binding("x", "lypeflix_sub_plus", function()
    ui_visible = true
    last_activity = mp.get_time()
    adjust_sub_delay(0.1)
    render_ui()
end)
mp.add_forced_key_binding("SPACE", "lypeflix_space", function()
    ui_visible = true
    last_activity = mp.get_time()
    mp.command("cycle pause")
    render_ui()
end)
mp.add_forced_key_binding("RIGHT", "lypeflix_right", function()
    ui_visible = true
    last_activity = mp.get_time()
    mp.command("seek 10")
    render_ui()
end)
mp.add_forced_key_binding("LEFT", "lypeflix_left", function()
    ui_visible = true
    last_activity = mp.get_time()
    mp.command("seek -10")
    render_ui()
end)

-- Atalho 'S' para Pular Abertura (Skip Intro)
mp.add_forced_key_binding("s", "lypeflix_skip_intro", function()
    if trigger_skip_intro() then
        render_ui()
    end
end)
mp.add_forced_key_binding("S", "lypeflix_skip_intro_upper", function()
    if trigger_skip_intro() then
        render_ui()
    end
end)

-- Atalhos da Suíte de Shaders do Anime4K (CTRL+1 a CTRL+6 e CTRL+0 / CTRL+d)
for k, _ in pairs(anime4k_modes) do
    mp.add_forced_key_binding("Ctrl+" .. k, "lypeflix_anime4k_" .. k, function()
        ui_visible = true
        last_activity = mp.get_time()
        apply_anime4k(k)
    end)
end

mp.add_forced_key_binding("Ctrl+0", "lypeflix_anime4k_off_0", function()
    ui_visible = true
    last_activity = mp.get_time()
    clear_anime4k()
    render_ui()
end)
mp.add_forced_key_binding("Ctrl+d", "lypeflix_anime4k_off_d", function()
    ui_visible = true
    last_activity = mp.get_time()
    clear_anime4k()
    render_ui()
end)
mp.add_forced_key_binding("Ctrl+D", "lypeflix_anime4k_off_D", function()
    ui_visible = true
    last_activity = mp.get_time()
    clear_anime4k()
    render_ui()
end)

mp.add_forced_key_binding("MBTN_LEFT_DBL", "lypeflix_dblclick", function() end)
mp.add_forced_key_binding("f", "lypeflix_f", function() end)
mp.set_property("window-dragging", "no")

-- Mapeamento Nativo de Controle Xbox / Gamepad (XInput) no MPV
local last_gp_time = {}
local function can_run_gp(key, cooldown)
    local now = mp.get_time()
    local prev = last_gp_time[key] or 0
    if (now - prev) < (cooldown or 0.18) then
        return false
    end
    last_gp_time[key] = now
    return true
end

local function wake_ui_with_default_focus()
    if not ui_visible then
        ui_visible = true
        focused_widget = "btn_play"
        last_dock_widget = "btn_play"
        last_activity = mp.get_time()
        render_ui()
        return true
    end
    last_activity = mp.get_time()
    return false
end

local function apply_focused_menu_item()
    local menu_list = get_active_menu_info()
    if menu_list and #menu_list > 0 then
        local idx = math.max(1, math.min(#menu_list, menu_focused_idx))
        local chosen = menu_list[idx]
        if chosen then
            if active_menu == "tm" then
                apply_tone_mapping(chosen.id, false)
            elseif active_menu == "audio" then
                mp.set_property("aid", chosen.id)
                show_toast("Áudio: " .. chosen.label)
            elseif active_menu == "sub" then
                mp.set_property("sid", chosen.id)
                show_toast("Legenda: " .. chosen.label)
            end
        end
    end
    active_menu = nil
end

local function gp_action_a()
    if not can_run_gp("A", 0.18) then return end
    if wake_ui_with_default_focus() then return end

    if active_menu ~= nil then
        apply_focused_menu_item()
        render_ui()
        return
    end

    if focused_widget == "btn_play" or focused_widget == "seekbar" then
        mp.command("cycle pause")
    elseif focused_widget == "btn_seek_back" then
        mp.command("seek -10")
    elseif focused_widget == "btn_seek_fwd" then
        mp.command("seek 10")
    elseif focused_widget == "btn_vol" then
        mp.command("cycle mute")
    elseif focused_widget == "btn_sync_minus" then
        adjust_sub_delay(-0.1)
    elseif focused_widget == "btn_sync" then
        reset_sub_delay()
    elseif focused_widget == "btn_sync_plus" then
        adjust_sub_delay(0.1)
    elseif focused_widget == "btn_tone" then
        toggle_popup_menu("tm")
    elseif focused_widget == "btn_audio" then
        toggle_popup_menu("audio")
    elseif focused_widget == "btn_sub" then
        toggle_popup_menu("sub")
    elseif focused_widget == "btn_skip_intro" then
        trigger_skip_intro()
    elseif focused_widget == "btn_back" or focused_widget == "btn_close" then
        quit_player()
        return
    else
        mp.command("cycle pause")
    end
    render_ui()
end

local function gp_action_b()
    if not can_run_gp("B", 0.18) then return end
    local now = mp.get_time()

    if active_menu ~= nil then
        active_menu = nil
        last_activity = now
        last_b_press_time = now
        render_ui()
        return
    end

    if ui_visible then
        if (now - last_b_press_time) < 0.45 then
            quit_player()
            return
        end
        last_b_press_time = now
        ui_visible = false
        render_ui()
    else
        quit_player()
    end
end

local function gp_action_right()
    if not can_run_gp("RIGHT", 0.15) then return end
    if wake_ui_with_default_focus() then return end

    if active_menu ~= nil then
        if active_menu == "tm" then
            toggle_popup_menu("audio")
        elseif active_menu == "audio" then
            toggle_popup_menu("sub")
        end
        render_ui()
        return
    end

    local dock_idx = get_dock_index(focused_widget)
    if dock_idx then
        local next_idx = math.min(#dock_widgets, dock_idx + 1)
        focused_widget = dock_widgets[next_idx]
        last_dock_widget = focused_widget
    elseif focused_widget == "btn_back" then
        focused_widget = "btn_close"
    elseif focused_widget == "seekbar" then
        mp.command("seek 10")
    end
    render_ui()
end

local function gp_action_left()
    if not can_run_gp("LEFT", 0.15) then return end
    if wake_ui_with_default_focus() then return end

    if active_menu ~= nil then
        if active_menu == "sub" then
            toggle_popup_menu("audio")
        elseif active_menu == "audio" then
            toggle_popup_menu("tm")
        end
        render_ui()
        return
    end

    local dock_idx = get_dock_index(focused_widget)
    if dock_idx then
        local prev_idx = math.max(1, dock_idx - 1)
        focused_widget = dock_widgets[prev_idx]
        last_dock_widget = focused_widget
    elseif focused_widget == "btn_close" then
        focused_widget = "btn_back"
    elseif focused_widget == "seekbar" then
        mp.command("seek -10")
    end
    render_ui()
end

local function gp_action_up()
    if not can_run_gp("UP", 0.15) then return end
    if wake_ui_with_default_focus() then return end

    if active_menu ~= nil then
        local list = get_active_menu_info()
        if list and #list > 0 then
            menu_focused_idx = math.max(1, menu_focused_idx - 1)
            if menu_focused_idx <= menu_scroll_offset then
                menu_scroll_offset = math.max(0, menu_focused_idx - 1)
            end
        end
        render_ui()
        return
    end

    local dock_idx = get_dock_index(focused_widget)
    if dock_idx then
        last_dock_widget = focused_widget
        if is_in_intro() and dock_idx >= 8 then
            focused_widget = "btn_skip_intro"
        else
            focused_widget = "seekbar"
        end
    elseif focused_widget == "btn_skip_intro" then
        focused_widget = "seekbar"
    elseif focused_widget == "seekbar" then
        local last_idx = get_dock_index(last_dock_widget) or 1
        if last_idx >= 8 then
            focused_widget = "btn_close"
        else
            focused_widget = "btn_back"
        end
    end
    render_ui()
end

local function gp_action_down()
    if not can_run_gp("DOWN", 0.15) then return end
    if wake_ui_with_default_focus() then return end

    if active_menu ~= nil then
        local list = get_active_menu_info()
        if list and #list > 0 then
            menu_focused_idx = math.min(#list, menu_focused_idx + 1)
            if menu_focused_idx > (menu_scroll_offset + MENU_MAX_VISIBLE) then
                menu_scroll_offset = math.max(0, menu_focused_idx - MENU_MAX_VISIBLE)
            end
        end
        render_ui()
        return
    end

    if focused_widget == "btn_back" or focused_widget == "btn_close" then
        focused_widget = "seekbar"
    elseif focused_widget == "seekbar" then
        local last_idx = get_dock_index(last_dock_widget) or 1
        if is_in_intro() and last_idx >= 8 then
            focused_widget = "btn_skip_intro"
        else
            focused_widget = last_dock_widget or "btn_play"
        end
    elseif focused_widget == "btn_skip_intro" then
        focused_widget = last_dock_widget or "btn_sub"
    end
    render_ui()
end

local function gp_action_y()
    if not can_run_gp("Y", 0.2) then return end
    if trigger_skip_intro() then
        render_ui()
    end
end

local function gp_action_x()
    if not can_run_gp("X", 0.2) then return end
    ui_visible = true
    last_activity = mp.get_time()
    if active_menu == nil then
        toggle_popup_menu("sub")
    elseif active_menu == "sub" then
        toggle_popup_menu("tm")
    elseif active_menu == "tm" then
        toggle_popup_menu("audio")
    else
        active_menu = nil
    end
    render_ui()
end

local function gp_action_start()
    if not can_run_gp("START", 0.2) then return end
    ui_visible = not ui_visible
    if ui_visible then
        last_activity = mp.get_time()
    else
        active_menu = nil
    end
    render_ui()
end

-- Bindings nativos do MPV (--input-gamepad=yes e joystick legado)
mp.add_forced_key_binding("GAMEPAD_A", "lypeflix_gp_a", gp_action_a)
mp.add_forced_key_binding("JOY_BTN0", "lypeflix_joy_btn0", gp_action_a)

mp.add_forced_key_binding("GAMEPAD_B", "lypeflix_gp_b", gp_action_b)
mp.add_forced_key_binding("JOY_BTN1", "lypeflix_joy_btn1", gp_action_b)

mp.add_forced_key_binding("GAMEPAD_DPAD_RIGHT", "lypeflix_gp_right", gp_action_right)
mp.add_forced_key_binding("JOY_RIGHT", "lypeflix_joy_right", gp_action_right)

mp.add_forced_key_binding("GAMEPAD_DPAD_LEFT", "lypeflix_gp_left", gp_action_left)
mp.add_forced_key_binding("JOY_LEFT", "lypeflix_joy_left", gp_action_left)

mp.add_forced_key_binding("GAMEPAD_DPAD_UP", "lypeflix_gp_up", gp_action_up)
mp.add_forced_key_binding("JOY_UP", "lypeflix_joy_up", gp_action_up)

mp.add_forced_key_binding("GAMEPAD_DPAD_DOWN", "lypeflix_gp_down", gp_action_down)
mp.add_forced_key_binding("JOY_DOWN", "lypeflix_joy_down", gp_action_down)

mp.add_forced_key_binding("GAMEPAD_Y", "lypeflix_gp_y", gp_action_y)
mp.add_forced_key_binding("JOY_BTN3", "lypeflix_joy_btn3", gp_action_y)

mp.add_forced_key_binding("GAMEPAD_X", "lypeflix_gp_x", gp_action_x)
mp.add_forced_key_binding("JOY_BTN2", "lypeflix_joy_btn2", gp_action_x)

mp.add_forced_key_binding("GAMEPAD_START", "lypeflix_gp_start", gp_action_start)
mp.add_forced_key_binding("JOY_BTN7", "lypeflix_joy_btn7", gp_action_start)

mp.observe_property("time-pos", "number", function(name, val)
    if val ~= nil and val >= 0 then
        last_pos = val
        pos_observed = true
    end
end)

mp.observe_property("duration", "number", function(name, val)
    if val ~= nil and val > 0 then
        media_duration = val
    end
end)

mp.add_periodic_timer(0.04, function()
    local f = io.open(cmd_file, "r")
    if f then
        local cmd = f:read("*all")
        f:close()
        if cmd and cmd ~= "" then
            local wf = io.open(cmd_file, "w")
            if wf then wf:write(""); wf:close() end

            if cmd == "GP_START" then
                gp_action_start()
            elseif cmd == "GP_A" then
                gp_action_a()
            elseif cmd == "GP_B" then
                gp_action_b()
            elseif cmd == "GP_X" then
                gp_action_x()
            elseif cmd == "GP_Y" then
                gp_action_y()
            elseif cmd == "GP_UP" then
                gp_action_up()
            elseif cmd == "GP_DOWN" then
                gp_action_down()
            elseif cmd == "GP_LEFT" then
                gp_action_left()
            elseif cmd == "GP_RIGHT" then
                gp_action_right()
            else
                ui_visible = true
                last_activity = mp.get_time()
                if cmd == "QUIT" then
                    quit_player()
                elseif cmd == "PAUSE" then
                    mp.command("cycle pause")
                elseif cmd == "SEEK_FWD" then
                    mp.command("seek 10")
                elseif cmd == "SEEK_BACK" then
                    mp.command("seek -10")
                elseif cmd == "SKIP_INTRO" then
                    trigger_skip_intro()
                elseif string.sub(cmd, 1, 8) == "ANIME4K_" then
                    local key = string.sub(cmd, 9)
                    if key == "0" or key == "D" then
                        clear_anime4k()
                    elseif anime4k_modes[key] then
                        apply_anime4k(key)
                    end
                end
            end
        end
    end
    render_ui()
end)

mp.add_periodic_timer(1, save_pos)
mp.register_event("end-file", function(event)
    if event and event.reason == "eof" and media_duration > 0 then
        last_pos = media_duration
        pos_observed = true
    end
    save_pos()
end)
mp.register_event("shutdown", save_pos)
"##;

    let lua_script = lua_template
        .replace("__POS_FILE__", &pos_file_str)
        .replace("__CMD_FILE__", &cmd_file_str)
        .replace("__READY_FILE__", &ready_file_str)
        .replace("__SHADERS_DIR__", &shaders_dir_str)
        .replace("__INTRO_START__", &format!("{:.3}", intro_start_val))
        .replace("__INTRO_END__", &format!("{:.3}", intro_end_val))
        .replace("__INITIAL_TM__", &initial_tm);

    fs::write(&lua_file, lua_script).map_err(|e| e.to_string())?;

    let mut cmd = std::process::Command::new(&mpv_path);
    cmd.current_dir(&mpv_dir);

    let clean_token = auth_token.unwrap_or_default().replace(['\r', '\n', ','], "");
    let auth_conf_path = app_data_dir.join("mpv_session.conf");
    if !clean_token.is_empty() {
        fs::write(
            &auth_conf_path,
            format!("http-header-fields=\"X-Emby-Token: {}\"\n", clean_token),
        )
        .map_err(|e| e.to_string())?;
        cmd.arg(format!("--include={}", auth_conf_path.to_string_lossy()));
    }

    cmd.arg(format!("--force-media-title={}", title.replace(['\r', '\n'], " ")))
        .arg("--no-border")
        .arg("--window-dragging=no")
        .arg("--force-window=immediate")
        .arg("--geometry=1x1-30000-30000")
        .arg("--keepaspect-window=no")
        .arg("--auto-window-resize=no")
        .arg("--hwdec=auto-safe")
        .arg("--no-config")
        .arg("--gpu-shader-cache=yes")
        .arg(format!("--gpu-shader-cache-dir={}", shader_cache_dir.to_string_lossy()))
        .arg("--glsl-shaders=")
        .arg("--profile=high-quality")
        .arg(format!("--tone-mapping={}", initial_tm))
        .arg("--hdr-compute-peak=yes")
        .arg("--osc=no")
        .arg("--osd-bar=no")
        .arg("--osd-level=0")
        .arg("--input-default-bindings=no")
        .arg("--input-gamepad=yes")
        .arg("--input-vo-keyboard=yes")
        .arg("--input-cursor=yes")
        .arg("--cursor-autohide=1000")
        .arg(format!("--script={}", lua_file.to_string_lossy()))
        .creation_flags(0x08000000);

    let aid = audio_id.unwrap_or(1);
    let sid = subtitle_id.unwrap_or(0);
    let stime = start_time.unwrap_or(0.0);

    cmd.arg(format!("--aid={}", aid));

    if sid == 0 {
        cmd.arg("--sid=no");
    } else {
        cmd.arg(format!("--sid={}", sid));
    }

    if stime > 0.0 {
        cmd.arg(format!("--start={}", stime));
    }

    const MAX_SUB_BYTES: usize = 10 * 1024 * 1024;
    let temp_sub_dir = ipc_dir.join("lypeflix_subs");
    let _ = fs::create_dir_all(&temp_sub_dir);

    if let Some(subs) = external_subs {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap_or_default();

        for (idx, sub_item) in subs.into_iter().take(16).enumerate() {
            let Ok(valid_url) = validate_http_url(&sub_item) else {
                continue;
            };
            let ext = if valid_url.contains(".ass") {
                "ass"
            } else if valid_url.contains(".vtt") {
                "vtt"
            } else {
                "srt"
            };
            let file_path = temp_sub_dir.join(format!("legenda_externa_{}.{}", idx + 1, ext));
            let mut req = client.get(valid_url);
            if !clean_token.is_empty() {
                req = req.header("X-Emby-Token", &clean_token);
            }
            if let Ok(res) = req.send().await {
                if res.status().is_success() {
                    if let Ok(bytes) = res.bytes().await {
                        if !bytes.is_empty()
                            && bytes.len() <= MAX_SUB_BYTES
                            && fs::write(&file_path, &bytes).is_ok()
                        {
                            cmd.arg(format!("--sub-file={}", file_path.to_string_lossy()));
                        }
                    }
                }
            }
        }
    }

    // Sempre passe `--` antes da URL de stream por último:
    cmd.arg("--").arg(&safe_stream_url);

    let spawn_result = tauri::async_runtime::spawn_blocking(move || {
        let mut child_proc = cmd
            .spawn()
            .map_err(|e| format!("Falha ao iniciar o MPV ({}): {}", mpv_path.display(), e))?;
        let mpv_pid = child_proc.id();

        let mut mpv_hwnd: isize = 0;
        let mut is_shown = false;
        let mut last_rect = (0, 0, 0, 0);
        let mut prev_gp_mask: u16 = 0;
        let mut held_dir_mask: u16 = 0;
        let mut next_dir_repeat = std::time::Instant::now();

        loop {
            if let Ok(Some(status)) = child_proc.try_wait() {
                if !is_shown && !status.success() {
                    return Err(format!(
                        "O reprodutor MPV encerrou com erro ao iniciar (código: {}).",
                        status
                            .code()
                            .map(|c| c.to_string())
                            .unwrap_or_else(|| "desconhecido".to_string())
                    ));
                }
                break;
            }

            // Leitura direta XInput no Windows para garantir suporte de controle Xbox no MPV
            unsafe {
                let mut xstate = XINPUT_STATE::default();
                let mut connected = false;
                for idx in 0..4 {
                    if XInputGetState(idx, &mut xstate) == 0 {
                        connected = true;
                        break;
                    }
                }
                if connected {
                    let mut mask = xstate.gamepad.w_buttons;
                    const DEADZONE: i16 = 13107;
                    if xstate.gamepad.s_thumb_ly > DEADZONE {
                        mask |= 0x0001;
                    } else if xstate.gamepad.s_thumb_ly < -DEADZONE {
                        mask |= 0x0002;
                    }
                    if xstate.gamepad.s_thumb_lx < -DEADZONE {
                        mask |= 0x0004;
                    } else if xstate.gamepad.s_thumb_lx > DEADZONE {
                        mask |= 0x0008;
                    }

                    let just_pressed = mask & !prev_gp_mask;
                    prev_gp_mask = mask;

                    let now_inst = std::time::Instant::now();
                    let dir_mask = mask & 0x000F;
                    let mut repeat_dir: u16 = 0;
                    if dir_mask == 0 {
                        held_dir_mask = 0;
                    } else if dir_mask != held_dir_mask {
                        held_dir_mask = dir_mask;
                        next_dir_repeat = now_inst + Duration::from_millis(280);
                    } else if now_inst >= next_dir_repeat {
                        repeat_dir = dir_mask;
                        next_dir_repeat = now_inst + Duration::from_millis(165);
                    }

                    let active_dir = (just_pressed & 0x000F) | repeat_dir;

                    let gp_cmd = if (just_pressed & 0x1000) != 0 {
                        Some("GP_A")
                    } else if (just_pressed & 0x2000) != 0 {
                        Some("GP_B")
                    } else if (just_pressed & 0x4000) != 0 {
                        Some("GP_X")
                    } else if (just_pressed & 0x8000) != 0 {
                        Some("GP_Y")
                    } else if (just_pressed & 0x0010) != 0 {
                        Some("GP_START")
                    } else if (active_dir & 0x0008) != 0 {
                        Some("GP_RIGHT")
                    } else if (active_dir & 0x0004) != 0 {
                        Some("GP_LEFT")
                    } else if (active_dir & 0x0001) != 0 {
                        Some("GP_UP")
                    } else if (active_dir & 0x0002) != 0 {
                        Some("GP_DOWN")
                    } else {
                        None
                    };

                    if let Some(c) = gp_cmd {
                        let _ = fs::write(&cmd_file, c);
                    }
                } else {
                    prev_gp_mask = 0;
                    held_dir_mask = 0;
                }
            }

            if mpv_hwnd == 0 {
                mpv_hwnd = find_mpv_hwnd(mpv_pid);
                if mpv_hwnd != 0 {
                    unsafe {
                        ShowWindow(mpv_hwnd, SW_HIDE);
                        attach_mpv_to_tauri(mpv_hwnd, tauri_wid);
                    }
                }
            } else if !is_shown {
                let ready = fs::read_to_string(&ready_file).unwrap_or_default();
                if ready.trim() == "1" {
                    if let Some((x, y, w, h)) = get_tauri_client_rect(tauri_wid) {
                        unsafe {
                            attach_mpv_to_tauri(mpv_hwnd, tauri_wid);
                            SetWindowPos(
                                mpv_hwnd,
                                HWND_TOP,
                                x,
                                y,
                                w,
                                h,
                                SWP_FRAMECHANGED | SWP_SHOWWINDOW,
                            );
                            ShowWindow(mpv_hwnd, SW_SHOW);
                            SetForegroundWindow(mpv_hwnd);
                            SetFocus(mpv_hwnd);
                        }
                        last_rect = (x, y, w, h);
                        is_shown = true;
                    }
                }
            } else {
                unsafe {
                    attach_mpv_to_tauri(mpv_hwnd, tauri_wid);
                }
                if let Some(rect) = get_tauri_client_rect(tauri_wid) {
                    let mpv_cur_rect = get_window_screen_rect(mpv_hwnd);
                    if rect != last_rect || mpv_cur_rect != Some(rect) {
                        let (x, y, w, h) = rect;
                        unsafe {
                            SetWindowPos(
                                mpv_hwnd,
                                HWND_TOP,
                                x,
                                y,
                                w,
                                h,
                                SWP_NOACTIVATE | SWP_FRAMECHANGED,
                            );
                        }
                        last_rect = rect;
                    }
                }
            }

            std::thread::sleep(Duration::from_millis(20));
        }

        unsafe {
            SetForegroundWindow(tauri_wid);
            SetFocus(tauri_wid);
        }

        let mut time = -1.0;
        if let Ok(content) = fs::read_to_string(&pos_file) {
            if let Ok(t) = content.trim().parse::<f64>() {
                time = t;
            }
        }

        Ok::<f64, String>(time)
    })
    .await;

    let _ = fs::remove_file(&auth_conf_path);

    let stopped_at = spawn_result.map_err(|e| e.to_string())??;

    Ok(stopped_at)
}

fn bytes_to_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[derive(serde::Serialize)]
struct SubtitleFilePayload {
    name: String,
    size: u64,
    base64: String,
}

#[tauri::command]
fn read_subtitle_file(path: String) -> Result<SubtitleFilePayload, String> {
    const ALLOWED_EXTS: &[&str] = &["srt", "ass", "ssa", "vtt", "sub", "smi", "dfxp", "ttml"];
    const MAX_SUBTITLE_SIZE: u64 = 20 * 1024 * 1024; // 20 MB

    let canonical = fs::canonicalize(&path)
        .map_err(|_| "Caminho de legenda inválido ou inacessível.".to_string())?;
    if !canonical.is_file() {
        return Err("O caminho informado não é um arquivo regular.".to_string());
    }

    let is_authorized = ALLOWED_DROPPED_PATHS
        .lock()
        .map_err(|_| "Erro interno de estado.".to_string())?
        .as_ref()
        .map(|set| set.contains(&canonical))
        .unwrap_or(false);
    if !is_authorized {
        return Err("Acesso negado: o arquivo não foi selecionado via Drag & Drop.".to_string());
    }

    let ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_EXTS.contains(&ext.as_str()) {
        return Err("Extensão de arquivo não permitida.".to_string());
    }

    let meta = fs::metadata(&canonical).map_err(|e| e.to_string())?;
    if meta.len() > MAX_SUBTITLE_SIZE {
        return Err("Arquivo de legenda excede o tamanho máximo permitido (20 MB).".to_string());
    }

    let name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("legenda.srt")
        .to_string();
    let bytes = fs::read(&canonical).map_err(|e| e.to_string())?;
    let size = bytes.len() as u64;
    let base64 = bytes_to_base64(&bytes);
    Ok(SubtitleFilePayload { name, size, base64 })
}

#[tauri::command]
fn exit_app(app: tauri::AppHandle) {
    app.exit(0);
}

fn main() {
    tauri::Builder::default()
        .on_window_event(|_window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                if let Ok(mut guard) = ALLOWED_DROPPED_PATHS.lock() {
                    let set = guard.get_or_insert_with(HashSet::new);
                    for p in paths {
                        if let Ok(canonical) = fs::canonicalize(p) {
                            if canonical.is_file() {
                                set.insert(canonical);
                            }
                        }
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            play_in_mpv,
            toggle_fullscreen,
            send_mpv_command,
            exit_app,
            read_subtitle_file,
            opensubtitles::get_opensubtitles_status,
            opensubtitles::save_and_connect_opensubtitles,
            opensubtitles::test_opensubtitles_connection,
            opensubtitles::disconnect_opensubtitles,
            opensubtitles::search_opensubtitles,
            opensubtitles::download_opensubtitles_subtitle,
            omdb::get_omdb_status,
            omdb::get_omdb_cached_critic_scores,
            omdb::save_and_test_omdb_key,
            omdb::test_omdb_connection,
            omdb::disconnect_omdb,
            omdb::get_omdb_ratings
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
