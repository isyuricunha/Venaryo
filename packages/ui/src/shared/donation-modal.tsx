import { Button } from '@aiostreams/ui/button';
import { Modal } from '@aiostreams/ui/modal';
import { openDonation } from '../core/donation';
import { uiText } from '../core/text';

export function DonationModal({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={uiText.donateTitle}>
      <div className="flex flex-col gap-5 items-center text-center p-2">
        <div className="flex flex-col gap-2 items-center">
          <span className="text-3xl">💖</span>
          <h2 className="text-xl font-bold">{uiText.donateHeading}</h2>
          <p className="text-sm text-[--muted] max-w-md">{uiText.donateBody}</p>
        </div>
        <div className="flex flex-col gap-3 w-full mt-2">
          <Button
            intent="alert-subtle"
            onClick={openDonation}
            className="w-full"
          >
            LivePix
          </Button>
        </div>
      </div>
    </Modal>
  );
}
