import { create } from 'zustand';

interface RecordsUnsavedState {
  hasUnsavedChanges: boolean;
  dirtySources: Set<string>;
  setHasUnsavedChanges: (value: boolean, source?: string) => void;
}

export const useRecordsUnsavedStore = create<RecordsUnsavedState>((set) => ({
  hasUnsavedChanges: false,
  dirtySources: new Set(),
  setHasUnsavedChanges: (value, source = 'page') => set(state => {
    if (state.dirtySources.has(source) === value) return state;
    const dirtySources = new Set(state.dirtySources);
    if (value) dirtySources.add(source);
    else dirtySources.delete(source);
    return { dirtySources, hasUnsavedChanges: dirtySources.size > 0 };
  }),
}));
