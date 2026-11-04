import { AlertTriangle } from 'lucide-react';

interface ErrorModalProps {
  isVisible: boolean;
  title?: string;
  message: string;
  onRetry?: () => void;
  onClose?: () => void;
}

export function ErrorModal({
  isVisible,
  title = "Bağlanılamadı",
  message,
  onRetry,
  onClose
}: ErrorModalProps) {
  if (!isVisible) return null;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" role="alertdialog" aria-modal="true" aria-labelledby="error-modal-title">
      <div className="bg-[#12162a] border border-[#262c47] rounded-2xl p-6 text-center w-full max-w-sm shadow-2xl">
        <div className="w-12 h-12 bg-red-500/15 rounded-full flex items-center justify-center mx-auto mb-3">
          <AlertTriangle className="w-6 h-6 text-red-400" aria-hidden="true" />
        </div>
        <h3 id="error-modal-title" className="text-lg font-semibold text-[#e8ecff] mb-1">{title}</h3>
        <p className="text-[#9aa7d0] text-sm mb-5">{message}</p>
        <div className="flex gap-2">
          {onClose && (
            <button
              onClick={onClose}
              className="flex-1 border border-[#262c47] hover:bg-white/5 text-[#e8ecff] font-medium py-2.5 px-4 rounded-lg transition-colors"
            >
              Kapat
            </button>
          )}
          {onRetry && (
            <button
              onClick={onRetry}
              className="flex-1 bg-[#2ec8fa] hover:bg-[#5ad4fb] text-[#07101c] font-semibold py-2.5 px-4 rounded-lg transition-colors"
            >
              Tekrar Dene
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
