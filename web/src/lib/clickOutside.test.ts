// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clickOutside } from './clickOutside';

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('clickOutside', () => {
  it('calls onClose on outside mousedown or click while enabled and deduplicates mousedown followed by click', () => {
    const wrapper = document.createElement('div');
    const outside = document.createElement('button');
    document.body.append(wrapper, outside);

    const onClose = vi.fn();
    const action = clickOutside(wrapper, { enabled: true, onClose });

    // Real-browser sequence: mousedown followed by click should fire onClose once.
    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    outside.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Standalone click without preceding mousedown (e.g. jsdom .click()) still fires onClose.
    outside.click();
    expect(onClose).toHaveBeenCalledTimes(2);

    action.destroy();
  });

  it('supports passing an onClose callback directly', () => {
    const wrapper = document.createElement('div');
    const outside = document.createElement('div');
    document.body.append(wrapper, outside);

    const onClose = vi.fn();
    const action = clickOutside(wrapper, onClose);

    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);

    action.destroy();
  });

  it('does not call onClose when clicking inside node or when a clicked child unmounts mid-event', () => {
    const wrapper = document.createElement('div');
    const trigger = document.createElement('button');
    const removableChild = document.createElement('button');
    wrapper.append(trigger, removableChild);
    document.body.append(wrapper);

    const onClose = vi.fn();
    const action = clickOutside(wrapper, { enabled: true, onClose });

    trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();

    removableChild.addEventListener('mousedown', () => {
      removableChild.remove();
    });
    removableChild.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();

    // Even if a synthetic click fires on an already-detached target whose composedPath includes wrapper,
    // verify composedPath keeps it inside.
    const inner = document.createElement('span');
    wrapper.append(inner);
    const clickEvent = new MouseEvent('click', { bubbles: true });
    vi.spyOn(clickEvent, 'composedPath').mockReturnValue([inner, wrapper, document.body, document, window]);
    inner.remove();
    document.dispatchEvent(clickEvent);
    expect(onClose).not.toHaveBeenCalled();

    action.destroy();
  });

  it('does not call onClose when clicking a detached child whose composedPath no longer contains node', () => {
    const wrapper = document.createElement('div');
    const detachedIcon = document.createElement('span');
    wrapper.append(detachedIcon);
    document.body.append(wrapper);

    const onClose = vi.fn();
    const action = clickOutside(wrapper, { enabled: true, onClose });

    detachedIcon.remove();

    const detachedMousedown = new MouseEvent('mousedown', { bubbles: true });
    Object.defineProperty(detachedMousedown, 'target', { value: detachedIcon });
    vi.spyOn(detachedMousedown, 'composedPath').mockReturnValue([detachedIcon]);
    document.dispatchEvent(detachedMousedown);

    const detachedClick = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(detachedClick, 'target', { value: detachedIcon });
    vi.spyOn(detachedClick, 'composedPath').mockReturnValue([detachedIcon]);
    document.dispatchEvent(detachedClick);

    expect(onClose).not.toHaveBeenCalled();

    action.destroy();
  });

  it('does not call onClose when clicking an element returned by ignore()', () => {
    const popover = document.createElement('div');
    const externalTrigger = document.createElement('button');
    const triggerIcon = document.createElement('span');
    externalTrigger.append(triggerIcon);
    document.body.append(popover, externalTrigger);

    const onClose = vi.fn();
    const action = clickOutside(popover, {
      enabled: true,
      onClose,
      ignore: () => [externalTrigger, null, undefined],
    });

    externalTrigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    externalTrigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    triggerIcon.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    triggerIcon.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(onClose).not.toHaveBeenCalled();

    action.destroy();
  });

  it('calls onClose on Escape while enabled and ignores events after update({ enabled: false })', () => {
    const wrapper = document.createElement('div');
    const outside = document.createElement('div');
    document.body.append(wrapper, outside);

    const onClose = vi.fn();
    const action = clickOutside(wrapper, { enabled: true, onClose });

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);

    action.update({ enabled: false, onClose });

    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    outside.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Re-enabling works and resets mousedown deduplication state.
    action.update({ enabled: true, onClose });
    outside.click();
    expect(onClose).toHaveBeenCalledTimes(2);

    action.destroy();
  });

  it('removes all document listeners on destroy()', () => {
    const wrapper = document.createElement('div');
    const outside = document.createElement('div');
    document.body.append(wrapper, outside);

    const onClose = vi.fn();
    const action = clickOutside(wrapper, { enabled: true, onClose });

    action.destroy();

    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    outside.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not call onClose when a pointer drag starts inside node and releases outside', () => {
    const wrapper = document.createElement('div');
    const slider = document.createElement('input');
    slider.type = 'range';
    const outside = document.createElement('div');
    wrapper.append(slider);
    document.body.append(wrapper, outside);

    const onClose = vi.fn();
    const action = clickOutside(wrapper, { enabled: true, onClose });

    // Dragging a range slider starts with mousedown inside, then mouseup + click may land outside.
    slider.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    outside.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    outside.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();

    // A subsequent genuine outside interaction still closes normally.
    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    outside.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);

    action.destroy();
  });
});
