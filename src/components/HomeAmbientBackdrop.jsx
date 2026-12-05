// src/components/HomeAmbientBackdrop.jsx
import { useEffect, useRef, useState } from 'react';

const HOVER_DEBOUNCE_MS = 120;

/**
 * Camada compartilhada de fundo ambiente na Home (atrás das fileiras).
 * Reage ao hover nos cards exibindo as cores da capa com desfoque forte e
 * camada preta translúcida, preservando o HeroBanner independente.
 */
export default function HomeAmbientBackdrop({ imageUrl }) {
  const [slots, setSlots] = useState(['', '']);
  const [activeSlot, setActiveSlot] = useState(null);

  const debounceTimerRef = useRef(null);
  const latestRequestIdRef = useRef(0);
  const activeSlotRef = useRef(null);
  const slotsRef = useRef(['', '']);

  activeSlotRef.current = activeSlot;
  slotsRef.current = slots;

  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    const requestId = ++latestRequestIdRef.current;

    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;

      if (!imageUrl) {
        if (requestId === latestRequestIdRef.current) {
          setActiveSlot(null);
        }
        return;
      }

      const currentSlot = activeSlotRef.current;
      if (currentSlot !== null && slotsRef.current[currentSlot] === imageUrl) {
        return;
      }

      const promoteUrl = (url) => {
        if (requestId !== latestRequestIdRef.current) return;
        const curr = activeSlotRef.current;
        if (curr !== null && slotsRef.current[curr] === url) return;

        const nextSlot = curr === 0 ? 1 : 0;
        setSlots((prev) => {
          const next = [...prev];
          next[nextSlot] = url;
          return next;
        });
        setActiveSlot(nextSlot);
      };

      const preloader = new Image();
      preloader.onload = () => promoteUrl(imageUrl);
      preloader.onerror = () => {
        if (requestId !== latestRequestIdRef.current) return;
        setActiveSlot(null);
      };
      preloader.src = imageUrl;

      if (preloader.complete && preloader.naturalWidth > 0) {
        promoteUrl(imageUrl);
      }
    }, HOVER_DEBOUNCE_MS);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [imageUrl]);

  return (
    <div
      aria-hidden="true"
      data-home-ambient-backdrop="true"
      className="fixed inset-0 z-0 pointer-events-none overflow-hidden bg-black"
    >
      {[0, 1].map((slotIndex) => {
        const src = slots[slotIndex];
        const isVisible = activeSlot === slotIndex && Boolean(src);

        return (
          <div
            key={slotIndex}
            className={`absolute inset-0 transition-opacity duration-500 ease-out motion-reduce:transition-none ${
              isVisible ? 'opacity-100' : 'opacity-0'
            }`}
          >
            {src && (
              <img
                src={src}
                alt=""
                decoding="async"
                className="w-full h-full object-cover scale-125 blur-[80px] saturate-[1.35]"
              />
            )}
          </div>
        );
      })}

      {/* Camada preta translúcida para manter as cores sutis sem competir com os pôsteres */}
      <div className="absolute inset-0 bg-black/[0.68]" />
    </div>
  );
}
