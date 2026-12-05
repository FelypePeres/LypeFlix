// src/components/MediaInfoModal.jsx
import React, { useState, useEffect, useCallback } from 'react';
import { getServerUrl, getAuthHeader } from '../api/jellyfin';
import { clearGamepadFocus } from '../hooks/useGamepadNavigation';

function formatFileSize(bytes) {
  if (!bytes || isNaN(bytes)) return 'N/A';
  if (bytes >= 1073741824) {
    return `${(bytes / 1073741824).toFixed(2)} GiB`;
  }
  if (bytes >= 1048576) {
    return `${(bytes / 1048576).toFixed(1)} MiB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${bytes} B`;
}

function formatBitrate(bps) {
  if (!bps || isNaN(bps)) return 'N/A';
  if (bps >= 1000000) {
    return `${(bps / 1000000).toFixed(1)} Mbps`;
  }
  if (bps >= 1000) {
    return `${Math.round(bps / 1000)} kbps`;
  }
  return `${bps} bps`;
}

function formatChannels(channels, layout) {
  if (layout) return layout;
  if (!channels) return 'N/A';
  if (channels === 8) return '7.1';
  if (channels === 7) return '6.1';
  if (channels === 6) return '5.1';
  if (channels === 3) return '2.1';
  if (channels === 2) return '2.0 (Estéreo)';
  if (channels === 1) return '1.0 (Mono)';
  return `${channels} canais`;
}

function CopyButton({ copied, onClick, label, title }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title || label}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg lype-glass-pill text-xs font-medium text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none shrink-0"
    >
      {copied ? (
        <>
          <svg className="w-3.5 h-3.5 shrink-0 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M5 13l4 4L19 7" />
          </svg>
          <span>Copiado</span>
        </>
      ) : (
        <>
          <svg className="w-3.5 h-3.5 shrink-0 text-white/75" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
            />
          </svg>
          <span>{label}</span>
        </>
      )}
    </button>
  );
}

export default function MediaInfoModal({ item, onClose }) {
  const [mediaData, setMediaData] = useState(item);
  const [loading, setLoading] = useState(false);
  const [copiedKey, setCopiedKey] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3000);
  }, []);

  const copyToClipboard = useCallback(
    (text, key) => {
      if (!text) return;
      navigator.clipboard.writeText(text).then(
        () => {
          setCopiedKey(key);
          showToast('Copiado para a área de transferência.');
          setTimeout(() => {
            setCopiedKey((prev) => (prev === key ? null : prev));
          }, 2000);
        },
        () => {
          showToast('Falha ao copiar texto.');
        }
      );
    },
    [showToast]
  );

  // Busca detalhes técnicos completos caso necessário
  useEffect(() => {
    if (!item?.Id) return;

    let active = true;
    const fetchFullData = async () => {
      try {
        setLoading(true);
        const serverUrl = getServerUrl();
        const authHeader = getAuthHeader();
        const userId = localStorage.getItem('jellyfin_user_id');

        const res = await fetch(
          `${serverUrl}/Users/${userId}/Items/${item.Id}?Fields=MediaSources,MediaStreams,Path,Overview&_t=${Date.now()}`,
          { headers: { 'X-Emby-Authorization': authHeader } }
        );
        const data = await res.json();
        if (active && data) {
          setMediaData(data);
        }
      } catch (err) {
        console.error('Erro ao buscar dados técnicos de mídia:', err);
      } finally {
        if (active) setLoading(false);
      }
    };

    fetchFullData();
    return () => {
      active = false;
    };
  }, [item?.Id]);

  // Tecla ESC e evento customizado de voltar do controle Xbox
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    const handleCustomBack = (e) => {
      e.preventDefault();
      onClose();
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('lypeflix-mediainfo-back', handleCustomBack);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('lypeflix-mediainfo-back', handleCustomBack);
    };
  }, [onClose]);

  useEffect(() => {
    clearGamepadFocus();
  }, []);

  const mediaSource = mediaData?.MediaSources?.[0] || {};
  const filePath = mediaSource.Path || mediaData?.Path || '';
  const fileName = filePath ? filePath.split(/[/\\]/).pop() : mediaData?.Name || 'Arquivo de mídia';
  const container = (mediaSource.Container || (filePath ? filePath.split('.').pop() : '') || '').toLowerCase();
  const fileSize = mediaSource.Size || 0;

  const streams = mediaSource.MediaStreams || mediaData?.MediaStreams || [];
  const videoStreams = streams.filter((s) => s.Type === 'Video');
  const audioStreams = streams.filter((s) => s.Type === 'Audio');

  // Helper para copiar os dados técnicos de um bloco em formato texto
  const copyTrackData = (trackTitle, details) => {
    const lines = [`[${trackTitle}]`];
    details.forEach(({ label, value }) => {
      if (value && value !== 'N/A') {
        lines.push(`${label}: ${value}`);
      }
    });
    return lines.join('\n');
  };

  const contentTypeLabel =
    item?.Type === 'Episode'
      ? `Episódio${item?.IndexNumber ? ` ${item.IndexNumber}` : ''}`
      : 'Filme';
  const headerSubtitle = [item?.Name, contentTypeLabel].filter(Boolean).join(' • ');

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[120] bg-black/55 backdrop-blur-sm text-white flex items-center justify-center p-3 sm:p-5 font-sans animate-in fade-in duration-200 select-none"
    >
      {/* Toast flutuante discreto */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          onClick={(e) => e.stopPropagation()}
          className="fixed bottom-5 right-5 z-[150] max-w-sm px-4 py-2.5 rounded-xl lype-glass-bar !bg-[rgba(16,16,22,0.88)] border border-white/[0.14] text-white/95 text-xs sm:text-sm font-medium flex items-center gap-3 shadow-[0_12px_32px_rgba(0,0,0,0.8)] animate-in fade-in slide-in-from-bottom-2 duration-200"
        >
          <svg className="w-4 h-4 text-white shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
          </svg>
          <span>{toast}</span>
        </div>
      )}

      {/* PAINEL CENTRAL EM VIDRO ESCURO */}
      <div
        data-gamepad-scope="media-info-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[92vh] lype-glass-modal !bg-[linear-gradient(180deg,rgba(18,18,24,0.68)_0%,rgba(8,8,12,0.78)_100%)] !backdrop-blur-2xl !border-white/[0.12] !shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12),0_24px_64px_rgba(0,0,0,0.85)] rounded-2xl flex flex-col overflow-hidden"
      >
        {/* CABEÇALHO */}
        <header
          data-gamepad-row="mediainfo-header"
          className="px-6 sm:px-7 py-4 bg-white/[0.02] border-b border-white/[0.06] flex items-center justify-between gap-4 shrink-0"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <button
              type="button"
              onClick={onClose}
              title="Voltar (ESC)"
              aria-label="Voltar"
              className="!p-0 w-9 h-9 rounded-full lype-glass-pill flex items-center justify-center text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none shrink-0"
            >
              <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M15 19l-7-7 7-7" />
              </svg>
            </button>

            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight text-left truncate">
                Informações sobre mídia
              </h1>
              {headerSubtitle && (
                <p className="text-xs sm:text-sm text-white/60 truncate mt-0.5">{headerSubtitle}</p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            title="Fechar (ESC)"
            aria-label="Fechar"
            className="!p-0 w-9 h-9 rounded-full lype-glass-pill flex items-center justify-center text-white/85 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none shrink-0"
          >
            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </header>

        {/* CONTEÚDO PRINCIPAL COM SCROLL */}
        <div
          data-gamepad-scroll-container="true"
          className="flex-1 overflow-y-auto px-6 sm:px-7 py-5 space-y-6"
        >
          {/* BLOCO 1: ARQUIVO */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <svg className="w-5 h-5 shrink-0 text-white/85" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={1.9}
                    d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"
                  />
                </svg>
                <h2 className="text-base font-semibold text-white">Arquivo</h2>
              </div>

              <CopyButton
                copied={copiedKey === 'filename'}
                onClick={() => copyToClipboard(fileName, 'filename')}
                label="Copiar nome"
                title="Copiar nome do arquivo"
              />
            </div>

            <div className="space-y-2.5">
              <p className="text-sm font-medium text-white break-words select-text leading-snug">
                {fileName}
              </p>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
                <span>
                  <span className="text-white/50">Contêiner </span>
                  <span className="font-semibold text-white/95 uppercase">
                    {container || 'N/A'}
                  </span>
                </span>
                <span className="text-white/25">|</span>
                <span>
                  <span className="text-white/50">Tamanho </span>
                  <span className="font-semibold text-white/95">{formatFileSize(fileSize)}</span>
                </span>
              </div>

              <div className="pt-1 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-white/50">Caminho do arquivo</span>
                  {filePath && (
                    <CopyButton
                      copied={copiedKey === 'filepath'}
                      onClick={() => copyToClipboard(filePath, 'filepath')}
                      label="Copiar caminho"
                      title="Copiar caminho completo"
                    />
                  )}
                </div>
                <p className="text-xs font-mono text-white/85 break-all select-text leading-relaxed">
                  {filePath || 'N/A'}
                </p>
              </div>
            </div>
          </section>

          {loading && (
            <div className="flex items-center justify-center py-6 gap-3">
              <span className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
              <span className="text-xs sm:text-sm text-white/65 font-medium">
                Carregando dados técnicos do arquivo...
              </span>
            </div>
          )}

          {/* BLOCO 2: VÍDEO */}
          {videoStreams.map((vStream, vIdx) => {
            const trackKey = `video_${vIdx}`;
            const trackTitle = vStream.DisplayTitle || vStream.Title || `Vídeo ${vIdx + 1}`;
            const resolutionStr =
              vStream.Width && vStream.Height ? `${vStream.Width} x ${vStream.Height}` : 'N/A';
            const fpsStr = vStream.RealFrameRate || vStream.AverageFrameRate;
            const bitrateStr = vStream.BitRate
              ? formatBitrate(vStream.BitRate)
              : mediaSource.Bitrate
              ? formatBitrate(mediaSource.Bitrate)
              : 'N/A';

            let doviStr = null;
            if (vStream.DvProfile !== undefined && vStream.DvProfile !== null) {
              doviStr = `Perfil ${vStream.DvProfile}${
                vStream.DvLevel ? ` (Nível ${vStream.DvLevel})` : ''
              }`;
            } else if (vStream.VideoRangeType?.toUpperCase().includes('DOVI')) {
              doviStr = vStream.VideoRangeType;
            }

            const videoSummary = [
              resolutionStr !== 'N/A' ? resolutionStr : null,
              vStream.Codec ? vStream.Codec.toUpperCase() : null,
              vStream.VideoRange || null,
            ]
              .filter(Boolean)
              .join(' • ');

            const videoDetails = [
              { label: 'Título da faixa', value: trackTitle },
              { label: 'Codec', value: (vStream.Codec || '').toUpperCase() || 'N/A' },
              { label: 'Perfil', value: vStream.Profile || 'N/A' },
              {
                label: 'Nível',
                value:
                  vStream.Level !== undefined && vStream.Level !== null && vStream.Level !== ''
                    ? String(vStream.Level)
                    : 'N/A',
              },
              { label: 'Resolução', value: resolutionStr },
              { label: 'Proporção', value: vStream.AspectRatio || 'N/A' },
              { label: 'Taxa de quadros', value: fpsStr ? `${fpsStr} fps` : 'N/A' },
              { label: 'Taxa de bits', value: bitrateStr },
              { label: 'Profundidade', value: vStream.BitDepth ? `${vStream.BitDepth} bit` : 'N/A' },
              { label: 'Faixa dinâmica', value: vStream.VideoRange || 'N/A' },
              ...(vStream.VideoRangeType && vStream.VideoRangeType !== vStream.VideoRange
                ? [{ label: 'Tipo de faixa', value: vStream.VideoRangeType }]
                : []),
              { label: 'Primárias', value: vStream.ColorPrimaries || 'N/A' },
              { label: 'Transferência', value: vStream.ColorTransfer || 'N/A' },
              { label: 'Matriz', value: vStream.ColorSpace || 'N/A' },
              ...(doviStr ? [{ label: 'Perfil Dolby Vision', value: doviStr }] : []),
            ];

            return (
              <section key={trackKey} className="pt-5 border-t border-white/[0.06] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <svg className="w-5 h-5 shrink-0 text-white/85" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={1.9}
                        d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"
                      />
                    </svg>
                    <div className="min-w-0">
                      <h2 className="text-base font-semibold text-white">
                        {videoStreams.length > 1 ? `Vídeo #${vIdx + 1}` : 'Vídeo'}
                      </h2>
                      <p className="text-xs text-white/55 truncate">
                        {videoSummary || trackTitle}
                      </p>
                    </div>
                  </div>

                  <CopyButton
                    copied={copiedKey === trackKey}
                    onClick={() => copyToClipboard(copyTrackData(trackTitle, videoDetails), trackKey)}
                    label="Copiar faixa"
                    title="Copiar detalhes da faixa de vídeo"
                  />
                </div>

                {/* Grade responsiva de rótulo e valor diretamente na superfície */}
                <dl className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-6 gap-y-3.5">
                  {videoDetails.map(({ label, value }) => (
                    <div key={label} className="min-w-0">
                      <dt className="text-xs text-white/50 truncate">{label}</dt>
                      <dd className="text-sm font-medium text-white/95 break-words select-text mt-0.5">
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            );
          })}

          {/* BLOCO 3: ÁUDIO */}
          {audioStreams.length > 0 && (
            <section className="pt-5 border-t border-white/[0.06] space-y-5">
              <div className="flex items-center gap-2.5">
                <svg className="w-5 h-5 shrink-0 text-white/85" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={1.9}
                    d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z"
                  />
                </svg>
                <div>
                  <h2 className="text-base font-semibold text-white">Áudio</h2>
                  <p className="text-xs text-white/55">
                    {audioStreams.length} {audioStreams.length === 1 ? 'faixa' : 'faixas'}
                  </p>
                </div>
              </div>

              <div className="divide-y divide-white/[0.06]">
                {audioStreams.map((aStream, aIdx) => {
                  const trackKey = `audio_${aIdx}`;
                  const trackTitle = aStream.DisplayTitle || aStream.Title || `Áudio ${aIdx + 1}`;
                  const language = aStream.Language ? aStream.Language.toUpperCase() : 'Desconhecido';
                  const codecStr = (aStream.Codec || '').toUpperCase() || 'N/A';
                  const channelsStr = formatChannels(aStream.Channels, aStream.ChannelLayout);

                  const summaryHeader = [
                    language !== 'Desconhecido' ? language : null,
                    codecStr !== 'N/A' ? codecStr : null,
                    channelsStr !== 'N/A' ? channelsStr : null,
                  ]
                    .filter(Boolean)
                    .join(' • ');

                  const trackMetaSub = [
                    `Faixa ${aIdx + 1}`,
                    aStream.IsDefault ? 'Padrão' : null,
                    aStream.IsForced ? 'Forçada' : null,
                  ]
                    .filter(Boolean)
                    .join(' • ');

                  const audioDetails = [
                    { label: 'Título da faixa', value: trackTitle },
                    { label: 'Idioma', value: language },
                    { label: 'Codec', value: codecStr },
                    ...(aStream.Profile ? [{ label: 'Perfil', value: aStream.Profile }] : []),
                    { label: 'Canais', value: channelsStr },
                    {
                      label: 'Taxa de bits',
                      value: aStream.BitRate ? formatBitrate(aStream.BitRate) : 'N/A',
                    },
                    {
                      label: 'Amostragem',
                      value: aStream.SampleRate ? `${aStream.SampleRate} Hz` : 'N/A',
                    },
                    { label: 'Faixa padrão', value: aStream.IsDefault ? 'Sim' : 'Não' },
                    { label: 'Faixa forçada', value: aStream.IsForced ? 'Sim' : 'Não' },
                  ];

                  return (
                    <div key={trackKey} className="py-4 first:pt-0 last:pb-0 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-0.5">
                          <h3 className="text-sm font-semibold text-white">
                            {summaryHeader || `Áudio #${aIdx + 1}`}
                          </h3>
                          <p className="text-xs text-white/50">{trackMetaSub}</p>
                          <p className="text-xs text-white/75 break-words select-text">
                            Título: {trackTitle}
                          </p>
                        </div>

                        <CopyButton
                          copied={copiedKey === trackKey}
                          onClick={() =>
                            copyToClipboard(copyTrackData(trackTitle, audioDetails), trackKey)
                          }
                          label="Copiar faixa"
                          title="Copiar detalhes da faixa de áudio"
                        />
                      </div>

                      <dl className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-7 gap-x-5 gap-y-3">
                        {audioDetails
                          .filter((d) => d.label !== 'Título da faixa')
                          .map(({ label, value }) => (
                            <div key={label} className="min-w-0">
                              <dt className="text-xs text-white/50 truncate">{label}</dt>
                              <dd className="text-sm font-medium text-white/95 break-words select-text mt-0.5">
                                {value}
                              </dd>
                            </div>
                          ))}
                      </dl>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {!loading && videoStreams.length === 0 && audioStreams.length === 0 && (
            <div className="py-10 px-4 text-center bg-white/[0.025] border border-white/[0.06] rounded-xl">
              <p className="text-white/55 text-sm">
                Nenhuma faixa técnica detalhada foi retornada pelo servidor para este item.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
