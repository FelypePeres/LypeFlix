// src/hooks/useMyList.js
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import {
  subscribeMyList,
  getMyListEntries,
  resolveMyListTarget,
  addToMyList,
  removeFromMyList,
  toggleMyList,
} from '../api/myList';

const getSnapshot = () => getMyListEntries();

export default function useMyList() {
  const entries = useSyncExternalStore(subscribeMyList, getSnapshot, getSnapshot);

  const savedIdsSet = useMemo(() => {
    const set = new Set();
    for (const entry of entries) {
      set.add(entry.id);
    }
    return set;
  }, [entries]);

  const items = useMemo(() => entries.map((entry) => entry.item), [entries]);

  const isSaved = useCallback(
    (itemOrId) => {
      const target = resolveMyListTarget(itemOrId);
      if (!target) return false;
      return savedIdsSet.has(target.id);
    },
    [savedIdsSet]
  );

  const add = useCallback((item) => addToMyList(item), []);
  const remove = useCallback((itemOrId) => removeFromMyList(itemOrId), []);
  const toggle = useCallback((item) => toggleMyList(item), []);

  return {
    entries,
    items,
    savedIdsSet,
    isSaved,
    add,
    remove,
    toggle,
  };
}
