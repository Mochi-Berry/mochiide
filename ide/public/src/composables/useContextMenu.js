window.__MBB.define("composables/useContextMenu", (_require, exports) => {
  const { reactive } = window.Vue;

  /*
   * The menu opens at the pointer; components/common/ContextMenu measures the real menu after it
   * renders and fits it into the visible part of the Mochi IDE window (smart collision: flip
   * left / up, shift, else cap the height and scroll). `avoid` is an area the menu must not
   * cover (a terminal touch selection with its needles).
   */
  const menuState = reactive({
    open: false,
    x: 0,
    y: 0,
    avoid: null,
    seq: 0,
    items: []
  });

  exports.useContextMenu = function useContextMenu() {
    function openMenu(event, items) {
      if (!items || items.length === 0) return;
      menuState.x = Math.round(event.clientX || 0);
      menuState.y = Math.round(event.clientY || 0);
      menuState.avoid = event.__mbbAvoidRect || null;
      menuState.items = items;
      menuState.seq += 1; // re-place even when reopened at the same point
      menuState.open = true;
    }

    function closeMenu() {
      menuState.open = false;
    }

    return {
      menuState,
      openMenu,
      closeMenu
    };
  };
});
