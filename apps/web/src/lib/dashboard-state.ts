import { create } from "zustand";

export type VerdictFilter = "all" | "coach" | "block" | "allow" | "no_rule";

interface DashboardState {
  selectedCaseId: string | null;
  verdictFilter: VerdictFilter;
  selectCase: (caseId: string | null) => void;
  setVerdictFilter: (filter: VerdictFilter) => void;
}

export const useDashboardState = create<DashboardState>((set) => ({
  selectedCaseId: null,
  verdictFilter: "all",
  selectCase: (selectedCaseId) => set({ selectedCaseId }),
  setVerdictFilter: (verdictFilter) => set({ verdictFilter })
}));
