import { useSyncExternalStore } from "react";
import { currentDesign, setDesign, subscribeDesign } from "../utils/designPreference";

export default function DesignSwitch({ compact = false }) {
  const design = useSyncExternalStore(subscribeDesign, currentDesign, () => "modern");
  const classic = design === "classic";
  const label = classic ? "Yeni dizayna keç" : "Köhnə dizayna qayıt";
  return (
    <button
      type="button"
      className={`ugur-design-switch${compact ? " ugur-design-switch--compact" : ""}`}
      aria-label={label}
      aria-pressed={classic}
      title={label}
      onClick={() => setDesign(classic ? "modern" : "classic")}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <path d="M3 9h18M9 9v11" />
      </svg>
      {!compact && <span>{classic ? "Klassik dizayn" : "Yeni dizayn"}</span>}
    </button>
  );
}
