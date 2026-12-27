import { sendQueuedOperation } from "../api/client";
import { getQueue, getQueueCount, removeQueueItem, updateQueueItem } from "./queue";
import { isAppOnline, isNetworkError } from "./network";

let running = false;

export async function flushSyncQueue(branchId) {
  if (running || !branchId) return { flushed: 0, remaining: getQueueCount(branchId) };
  running = true;
  let flushed = 0;

  try {
    const items = getQueue().filter(item => item.branchId === branchId);
    for (const item of items) {
      try {
        const paths = { sale: "/sales", "cash-withdrawal": "/cash-withdrawals", expense: "/expense", "staff-shift-open": "/staff/shifts/open", "staff-shift-close": "/staff/shifts/close" };
        if (!paths[item.type] || !item.branchId) {
          updateQueueItem(item.id, { lastError: "Əməliyyatı əl ilə yoxlayın; məlumat saxlanılır" });
          continue;
        }
        await sendQueuedOperation(paths[item.type], item);
        removeQueueItem(item.id);
        flushed += 1;
      } catch (err) {
        if (isNetworkError(err) || err.status === 401) {
          updateQueueItem(item.id, { lastError: err.message || "Şəbəkə xətası", tries: (item.tries || 0) + 1 });
          break;
        }
        updateQueueItem(item.id, { lastError: err.message || "Xəta", tries: (item.tries || 0) + 1 });
      }
    }
  } finally {
    running = false;
  }

  return { flushed, remaining: getQueueCount(branchId) };
}

export function startSyncLoop(branchId, onChange) {
  const tick = async () => {
    if (!isAppOnline()) return;
    const result = await flushSyncQueue(branchId);
    onChange?.(result);
  };

  const onOnline = () => {
    tick();
  };

  window.addEventListener("online", onOnline);
  const timer = setInterval(tick, 20000);
  tick();

  return () => {
    window.removeEventListener("online", onOnline);
    clearInterval(timer);
  };
}
