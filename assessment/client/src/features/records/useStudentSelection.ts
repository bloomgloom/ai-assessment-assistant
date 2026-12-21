import { useMemo, type SetStateAction } from 'react';
import { create } from 'zustand';

const empty = new Set<number>();
const useSelections = create<Record<string, Set<number>>>(() => ({}));

export function useStudentSelection(key: string, students: { id: number }[]) {
  const remembered = useSelections(state => state[key] ?? empty);
  const ids = useMemo(() => new Set(students.map(student => student.id)), [students]);
  const current = useMemo(() => new Set([...remembered].filter(id => ids.has(id))), [ids, remembered]);

  const select = (update: SetStateAction<Set<number>>) => {
    useSelections.setState(state => {
      const selected = new Set([...(state[key] ?? empty)].filter(id => ids.has(id)));
      return { [key]: typeof update === 'function' ? update(selected) : update };
    });
  };

  return [current, select] as const;
}
