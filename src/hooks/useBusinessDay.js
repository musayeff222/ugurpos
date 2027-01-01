import { useEffect, useMemo, useState, useRef } from "react";
import { branchDate, getBusinessWindowForDate } from "../utils/businessHours";

// Watch the closing minute even if the cashier leaves the tab open overnight.
export function useBusinessDay(settings) {
  const open = settings?.businessOpenTime || "08:00";
  const close = settings?.businessCloseTime || "17:00";
  const [, tick] = useState("");
  useEffect(() => {
    const check = () => tick(branchDate(settings));
    let timer;
    const schedule = () => {
      check();
      timer = setTimeout(schedule, 60000 - Date.now() % 60000 + 20);
    };
    schedule();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus",check);
      document.removeEventListener("visibilitychange",check);
    };
  }, [open,close]);
  const day = branchDate(settings);
  return useMemo(() => getBusinessWindowForDate(day, open, close), [day,open,close]);
}

// Refresh all-branch summaries only when at least one branch changes business day.
export function useBranchRollover(branches, reload) {
  const callback = useRef(reload);
  callback.current = reload;
  useEffect(() => {
    if (!branches?.length) return;
    const dates = () => branches.map(branch => branchDate(branch)).join(",");
    let previous = dates();
    let timer;
    const check = () => {
      const next = dates();
      if (previous === next) return;
      previous = next;
      callback.current();
    };
    const schedule = () => {
      check();
      timer = setTimeout(schedule, 60000 - Date.now() % 60000 + 100);
    };
    schedule();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [branches]);
}
