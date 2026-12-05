// src/hooks/useItemPreparation.js
import { useEffect, useReducer, useCallback } from 'react';
import {
  observeItems,
  getItemPreparationState,
  subscribePreparationState,
  subscribeItemUpdates,
} from '../api/itemPreparation';

/**
 * Conecta um componente React ao tracker global de preparação de títulos.
 * - Observa a lista de itens informada (sem reiniciar janelas já encerradas).
 * - Dispara onItemsUpdated apenas quando itens pendentes receberem dados novos do Jellyfin.
 * - Re-renderiza o componente quando algum estado de preparação mudar (ex.: conclusão ou timeout).
 */
export default function useItemPreparation(items, onItemsUpdated = null) {
  const [, forceUpdate] = useReducer((x) => x + 1, 0);

  useEffect(() => {
    if (Array.isArray(items) && items.length > 0) {
      observeItems(items);
    }
  }, [items]);

  useEffect(() => {
    return subscribePreparationState(() => {
      forceUpdate();
    });
  }, []);

  useEffect(() => {
    if (typeof onItemsUpdated !== 'function') return;
    return subscribeItemUpdates((updatedItems) => {
      onItemsUpdated(updatedItems);
    });
  }, [onItemsUpdated]);

  const getPrepState = useCallback((item) => getItemPreparationState(item), []);

  return {
    getPreparationState: getPrepState,
    isItemPreparing: useCallback((item) => getItemPreparationState(item).isPreparing, []),
  };
}
