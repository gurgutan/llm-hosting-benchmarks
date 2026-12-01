import { useLayoutEffect, useRef } from "react";

export function useEditorHeight() {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => element.style.setProperty("--editor-height",
      `${Math.max(300, window.innerHeight - element.getBoundingClientRect().top - 8)}px`);
    update();
    window.addEventListener("resize", update);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    const panel = element.closest(".search-content")?.querySelector(".search-panel");
    if (panel) observer?.observe(panel);
    return () => { window.removeEventListener("resize", update); observer?.disconnect(); };
  }, []);
  return ref;
}
