window.__MBB.define("composables/useModals", (_require, exports) => {
  const { ref } = window.Vue;

  const activeModal = ref(null);
  const modalPayload = ref(null);

  exports.useModals = function useModals() {
    function openModal(modalId, payload = null) {
      modalPayload.value = payload;
      activeModal.value = modalId;
    }

    function closeModal() {
      activeModal.value = null;
      modalPayload.value = null;
    }

    function isModalOpen(modalId) {
      return activeModal.value === modalId;
    }

    return {
      activeModal,
      modalPayload,
      openModal,
      closeModal,
      isModalOpen
    };
  };
});
