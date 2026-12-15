export interface ClickOutsideOptions {
  enabled?: boolean;
  onClose: () => void;
  ignore?: () => (HTMLElement | null | undefined)[];
}

interface NormalizedClickOutsideOptions {
  enabled: boolean;
  onClose: () => void;
  ignore?: () => (HTMLElement | null | undefined)[];
}

function normalizeOptions(options: ClickOutsideOptions | (() => void)): NormalizedClickOutsideOptions {
  if (typeof options === 'function') {
    return { enabled: true, onClose: options };
  }

  return {
    enabled: options.enabled ?? true,
    onClose: options.onClose,
    ignore: options.ignore,
  };
}

export function clickOutside(
  node: HTMLElement,
  options: ClickOutsideOptions | (() => void),
): { update: (next: ClickOutsideOptions | (() => void)) => void; destroy: () => void } {
  let current = normalizeOptions(options);
  let attached = false;
  let closedOnMousedown = false;
  let pointerDownInside = false;
  let clearPointerDownTimer: ReturnType<typeof setTimeout> | null = null;

  function clearPointerDownReset(): void {
    if (clearPointerDownTimer !== null) {
      clearTimeout(clearPointerDownTimer);
      clearPointerDownTimer = null;
    }
  }

  function resetPointerState(): void {
    clearPointerDownReset();
    closedOnMousedown = false;
    pointerDownInside = false;
  }

  function isInside(event: MouseEvent): boolean {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (path.includes(node)) {
      return true;
    }

    const target = event.target instanceof Node ? event.target : null;
    if (target !== null && node.contains(target)) {
      return true;
    }

    const ignoredElements = current.ignore ? current.ignore() : [];
    for (const element of ignoredElements) {
      if (element == null) {
        continue;
      }

      if (path.includes(element)) {
        return true;
      }

      if (target !== null && element.contains(target)) {
        return true;
      }
    }

    return false;
  }

  function isDetachedTarget(event: MouseEvent): boolean {
    const target = event.target instanceof Node ? event.target : null;
    return target !== null && !target.isConnected;
  }

  function handleMousedown(event: MouseEvent): void {
    clearPointerDownReset();

    if (isDetachedTarget(event) || isInside(event)) {
      closedOnMousedown = false;
      pointerDownInside = true;
      return;
    }

    pointerDownInside = false;
    closedOnMousedown = true;
    current.onClose();
  }

  function handleMouseup(): void {
    if (!pointerDownInside) {
      return;
    }

    clearPointerDownReset();
    clearPointerDownTimer = setTimeout(() => {
      pointerDownInside = false;
      clearPointerDownTimer = null;
    }, 0);
  }

  function handleClick(event: MouseEvent): void {
    clearPointerDownReset();

    if (closedOnMousedown) {
      closedOnMousedown = false;
      pointerDownInside = false;
      return;
    }

    if (pointerDownInside) {
      pointerDownInside = false;
      return;
    }

    if (isDetachedTarget(event) || isInside(event)) {
      return;
    }

    current.onClose();
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      current.onClose();
    }
  }

  function attach(): void {
    if (attached) {
      return;
    }

    document.addEventListener('mousedown', handleMousedown, true);
    document.addEventListener('mouseup', handleMouseup, true);
    document.addEventListener('click', handleClick, true);
    document.addEventListener('keydown', handleKeydown, true);
    attached = true;
  }

  function detach(): void {
    if (!attached) {
      return;
    }

    document.removeEventListener('mousedown', handleMousedown, true);
    document.removeEventListener('mouseup', handleMouseup, true);
    document.removeEventListener('click', handleClick, true);
    document.removeEventListener('keydown', handleKeydown, true);
    attached = false;
  }

  if (current.enabled) {
    attach();
  }

  return {
    update(next: ClickOutsideOptions | (() => void)): void {
      const wasEnabled = current.enabled;
      current = normalizeOptions(next);

      if (current.enabled && !wasEnabled) {
        resetPointerState();
        attach();
      } else if (!current.enabled && wasEnabled) {
        resetPointerState();
        detach();
      }
    },
    destroy(): void {
      resetPointerState();
      detach();
    },
  };
}
