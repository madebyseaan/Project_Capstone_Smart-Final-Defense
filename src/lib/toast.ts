import { toast as sonnerToast, type ExternalToast } from "sonner";

type ToastMessage = string | React.ReactNode;

function success(message: ToastMessage, options?: ExternalToast) {
  sonnerToast.success(message, options);
}

function error(message: ToastMessage, options?: ExternalToast) {
  sonnerToast.error(message, options);
}

function promise<T>(
  promise: Promise<T>,
  opts: {
    loading: ToastMessage;
    success: ToastMessage | ((data: T) => ToastMessage);
    error: ToastMessage | ((err: unknown) => ToastMessage);
  }
) {
  return sonnerToast.promise(promise, opts);
}

function info(message: ToastMessage, options?: ExternalToast) {
  sonnerToast.info(message, options);
}

function warning(message: ToastMessage, options?: ExternalToast) {
  sonnerToast.warning(message, options);
}

function dismiss(id?: string | number) {
  sonnerToast.dismiss(id);
}

export const toast = { success, error, promise, info, warning, dismiss };
