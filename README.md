<div align="center">
  <img src="app-icon.png" alt="LypeFlix Logo" width="96" />
  <h1>LypeFlix</h1>
  <p><strong>A lightweight, native desktop client for Jellyfin powered by Tauri, Rust, and MPV.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Tauri-v2-24C8D8?style=flat-square&logo=tauri&logoColor=white" alt="Tauri v2" />
    <img src="https://img.shields.io/badge/Rust-Backend-000000?style=flat-square&logo=rust&logoColor=white" alt="Rust" />
    <img src="https://img.shields.io/badge/React-Vite-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React" />
    <img src="https://img.shields.io/badge/Engine-libmpv-691F69?style=flat-square" alt="MPV" />
  </p>
</div>

<!-- ARRASTE SEU VÍDEO .MP4 DE DEMONSTRAÇÃO AQUI EMBAIXO -->


---

## Overview

**LypeFlix** is a performance-focused desktop media player built for **Jellyfin** users who want uncompromised **Direct Play** for high-bitrate 4K HDR / Blu-ray Remux files, real-time shader upscaling, and a couch-friendly 10-foot interface without the overhead of heavy Electron wrappers.

## Key Features

- **True Direct Play (`mpv` Engine):** Hardware-accelerated playback via external `mpv` integration with custom Lua IPC scripting—zero server-side transcoding required.
- **Real-Time Anime4K & GLSL Shaders:** Toggle upscaling and denoising shader chains on the fly directly from the custom in-player OSD overlay.
- **Controller-First Navigation:** Built-in Gamepad/Xbox controller support for seamless living-room browsing.
- **Integrated OpenSubtitles Search & Upload:** Search, download, and push external subtitles straight to your Jellyfin server without leaving the details screen.
- **Smart Ratings & Local Cache:** Fetches IMDb and Rotten Tomatoes scores via OMDb with local caching to minimize external API calls.
- **Security & Privacy by Design (BYOK):** Bring Your Own Key architecture with credentials encrypted locally via Windows DPAPI, strict Content Security Policy (CSP), and header-based stream authentication (`X-Emby-Token`).

## Screenshots

| Home & Hero Banner | Curated Home Rows |
| :---: | :---: |
| <img alt="Home & Hero Banner" src="https://github.com/user-attachments/assets/9d3547d2-c395-4abb-a597-4f82e9e0a07c" /> | <img alt="Curated Home Rows" src="https://github.com/user-attachments/assets/6af82cc9-1828-4fd1-b180-9d062b9225f5" /> |

| Movie Details & Ratings | TV Series & Episode Guide |
| :---: | :---: |
| <img alt="Movie Details & Ratings" src="https://github.com/user-attachments/assets/66a4ded4-6f45-4c16-b00f-9fe4fe0eacef" /> | <img alt="TV Series & Episode Guide" src="https://github.com/user-attachments/assets/a8751927-5c2d-4621-a586-94e30eb13b99" /> |

| Movies Library | TV Series Library |
| :---: | :---: |
| <img alt="Movies Library" src="https://github.com/user-attachments/assets/e18b039a-1508-44d7-82eb-6729a8dd949e" /> | <img alt="TV Series Library" src="https://github.com/user-attachments/assets/f4b7aa03-214a-4c90-b960-785e62e7db59" /> |

| Movie Night Roulette |
| :---: |
| <img alt="Movie Night Roulette" src="https://github.com/user-attachments/assets/01e4b090-bae7-40b8-91b8-e139a0fdcd4c" /> |






## Architecture & Tech Stack

- **Frontend:** React, Tailwind CSS, Vite
- **Desktop Core:** Rust, Tauri v2 (IPC commands, Windows DPAPI vault, custom window events)
- **Playback Pipeline:** `mpv` + Custom Lua OSD (`ass-events`) + GLSL Shaders

## Getting Started (Local Development)

### Prerequisites
- [Node.js](https://nodejs.org/) (v18+)
- [Rust & Cargo](https://www.rust-lang.org/tools/install)
- **MPV Binary:** Download a Windows build of `mpv` (e.g., [shinchiro builds](https://sourceforge.net/projects/mpv-player-windows/files/)) and place `mpv.exe` inside `src-tauri/`.

### Installation & Run
```bash
git clone [https://github.com/FelypePeres/LypeFlix.git](https://github.com/FelypePeres/LypeFlix.git)
cd LypeFlix
npm install
npm run tauri dev
