import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

export function SettingsDrawer({ title, onClose, onReturnFocus, busy, children }: {
  title: string;
  onClose: () => void;
  onReturnFocus: () => void;
  busy: boolean;
  children: ReactNode;
}) {
  return <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="settings-drawer-overlay" />
      <Dialog.Content className="vui-settings settings-drawer" aria-describedby={undefined}
        onPointerDownOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
        onCloseAutoFocus={(event) => { event.preventDefault(); onReturnFocus(); }}>
        <header className="settings-detail-heading">
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close className="settings-back" type="button" aria-label="Закрыть" disabled={busy}><X size={19} aria-hidden="true" /></Dialog.Close>
        </header>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
