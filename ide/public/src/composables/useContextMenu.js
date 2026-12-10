window.__MBB.define("composables/useContextMenu", (_require, exports) => {
  const { reactive } = window.Vue;

  const menuState = reactive({
    open: false,
    x: 0,
    y: 0,
    items: []
  });

  exports.useContextMenu = function useContextMenu() {
    function openMenu(event, items) {
      if (!items || items.length === 0) return;

      const menuWidth = 250;
      const menuHeight = Math.min(460, items.length * 30 + 16);
      const maxX = Math.max(8, window.innerWidth - menuWidth - 8);
      const maxY = Math.max(8, window.innerHeight - menuHeight - 8);

      menuState.x = Math.min(event.clientX, maxX);
      menuState.y = Math.min(event.clientY, maxY);
      menuState.items = items;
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
