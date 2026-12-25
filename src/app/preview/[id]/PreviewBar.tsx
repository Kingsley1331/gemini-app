"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Loader2, Maximize2, RefreshCw, Settings2, X } from "lucide-react";

interface PreviewBarProps {
  appName: string;
  isInstalling: boolean;
  onInstall: () => void;
  isRefreshing: boolean;
  refreshStatus: string | null;
  /** Null when this browser has no installed copy to refresh. */
  onRefresh: (() => void) | null;
  showIconNote: boolean;
  onDismissIconNote: () => void;
  onFullScreen: (() => void) | null;
  onClose: () => void;
}

const ICON_BUTTON_CLASS =
  "flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-zinc-300 transition-colors hover:bg-white/10 hover:text-white active:bg-white/20";

/** Host controls shown above the app, so they never cover it. */
export default function PreviewBar({
  appName,
  isInstalling,
  onInstall,
  isRefreshing,
  refreshStatus,
  onRefresh,
  showIconNote,
  onDismissIconNote,
  onFullScreen,
  onClose,
}: PreviewBarProps) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isMenuOpen) return;

    const closeOnOutsidePress = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setIsMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIsMenuOpen(false);
    };
    // Presses inside the app's iframe don't reach this document, but they do
    // move focus out of it.
    const closeOnBlur = () => setIsMenuOpen(false);

    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    window.addEventListener("blur", closeOnBlur);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("blur", closeOnBlur);
    };
  }, [isMenuOpen]);

  return (
    <header className="relative z-10 shrink-0 bg-zinc-900 pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)] font-sans text-white">
      <div className="flex h-11 items-center gap-1 pl-3">
        <p className="min-w-0 flex-1 truncate text-sm font-medium">{appName}</p>

        <button
          type="button"
          onClick={onInstall}
          disabled={isInstalling}
          className="flex h-11 shrink-0 items-center disabled:cursor-wait disabled:opacity-60"
        >
          <span className="flex h-8 items-center gap-1.5 rounded-full bg-white px-3 text-xs font-semibold text-zinc-900 transition-colors hover:bg-zinc-200">
            {isInstalling ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Install
          </span>
        </button>

        {onRefresh || onFullScreen || showIconNote ? (
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setIsMenuOpen((open) => !open)}
              className={`relative ${ICON_BUTTON_CLASS}`}
              aria-label="More options"
              aria-expanded={isMenuOpen}
            >
              {/* Not three dots, which people confuse with the browser's own menu. */}
              <Settings2 className="h-5 w-5" />
              {showIconNote ? (
                <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-blue-500" />
              ) : null}
            </button>

            {isMenuOpen ? (
              <div className="absolute right-0 top-full mt-1 w-72 max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border border-white/10 bg-zinc-900 py-1 text-sm shadow-2xl">
                {onRefresh ? (
                  <button
                    type="button"
                    onClick={onRefresh}
                    disabled={isRefreshing}
                    className="flex min-h-11 w-full items-center gap-3 px-4 text-left hover:bg-white/10 disabled:opacity-60"
                  >
                    <RefreshCw className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`} />
                    Refresh installed app
                  </button>
                ) : null}
                {onRefresh && refreshStatus ? (
                  <p className="px-4 pb-3 text-xs leading-relaxed text-zinc-400" role="status">
                    {refreshStatus}
                  </p>
                ) : null}
                {onFullScreen ? (
                  <button
                    type="button"
                    onClick={() => {
                      setIsMenuOpen(false);
                      onFullScreen();
                    }}
                    className="flex min-h-11 w-full items-center gap-3 px-4 text-left hover:bg-white/10"
                  >
                    <Maximize2 className="h-4 w-4" />
                    Full screen
                  </button>
                ) : null}
                {showIconNote ? (
                  <div className="mt-1 border-t border-white/10 px-4 pb-1 pt-3">
                    <p className="text-xs leading-relaxed text-zinc-400">
                      This app&apos;s icon has changed. If the installed app still shows the
                      old one, uninstall and reinstall it.
                    </p>
                    <button
                      type="button"
                      onClick={onDismissIconNote}
                      className="min-h-11 text-xs font-semibold text-blue-400 hover:text-blue-300"
                    >
                      Dismiss
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        <button
          type="button"
          onClick={onClose}
          className={ICON_BUTTON_CLASS}
          aria-label="Hide this bar"
        >
          <X className="h-5 w-5" />
        </button>
      </div>
    </header>
  );
}
