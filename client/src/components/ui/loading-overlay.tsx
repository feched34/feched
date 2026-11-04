interface LoadingOverlayProps {
  isVisible: boolean;
  message?: string;
  subMessage?: string;
}

export function LoadingOverlay({
  isVisible,
  message = "Bağlanıyorum kral bir saniye",
  subMessage = "Mikrofona izin verirsin"
}: LoadingOverlayProps) {
  if (!isVisible) return null;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" role="status" aria-live="polite">
      <div className="bg-[#12162a] border border-[#262c47] rounded-2xl p-6 text-center w-full max-w-sm shadow-2xl">
        <div className="animate-spin w-10 h-10 border-[3px] border-[#2ec8fa] border-t-transparent rounded-full mx-auto mb-3"></div>
        <h3 className="text-base font-semibold text-[#e8ecff] mb-1">{message}</h3>
        <p className="text-[#9aa7d0] text-sm">{subMessage}</p>
      </div>
    </div>
  );
}
