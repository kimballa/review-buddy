import { useEffect } from "react";
import type { RefObject } from "react";

const VIEW_RETRY_MS = 1000;

export function useAcknowledgeWhenVisible(
  target: RefObject<HTMLElement | null>,
  id: number | undefined,
  acknowledge: (id: number) => Promise<boolean>,
): void {
  useEffect(() => {
    const element = target.current;
    if (id === undefined || !element) return;
    let active = true;
    let acknowledging = false;
    let retry: number | undefined;
    const canObserve = (): boolean => document.visibilityState === "visible" && document.hasFocus();
    const retryObservation = (): void => {
      if (!active) return;
      retry = window.setTimeout(() => {
        acknowledging = false;
        observe();
      }, VIEW_RETRY_MS);
    };
    const modalIsOpen = (): boolean =>
      document.querySelector("dialog:modal, .overlay:not([hidden])") !== null;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.intersectionRatio !== 1 || !canObserve()) return;
        observer.disconnect();
        if (modalIsOpen()) {
          modalObserver.observe(document.body, {
            subtree: true,
            childList: true,
            attributeFilter: ["open", "hidden"],
          });
          return;
        }
        acknowledging = true;
        void acknowledge(id).then((viewed) => {
          if (!viewed) retryObservation();
        }, retryObservation);
      },
      { threshold: 1 },
    );
    const observe = (): void => {
      observer.disconnect();
      modalObserver.disconnect();
      if (!acknowledging && canObserve()) observer.observe(element);
    };
    // Closing a modal can reveal the notice without changing its intersection.
    const modalObserver = new MutationObserver(() => {
      if (!modalIsOpen()) observe();
    });
    observe();
    document.addEventListener("visibilitychange", observe);
    window.addEventListener("focus", observe);
    window.addEventListener("blur", observe);
    return () => {
      active = false;
      window.clearTimeout(retry);
      document.removeEventListener("visibilitychange", observe);
      window.removeEventListener("focus", observe);
      window.removeEventListener("blur", observe);
      observer.disconnect();
      modalObserver.disconnect();
    };
  }, [acknowledge, id, target]);
}
