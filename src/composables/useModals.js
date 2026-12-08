import { ref } from "vue";

const activeModal = ref(null);

export function useModals() {
  function openModal(modalId) {
    activeModal.value = modalId;
  }

  function closeModal() {
    activeModal.value = null;
  }

  function isModalOpen(modalId) {
    return activeModal.value === modalId;
  }

  return {
    activeModal,
    openModal,
    closeModal,
    isModalOpen
  };
}
